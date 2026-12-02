import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { normalizeContext, type Message } from "@earendil-works/pi-ai";
import { resolveRoleSpec } from "../core/settings-resolution.ts";
import { piEngineForSpec } from "../agent/models.ts";
import { getHeadless } from "../agent/subagents/headless.ts";
import { processImage } from "../agent/image-processing/index.ts";
import type { PdfPage } from "../agent/subagents/pdf-markdown.ts";
import { providerKeyPresent } from "./keys.ts";
import { stores } from "./stores.ts";

/** Cap Vision OCR pages per bulk import to bound latency and token spend. */
export const MAX_PDF_OCR_PAGES = 60;

const OCR_SYSTEM_PROMPT =
	"You are an exact academic OCR transcriber. Transcribe every word, heading, list, table, and mathematical equation from this PDF page image into clean Markdown. " +
	"Preserve the original language and native orthography/diacritics verbatim (never translate). " +
	"Write all math in LaTeX ($...$ inline, $$...$$ on its own lines for display math). " +
	"Output ONLY the transcribed Markdown content — no preamble or commentary.";

export interface PdfOcrResult {
	pages: PdfPage[];
	ocrCount: number;
	remainingImageOnly: number;
	available: boolean;
	capReached?: boolean;
	failedCount?: number;
}

export type PdfPageOcrFn = (
	bytes: Uint8Array,
	pages: readonly PdfPage[],
	opts?: { signal?: AbortSignal; maxPages?: number },
) => Promise<PdfOcrResult>;

/**
 * Vision OCR fallback for image-only (scanned) PDF pages during bulk Graph Notes
 * and Flashcards file imports. Automatically activates when the learner has a
 * configured, authenticated Vision model slot; returns cleanly with `available: false`
 * otherwise so offline/unconfigured runs degrade honestly without failing.
 */
export async function ocrImageOnlyPdfPages(
	bytes: Uint8Array,
	pages: readonly PdfPage[],
	opts: { signal?: AbortSignal; maxPages?: number } = {},
): Promise<PdfOcrResult> {
	const imageOnlyNumbers = pages.filter((p) => p.kind === "image-only").map((p) => p.number);
	if (imageOnlyNumbers.length === 0) {
		return { pages: [...pages], ocrCount: 0, remainingImageOnly: 0, available: true };
	}

	// Never attempt live model calls under test unless callers inject a fake OCR function.
	if (process.env.NODE_ENV === "test") {
		return { pages: [...pages], ocrCount: 0, remainingImageOnly: imageOnlyNumbers.length, available: false };
	}

	const settings = stores.settingsStore.readSettings();
	const candidateRoles = ["pdfReader", "visualMaker", "teacher", "extractor"] as const;
	let engine: ReturnType<typeof piEngineForSpec> | null = null;
	for (const role of candidateRoles) {
		const spec = resolveRoleSpec(role, settings);
		if (!spec || !providerKeyPresent(spec.provider)) continue;
		try {
			const candidate = piEngineForSpec(spec, true);
			const modelInput = (candidate.model as { input?: readonly string[] }).input;
			if (Array.isArray(modelInput) && !modelInput.includes("image")) continue;
			engine = candidate;
			break;
		} catch {
			continue;
		}
	}
	if (!engine) {
		return { pages: [...pages], ocrCount: 0, remainingImageOnly: imageOnlyNumbers.length, available: false };
	}

	const cap = Math.max(1, Math.min(opts.maxPages ?? MAX_PDF_OCR_PAGES, MAX_PDF_OCR_PAGES));
	const targets = imageOnlyNumbers.slice(0, cap);
	const capReached = imageOnlyNumbers.length > cap;

	const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "lh-pdf-ocr-"));
	const tmpPdf = path.join(tmpDir, "source.pdf");
	try {
		opts.signal?.throwIfAborted();
		await fs.writeFile(tmpPdf, bytes);
		const rendered = await getHeadless().renderPdfPages(tmpPdf, targets, { dpi: 150 });
		const transcribed = new Map<number, string>();

		for (const item of rendered) {
			opts.signal?.throwIfAborted();
			const img = await processImage(item.png, "image/png", {
				resizeOptions: engine.model.inputLimits?.images?.resize,
			});
			if (!img.ok) continue;

			const messages: Message[] = [
				{
					role: "user",
					content: [
						{ type: "text", text: `Transcribe page ${item.page} faithfully into Markdown with LaTeX math.` },
						{ type: "image", data: img.data, mimeType: img.mimeType },
					],
					timestamp: Date.now(),
				},
			];
			let text = "";
			const stream = engine.streamFn(
				engine.model,
				normalizeContext({ systemPrompt: OCR_SYSTEM_PROMPT, messages, tools: [] }),
				{ signal: opts.signal, maxTokens: 4096 } as never,
			);
			for await (const event of stream) {
				if (event.type === "done") {
					text = event.message.content
						.filter((c): c is { type: "text"; text: string } => c.type === "text")
						.map((c) => c.text)
						.join("")
						.trim();
				} else if (event.type === "error") {
					break;
				}
			}
			if (text) transcribed.set(item.page, text);
		}

		const nextPages: PdfPage[] = pages.map((page) => {
			if (page.kind !== "image-only") return page;
			const md = transcribed.get(page.number);
			return md ? { kind: "text", number: page.number, markdown: md } : page;
		});
		const remainingImageOnly = nextPages.filter((p) => p.kind === "image-only").length;
		const failedCount = Math.max(0, targets.length - transcribed.size);
		return {
			pages: nextPages,
			ocrCount: transcribed.size,
			remainingImageOnly,
			available: true,
			capReached,
			failedCount,
		};
	} catch (err) {
		if ((err as { name?: string })?.name === "AbortError") throw err;
		return { pages: [...pages], ocrCount: 0, remainingImageOnly: imageOnlyNumbers.length, available: false };
	} finally {
		await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
	}
}
