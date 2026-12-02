import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
	countWords,
	detectWordCountTarget,
	deriveEpistemicSnapshot,
	evaluateSyllabusCoverage,
	extractEmbeddedImageDataUrls,
	extractPracticeEvidence,
	extractTeachingChecks,
	findSessionTextMatches,
	folderPathForSource,
	fuzzyScore,
	parseSyllabusMarkdown,
	sourceIdsInFolders,
	summarizeExamHistory,
	updateSyllabusMarkdown,
	type GraphNode,
	type SourceOrganization,
} from "../src/core/index.ts";
import { examLogTools } from "../src/agent/tools/exam-log.ts";
import { syllabusTools } from "../src/agent/tools/syllabus.ts";
import { createPluginDocumentConverter } from "../src/server/plugin-documents.ts";
import { detectSpeechLang } from "../components/tts-button.tsx";

describe("Romanian Bac & Exam Readiness Upgrades", () => {
	it("counts Romanian diacritic & hyphenated words and detects barem word-count targets", () => {
		assert.equal(countWords("Într-adevăr, s-au scris două eseuri structurate."), 6);
		assert.equal(detectWordCountTarget("Redactează un eseu de minimum 400 de cuvinte despre tema și viziunea despre lume."), 400);
		assert.equal(detectWordCountTarget("Scrie un text argumentativ de cel puțin 150 de cuvinte."), 150);
		assert.equal(detectWordCountTarget("Scrie un text argumentativ de cel puţin 150 de cuvinte."), 150);
		assert.equal(detectWordCountTarget("Prezintă în minim 50 de cuvinte rolul notațiilor autorului."), 50);
		assert.equal(detectWordCountTarget("Write at least 250 words explaining the proof."), 250);
		assert.equal(detectWordCountTarget("Calculează integrala definită."), null);
	});

	it("scopes epistemic snapshot and dailyQueue cleanly by subject folder while preserving blast radius", () => {
		const org: SourceOrganization = {
			version: 1,
			folders: [
				{ id: "f_mate", name: "Matematică", parentId: null, createdAt: "2026-01-01T00:00:00Z" },
				{ id: "f_analiza", name: "Analiză", parentId: "f_mate", createdAt: "2026-01-01T00:00:00Z" },
				{ id: "f_romana", name: "Română", parentId: null, createdAt: "2026-01-01T00:00:00Z" },
			],
			placements: {
				chat_mate: { folderId: "f_analiza" },
				chat_rom: { folderId: "f_romana" },
			},
		};
		assert.equal(folderPathForSource(org, "chat_mate"), "Matematică / Analiză");
		const mateSources = sourceIdsInFolders(org, ["f_mate"]);
		assert.ok(mateSources.has("chat_mate"));
		assert.ok(!mateSources.has("chat_rom"));

		const now = Date.now();
		const nodes: GraphNode[] = [
			{
				id: "n_rolle",
				name: "Teorema lui Rolle",
				statement: "Funcție continuă pe [a,b], derivabilă pe (a,b), f(a)=f(b) => există c cu f'(c)=0.",
				aliases: [],
				provenance: [{ chatId: "chat_mate", messageId: "m1" }],
				createdAt: new Date(now - 5 * 86400000).toISOString(),
			},
			{
				id: "n_lagrange",
				name: "Teorema lui Lagrange",
				statement: "Există c în (a,b) astfel încât f(b)-f(a) = f'(c)(b-a).",
				aliases: [],
				provenance: [{ chatId: "chat_mate", messageId: "m2" }],
				createdAt: new Date(now - 5 * 86400000).toISOString(),
			},
			{
				id: "n_ion",
				name: "Ion — conflictul exterior",
				statement: "Conflictul dintre glasul pământului și glasul iubirii structurează romanul realist obiectiv.",
				aliases: [],
				provenance: [{ chatId: "chat_rom", messageId: "m3" }],
				createdAt: new Date(now - 5 * 86400000).toISOString(),
			},
		];
		const chains = [{ id: "c1", premises: ["n_rolle"], conclusion: "n_lagrange", provenance: [{ chatId: "chat_mate", messageId: "m2" }], createdAt: new Date(now).toISOString() }];
		const scoped = deriveEpistemicSnapshot({
			nodes,
			chains,
			practice: [],
			teachingChecksByChat: new Map(),
			flashcards: new Map(),
			now,
			scopedNodeIds: new Set(["n_rolle", "n_lagrange"]),
		});
		assert.equal(scoped.totalNodes, 2);
		assert.equal(scoped.nodes.n_ion, undefined);
		assert.equal(scoped.nodes.n_rolle?.downstreamCount, 1);
		assert.ok(scoped.dailyQueue.every((item) => item.nodeId !== "n_ion"));
	});

	it("attributes teaching checks per-proposition when provenance messageIds match", () => {
		const messages = [
			{
				id: "m1",
				role: "assistant",
				content: [{ type: "toolCall", id: "tc1", name: "quiz", arguments: {} }],
				timestamp: 1000,
			},
			{
				id: "tr1",
				role: "toolResult",
				toolCallId: "tc1",
				toolName: "quiz",
				details: { correct: true, dontKnow: false },
				timestamp: 1100,
			},
			{
				id: "m2",
				role: "assistant",
				content: [{ type: "toolCall", id: "tc2", name: "quiz", arguments: {} }],
				timestamp: 2000,
			},
			{
				id: "tr2",
				role: "toolResult",
				toolCallId: "tc2",
				toolName: "quiz",
				details: { correct: false, dontKnow: false },
				timestamp: 2100,
			},
		] as never;
		const checks = extractTeachingChecks("c1", messages);
		assert.equal(checks[0]?.assistantMessageId, "m1");
		assert.equal(checks[1]?.assistantMessageId, "m2");

		const snap = deriveEpistemicSnapshot({
			nodes: [
				{ id: "n1", name: "A", statement: "A", aliases: [], provenance: [{ chatId: "c1", messageId: "m1" }], createdAt: new Date().toISOString() },
				{ id: "n2", name: "B", statement: "B", aliases: [], provenance: [{ chatId: "c1", messageId: "m2" }], createdAt: new Date().toISOString() },
			],
			chains: [],
			practice: [],
			teachingChecksByChat: new Map([["c1", checks]]),
			flashcards: new Map(),
		});
		assert.equal(snap.nodes.n1?.teachingStats.checkPasses, 1);
		assert.equal(snap.nodes.n1?.teachingStats.checkMisses, 0);
		assert.equal(snap.nodes.n2?.teachingStats.checkPasses, 0);
		assert.equal(snap.nodes.n2?.teachingStats.checkMisses, 1);
	});

	it("records and summarizes timed Simulare exam attempts and top recurring deductions", async () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-exams-"));
		const ledgerFile = path.join(tmpDir, "exams.jsonl");
		try {
			const tools = examLogTools({ chatId: "chat_sim", ledgerFile });
			await tools.record_exam_result!.execute("c1", {
				subject: "Matematică M1",
				title: "Simulare 2024",
				score: 76,
				maxScore: 100,
				durationMinutes: 180,
				sections: [
					{ name: "Subiectul I", score: 25, maxScore: 30 },
					{ name: "Subiectul II", score: 23, maxScore: 30 },
					{ name: "Subiectul III", score: 18, maxScore: 30 },
				],
				deductions: [
					{ criterion: "Ipoteza de derivabilitate omisă la Lagrange", pointsLost: 2, topic: "Teorema lui Lagrange", missType: "justification" },
					{ criterion: "Semn greșit la integrarea prin părți", pointsLost: 5, topic: "Integrale definite", missType: "calculation" },
				],
			});
			await tools.record_exam_result!.execute("c2", {
				subject: "Matematică M1",
				title: "Varianta Iunie 2024",
				score: 89,
				maxScore: 100,
				durationMinutes: 175,
				deductions: [
					{ criterion: "Domeniul logaritmului omis", pointsLost: 2, topic: "Teorema lui Lagrange", missType: "justification" },
				],
			});
			const listRes = await tools.list_exam_results!.execute("c3", { subject: "matematica" });
			const text = listRes.content.map((b) => ("text" in b ? b.text : "")).join("\n");
			assert.match(text, /Matematică M1/);
			assert.match(text, /trend \+13%/);
			assert.match(text, /Integrale definite/);
			assert.match(text, /Teorema lui Lagrange/);

			const summary = summarizeExamHistory([
				{ id: "1", recordedAt: "2026-01-01T00:00:00Z", subject: "Română", title: "Sim 1", score: 70, maxScore: 100, deductions: [] },
				{ id: "2", recordedAt: "2026-02-01T00:00:00Z", subject: "Română", title: "Sim 2", score: 85, maxScore: 100, deductions: [] },
			]);
			assert.equal(summary[0]?.trendDeltaPercent, 15);
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	it("parses, cross-references, and atomically updates ~/LearnHarness/syllabi checklists safely", async () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-syllabi-"));
		const mdPath = path.join(tmpDir, "matematica.md");
		const initial = [
			"# Matematică M1",
			"## Analiză",
			"- [ ] Teorema lui Rolle și Lagrange",
			"- [x] Limite de șiruri și funcții",
			"",
		].join("\n");
		fs.writeFileSync(mdPath, initial, "utf8");
		try {
			const items = parseSyllabusMarkdown(initial);
			assert.equal(items.length, 2);
			assert.equal(items[0]?.section, "Analiză");

			const nodes: GraphNode[] = [
				{
					id: "n1",
					name: "Teorema lui Rolle",
					statement: "Derivata se anulează pe (a,b) pentru Teorema lui Rolle și Lagrange.",
					aliases: [],
					provenance: [{ chatId: "c1", messageId: "m1" }],
					createdAt: new Date().toISOString(),
				},
			];
			const ep = deriveEpistemicSnapshot({
				nodes,
				chains: [],
				practice: [{ chatId: "p1", targetIds: ["n1"], outcome: "surrendered", rung: "R4", missClass: "structural", retest: true, at: Date.now() }],
				teachingChecksByChat: new Map(),
				flashcards: new Map(),
			});
			const report = evaluateSyllabusCoverage(items, nodes, ep);
			assert.equal(report.coveragePercent, 50);
			assert.equal(report.items[0]?.worstStatus, "misconceived");

			const tools = syllabusTools({ syllabiDir: tmpDir, getGraphAndEpistemic: () => ({ nodes, epistemic: ep }) });
			const statusRes = await tools.syllabus_status!.execute("s1", { file: "matematica.md" });
			const statusText = statusRes.content.map((b) => ("text" in b ? b.text : "")).join("\n");
			assert.match(statusText, /50%/);
			assert.match(statusText, /worst=misconceived/);

			const upd = await tools.syllabus_update!.execute("s2", {
				file: "matematica.md",
				topic: "Rolle",
				checked: true,
				note: "solid după practică",
			});
			const updText = upd.content.map((b) => ("text" in b ? b.text : "")).join("\n");
			assert.match(updText, /\[x\] Teorema lui Rolle și Lagrange — solid după practică/);
			assert.match(fs.readFileSync(mdPath, "utf8"), /- \[x\] Teorema lui Rolle și Lagrange — solid după practică/);

			// Append new checklist items to an existing syllabus & bootstrap a new multi-item syllabus
			const appRes = await tools.syllabus_update!.execute("s2b", {
				file: "matematica.md",
				topic: "Integrale definite",
				section: "Analiză",
				append: true,
				checked: false,
			});
			assert.match(appRes.content.map((b) => ("text" in b ? b.text : "")).join("\n"), /Appended to matematica\.md/);
			assert.match(fs.readFileSync(mdPath, "utf8"), /- \[ \] Integrale definite/);

			const batchRes = await tools.syllabus_update!.execute("s2c", {
				file: "Română.md",
				addTopics: [
					{ topic: "Ion — Liviu Rebreanu", section: "Proză" },
					{ topic: "Luceafărul — Mihai Eminescu", section: "Poezie", checked: true },
				],
			});
			assert.match(batchRes.content.map((b) => ("text" in b ? b.text : "")).join("\n"), /Created Română\.md: added 2/);
			const roContent = fs.readFileSync(path.join(tmpDir, "Română.md"), "utf8");
			assert.match(roContent, /## Proză\n- \[ \] Ion — Liviu Rebreanu/);
			assert.match(roContent, /## Poezie\n- \[x\] Luceafărul — Mihai Eminescu/);

			// Path traversal guard
			const bad = await tools.syllabus_update!.execute("s3", { file: "../evil.md", topic: "x", checked: true });
			const badText = bad.content.map((b) => ("text" in b ? b.text : "")).join("\n");
			assert.match(badText, /Invalid syllabus filename/);

			const pureUpd = updateSyllabusMarkdown(initial, { topicQuery: "Limite" }, { checked: false });
			assert.ok("updated" in pureUpd && pureUpd.updated.includes("- [ ] Limite"));
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	it("transcribes image-only PDFs via Vision OCR fallback when available in plugin document conversion", async () => {
		const converter = createPluginDocumentConverter({
			convertPdf: async () => ({
				kind: "converted",
				pages: [{ kind: "image-only", number: 1 }],
			}),
			ocrPdfPages: async (_bytes, pages) => ({
				pages: pages.map((p) => ({ kind: "text", number: p.number, markdown: "## Subiectul III\n$$\\int_0^1 x^2\\,dx = \\frac{1}{3}$$" })),
				ocrCount: 1,
				remainingImageOnly: 0,
				available: true,
			}),
		});
		const form = new FormData();
		form.append("file", new File([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31])], "culegere-scan.pdf", { type: "application/pdf" }));
		const req = new Request("http://localhost/upload", { method: "POST", body: form });
		const out = await converter.convert(req, new AbortController().signal);
		assert.match(out.markdown, /\\int_0\^1 x\^2/);
		assert.ok(out.notices.some((n) => /Vision OCR/.test(n)));
	});

	it("extracts inline sketch base64 data URLs into multimodal image blocks and scrubs text payload", () => {
		const tinyPng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
		const extracted = extractEmbeddedImageDataUrls({
			imageDataUrl: `data:image/png;base64,${tinyPng}`,
			note: "Am trasat graficul lui f(x)",
			nested: [{ preview: `data:image/webp;base64,${tinyPng}` }],
		});
		assert.equal(extracted.images.length, 2);
		assert.equal(extracted.images[0]?.type, "image");
		assert.equal(extracted.images[0]?.mimeType, "image/png");
		assert.equal(extracted.images[0]?.data, tinyPng);
		assert.equal(extracted.images[1]?.mimeType, "image/webp");
		const scrubbed = JSON.stringify(extracted.sanitized);
		assert.ok(!scrubbed.includes(tinyPng), "base64 must be scrubbed from text JSON");
		assert.match(scrubbed, /\[image attached\]/);
		assert.match(scrubbed, /Am trasat graficul/);
	});

	it("accepts Romanian diacritics in syllabus filenames and matches short STEM tokens", async () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-syllabi-ro-"));
		const mdPath = path.join(tmpDir, "Matematică & Fizică.md");
		const content = [
			"# Fizică & Chimie",
			"- [ ] Legea lui Ohm și pH-ul soluțiilor",
			"- [ ] Șir numeric convergent",
			"",
		].join("\n");
		fs.writeFileSync(mdPath, content, "utf8");
		try {
			const nodes: GraphNode[] = [
				{
					id: "n_ohm",
					name: "Legea lui Ohm",
					statement: "I = U / R pentru un circuit electric simplu.",
					aliases: [],
					provenance: [{ chatId: "c1", messageId: "m1" }],
					createdAt: new Date().toISOString(),
				},
				{
					id: "n_sir",
					name: "Șir convergent",
					statement: "Orice șir monoton și mărginit este convergent.",
					aliases: [],
					provenance: [{ chatId: "c1", messageId: "m2" }],
					createdAt: new Date().toISOString(),
				},
			];
			const ep = deriveEpistemicSnapshot({
				nodes,
				chains: [],
				practice: [],
				teachingChecksByChat: new Map(),
				flashcards: new Map(),
			});
			const tools = syllabusTools({ syllabiDir: tmpDir, getGraphAndEpistemic: () => ({ nodes, epistemic: ep }) });
			const res = await tools.syllabus_status!.execute("s_ro", { file: "Matematică & Fizică.md" });
			const text = res.content.map((b) => ("text" in b ? b.text : "")).join("\n");
			assert.doesNotMatch(text, /Invalid syllabus filename/);
			assert.match(text, /Ohm/);
			assert.match(text, /n_ohm|1 node/);
			assert.match(text, /Șir numeric convergent/);
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	it("ignores errored problem poses in practice evidence and detects Romanian TTS language", () => {
		const messages = [
			{
				id: "m1",
				role: "assistant",
				content: [{ type: "toolCall", id: "p_err", name: "problem", arguments: { targets: ["n1"] } }],
				timestamp: 1000,
			},
			{
				id: "tr_err",
				role: "toolResult",
				toolCallId: "p_err",
				toolName: "problem",
				isError: true,
				content: [{ type: "text", text: "Pose verification failed" }],
				timestamp: 1050,
			},
			{
				id: "m2",
				role: "assistant",
				content: [{ type: "toolCall", id: "c_orphan", name: "conclude", arguments: { problemId: "p_err", outcome: "solved", finalRung: "R0" } }],
				timestamp: 1100,
			},
		] as never;
		const evidence = extractPracticeEvidence("chat_p", messages);
		assert.equal(evidence.length, 0);

		assert.equal(detectSpeechLang("Teorema lui Rolle se aplică funcțiilor continue."), "ro-RO");
		assert.equal(detectSpeechLang("Tema și viziunea despre lume în romanul Ion."), "ro-RO");
		assert.equal(detectSpeechLang("Compute the definite integral from 0 to 1."), null);

		// Diacritic-aware session Find preserves exact original UTF-16 spans
		const roLine = "Funcția continuă și știința exactă";
		const hits1 = findSessionTextMatches(roLine, "functia");
		assert.equal(hits1.length, 1);
		assert.equal(roLine.slice(hits1[0]!.start, hits1[0]!.end), "Funcția");
		const hits2 = findSessionTextMatches(roLine, "stiinta");
		assert.equal(hits2.length, 1);
		assert.equal(roLine.slice(hits2[0]!.start, hits2[0]!.end), "știința");
		assert.ok((fuzzyScore("luceafarul romana", "Luceafărul — Română Bac") ?? -1) > 0);
	});

	it("gates probing on evidence/derivability, skips blind predictions on declarative notes, and auto-starts bounded lesson material", async () => {
		const { composeInstructions } = await import("../src/agent/teacher-agent.ts");
		const { probeDoneTool } = await import("../src/agent/tools/probe.ts");
		const { formatRetrievalWarmupPrompt } = await import("../src/core/epistemic-state.ts");

		const proberPrompt = composeInstructions("prober");
		assert.match(proberPrompt, /Never quiz the learner blind on untaught declarative material/i);
		assert.match(proberPrompt, /Fresh lesson notes & declarative-material fast path/i);
		assert.match(proberPrompt, /Continuation fast path/i);

		const probeTools = probeDoneTool({ chatId: "c1", chatStore: {} as never, deliver: () => {} });
		const probeDone = probeTools.probe_done;
		assert.ok(probeDone);
		assert.doesNotMatch(probeDone.description, /A topic request alone isn't that evidence/i);
		assert.match(probeDone.description, /fresh lesson notes\/pages/i);

		const teacherPrompt = composeInstructions("teacher");
		assert.match(teacherPrompt, /Bounded material & direct continuations \(zero dead turns\)/i);
		assert.match(teacherPrompt, /The Derivability Gate \(strict\)/i);
		assert.match(teacherPrompt, /Skip `predict` completely on declarative/i);
		assert.match(teacherPrompt, /high-retention declarative loop/i);

		const warmup = formatRetrievalWarmupPrompt([
			{ nodeId: "n1", name: "Test", statement: "Stmt", status: "fragile", retrievability: 0.4, downstreamCount: 1 },
		]);
		assert.ok(warmup);
		assert.match(warmup, /never add extra turns or quiz cold when the learner uploaded fresh lesson notes\/pages/i);
	});
});
