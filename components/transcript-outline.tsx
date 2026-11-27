"use client";

import { useEffect, useMemo, useState } from "react";
import { ListTreeIcon, PanelRightCloseIcon } from "lucide-react";
import type { LhViewMessage, Phase3 } from "@/src/core";
import { cn } from "@/lib/utils";

export interface OutlineEntry {
	id: string;
	anchorId: string;
	label: string;
	kind: "phase" | "heading" | "card";
}

const STORAGE_KEY = "lh:transcript-outline-open";

const PHASE_LABELS: Record<Phase3, string> = {
	probe: "Probing",
	plan: "Planning",
	teach: "Teaching",
};

function cleanHeadingText(raw: string): string {
	return raw
		.replace(/[*_`~]/g, "")
		.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
		.replace(/\s+/g, " ")
		.trim();
}

/**
 * Pure landmark extractor for long teaching/practice transcripts:
 * picks phase boundaries, markdown section headings (## / ###), and
 * interactive derivation / problem cards without inventing noise.
 */
export function extractTranscriptOutline(
	messages: readonly LhViewMessage[],
	phases: readonly Phase3[],
): OutlineEntry[] {
	const entries: OutlineEntry[] = [];
	let lastPhase: Phase3 | null = null;
	const seenLabels = new Set<string>();

	for (let i = 0; i < messages.length; i++) {
		const m = messages[i]!;
		const anchorId = `outline-msg-${i}`;
		const phase = phases[i];

		if (phase && phase !== lastPhase && m.role === "assistant") {
			lastPhase = phase;
			entries.push({
				id: `phase-${phase}-${i}`,
				anchorId,
				label: PHASE_LABELS[phase],
				kind: "phase",
			});
		}

		if (m.role !== "assistant") continue;

		for (let pi = 0; pi < m.parts.length; pi++) {
			const part = m.parts[pi]!;
			if (part.type === "text" && typeof part.text === "string") {
				const lines = part.text.split("\n");
				for (const line of lines) {
					const match = /^\s{0,3}#{2,3}\s+(.+?)\s*#*$/.exec(line);
					if (!match) continue;
					const label = cleanHeadingText(match[1]!);
					if (label.length < 3) continue;
					const dedupeKey = `h:${label.toLowerCase()}`;
					if (seenLabels.has(dedupeKey)) continue;
					seenLabels.add(dedupeKey);
					entries.push({
						id: `h-${i}-${pi}-${entries.length}`,
						anchorId,
						label,
						kind: "heading",
					});
					break; // At most one primary heading per text block to keep outline concise.
				}
			} else if (part.type.startsWith("tool-")) {
				const toolName = part.type.slice("tool-".length);
				const rec = part as { input?: Record<string, unknown>; output?: Record<string, unknown> };
				const title =
					(typeof rec.input?.title === "string" && rec.input.title.trim()) ||
					(typeof rec.output?.title === "string" && rec.output.title.trim()) ||
					"";
				if ((toolName === "derivation_problem" || toolName === "problem") && title) {
					entries.push({
						id: `card-${i}-${pi}`,
						anchorId,
						label: title,
						kind: "card",
					});
				}
			}
		}
	}

	return entries;
}

/**
 * Whisper-quiet collapsible transcript outline in the right margin on wide
 * desktop screens (`xl+`). Never touches the centered reading column and
 * vanishes completely on shorter sessions (< 2 landmarks) or narrower viewports.
 */
export function TranscriptOutline({
	messages,
	phases,
	containerRef,
}: {
	messages: readonly LhViewMessage[];
	phases: readonly Phase3[];
	containerRef: React.RefObject<HTMLElement | null>;
}) {
	const entries = useMemo(() => extractTranscriptOutline(messages, phases), [messages, phases]);
	const [open, setOpen] = useState(true);

	useEffect(() => {
		try {
			const stored = window.localStorage.getItem(STORAGE_KEY);
			if (stored === "0") setOpen(false);
		} catch {}
	}, []);

	const toggle = () => {
		setOpen((prev) => {
			const next = !prev;
			try {
				window.localStorage.setItem(STORAGE_KEY, next ? "1" : "0");
			} catch {}
			return next;
		});
	};

	if (entries.length < 2) return null;

	const jumpTo = (anchorId: string) => {
		const root = containerRef.current;
		if (!root) return;
		const target = root.querySelector<HTMLElement>(`[data-outline-anchor="${CSS.escape(anchorId)}"]`);
		target?.scrollIntoView({ behavior: "smooth", block: "start" });
	};

	return (
		<aside
			aria-label="Transcript outline"
			data-testid="transcript-outline"
			className={cn(
				"hidden shrink-0 border-l border-border/40 py-4 xl:flex flex-col",
				open ? "w-48 px-3" : "w-10 items-center px-1",
			)}
		>
			{!open ? (
				<button
					type="button"
					onClick={toggle}
					title="Show transcript outline"
					aria-label="Show transcript outline"
					className="flex size-7 items-center justify-center rounded-md text-muted-foreground/60 transition-colors hover:bg-accent hover:text-foreground"
				>
					<ListTreeIcon className="size-3.5" />
				</button>
			) : (
				<div className="flex min-h-0 flex-1 flex-col">
					<div className="mb-2 flex items-center justify-between pl-1.5">
						<span className="text-[10px] uppercase tracking-widest text-muted-foreground/60">Outline</span>
						<button
							type="button"
							onClick={toggle}
							title="Hide outline"
							aria-label="Hide outline"
							className="rounded p-1 text-muted-foreground/50 transition-colors hover:bg-accent hover:text-foreground"
						>
							<PanelRightCloseIcon className="size-3" />
						</button>
					</div>
					<nav className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto">
						{entries.map((entry) => (
							<button
								key={entry.id}
								type="button"
								title={entry.label}
								onClick={() => jumpTo(entry.anchorId)}
								className={cn(
									"block w-full truncate rounded-sm px-1.5 py-1 text-left transition-colors hover:bg-accent/60 hover:text-foreground",
									entry.kind === "phase"
										? "text-[10px] font-medium uppercase tracking-wider text-muted-foreground/80"
										: entry.kind === "card"
											? "text-[11px] text-muted-foreground/80"
											: "text-[11px] text-muted-foreground/65",
								)}
							>
								{entry.label}
							</button>
						))}
					</nav>
				</div>
			)}
		</aside>
	);
}
