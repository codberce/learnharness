/**
 * Syllabus (Programa) Markdown Checklist Parser, Matcher & Updater (pure, browser-safe).
 *
 * Keeps human-editable Markdown checklists (`- [ ] Topic` / `- [x] Topic`) as the
 * single source of truth while giving quantified coverage reports joined against
 * the learner's Knowledge Graph and Epistemic State Engine.
 */

import type { GraphNode } from "./contracts/graph.ts";
import { foldDiacritics, type EpistemicSnapshot, type EpistemicStatus } from "./epistemic-state.ts";

export interface SyllabusItem {
	/** 1-based line number in the Markdown file. */
	lineNumber: number;
	/** Section heading above this item, if any. */
	section: string | null;
	checked: boolean;
	/** Clean topic title (without leading `- [ ] ` and trailing annotation). */
	topic: string;
	/** Optional trailing note after ` — ` or ` | `. */
	note?: string;
}

export interface SyllabusTopicHealth {
	item: SyllabusItem;
	matchedNodes: number;
	worstStatus: EpistemicStatus | "none";
	averageRetrievability: number | null;
}

export interface SyllabusReport {
	totalItems: number;
	checkedItems: number;
	coveragePercent: number;
	items: SyllabusTopicHealth[];
}

const CHECKBOX_RE = /^(\s*[-*]\s+)\[([ xX])\]\s+(.+?)\s*$/;
const HEADING_RE = /^\s*#{1,6}\s+(.+?)\s*$/;

export function parseSyllabusMarkdown(markdown: string): SyllabusItem[] {
	const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
	const items: SyllabusItem[] = [];
	let currentSection: string | null = null;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i]!;
		const h = HEADING_RE.exec(line);
		if (h) {
			currentSection = h[1]!.trim();
			continue;
		}
		const m = CHECKBOX_RE.exec(line);
		if (!m) continue;
		const checked = m[2]!.toLowerCase() === "x";
		const rawBody = m[3]!.trim();
		const noteSep = rawBody.indexOf(" — ");
		const topic = noteSep >= 0 ? rawBody.slice(0, noteSep).trim() : rawBody;
		const note = noteSep >= 0 ? rawBody.slice(noteSep + 3).trim() : undefined;
		items.push({
			lineNumber: i + 1,
			section: currentSection,
			checked,
			topic,
			...(note ? { note } : {}),
		});
	}
	return items;
}

/** Update a single checklist item matched by 1-based lineNumber or case/diacritic-insensitive topic substring. */
export function updateSyllabusMarkdown(
	markdown: string,
	target: { lineNumber?: number; topicQuery?: string },
	update: { checked: boolean; note?: string },
): { updated: string; matchedItem: SyllabusItem } | { error: string } {
	const eol = markdown.includes("\r\n") ? "\r\n" : "\n";
	const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
	const items = parseSyllabusMarkdown(markdown);

	let match: SyllabusItem | undefined;
	if (typeof target.lineNumber === "number") {
		match = items.find((it) => it.lineNumber === target.lineNumber);
	}
	if (!match && target.topicQuery && target.topicQuery.trim()) {
		const q = foldDiacritics(target.topicQuery.trim());
		match =
			items.find((it) => foldDiacritics(it.topic) === q) ??
			items.find((it) => foldDiacritics(it.topic).includes(q));
	}
	if (!match) {
		return { error: `No syllabus checklist item matched ${target.lineNumber ? `line ${target.lineNumber}` : `"${target.topicQuery ?? ""}"`}.` };
	}

	const idx = match.lineNumber - 1;
	const orig = lines[idx]!;
	const m = CHECKBOX_RE.exec(orig);
	if (!m) return { error: `Line ${match.lineNumber} is not a Markdown checkbox item.` };
	const prefix = m[1]!;
	const box = update.checked ? "x" : " ";
	const cleanNote = update.note?.trim();
	const body = cleanNote ? `${match.topic} — ${cleanNote}` : match.topic;
	lines[idx] = `${prefix}[${box}] ${body}`;
	return {
		updated: lines.join(eol),
		matchedItem: { ...match, checked: update.checked, ...(cleanNote ? { note: cleanNote } : { note: undefined }) },
	};
}

export interface NewSyllabusEntry {
	topic: string;
	section?: string;
	checked?: boolean;
	note?: string;
}

/** Append one or more checklist items to a Markdown syllabus (under matching `## <section>`
 *  headings when provided, skipping exact duplicate topics). */
export function appendSyllabusItems(
	markdown: string,
	entries: readonly NewSyllabusEntry[],
): { updated: string; added: number; skipped: number } {
	const eol = markdown.includes("\r\n") ? "\r\n" : "\n";
	const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
	// Strip trailing empty lines so appending stays tidy.
	while (lines.length > 0 && lines[lines.length - 1]!.trim() === "") lines.pop();

	const existing = new Set(parseSyllabusMarkdown(markdown).map((it) => foldDiacritics(it.topic)));
	let added = 0;
	let skipped = 0;

	for (const entry of entries) {
		const cleanTopic = entry.topic.trim();
		if (!cleanTopic) continue;
		const key = foldDiacritics(cleanTopic);
		if (existing.has(key)) {
			skipped++;
			continue;
		}
		existing.add(key);
		const box = entry.checked ? "x" : " ";
		const suffix = entry.note?.trim() ? ` — ${entry.note.trim()}` : "";
		const itemLine = `- [${box}] ${cleanTopic}${suffix}`;
		const sec = entry.section?.trim();
		if (sec) {
			const secKey = foldDiacritics(sec);
			let headingIdx = -1;
			for (let i = 0; i < lines.length; i++) {
				const hm = HEADING_RE.exec(lines[i]!);
				if (hm && foldDiacritics(hm[1]!.trim()) === secKey) {
					headingIdx = i;
					break;
				}
			}
			if (headingIdx >= 0) {
				// Insert right before the next heading (or at EOF).
				let insertAt = lines.length;
				for (let i = headingIdx + 1; i < lines.length; i++) {
					if (HEADING_RE.test(lines[i]!)) {
						insertAt = i;
						break;
					}
				}
				while (insertAt > headingIdx + 1 && lines[insertAt - 1]!.trim() === "") insertAt--;
				lines.splice(insertAt, 0, itemLine);
			} else {
				if (lines.length > 0) lines.push("");
				lines.push(`## ${sec}`, itemLine);
			}
		} else {
			lines.push(itemLine);
		}
		added++;
	}

	return {
		updated: lines.join(eol) + eol,
		added,
		skipped,
	};
}

const STATUS_SEVERITY: Record<EpistemicStatus, number> = {
	misconceived: 6,
	fragile: 5,
	decaying: 4,
	untested: 3,
	"lesson-active": 2,
	retrievable: 1,
	solid: 0,
};

const SYLLABUS_STOPWORDS = new Set([
	"de", "la", "in", "si", "cu", "pe", "un", "al", "ai", "ale", "din", "sau", "ori", "dar", "ca", "ce", "se", "nu", "mai", "prin", "pentru", "despre", "dupa", "fara",
	"the", "and", "for", "with", "from", "of", "to", "in", "on", "by", "or", "as", "an", "at",
]);

/** Cross-reference parsed syllabus items against the Knowledge Graph + Epistemic Snapshot. */
export function evaluateSyllabusCoverage(
	items: readonly SyllabusItem[],
	nodes: readonly GraphNode[],
	epistemic: EpistemicSnapshot,
): SyllabusReport {
	const indexedNodes = nodes.map((n) => ({
		node: n,
		haystack: foldDiacritics(`${n.name} ${n.statement} ${n.aliases.join(" ")}`),
	}));

	const evaluated: SyllabusTopicHealth[] = items.map((item) => {
		const tokens = foldDiacritics(item.topic)
			.split(/[^\p{L}\p{N}]+/u)
			.filter((t) => t.length >= 2 && !SYLLABUS_STOPWORDS.has(t));
		if (tokens.length === 0) {
			return { item, matchedNodes: 0, worstStatus: "none", averageRetrievability: null };
		}
		const minHits = tokens.length >= 3 ? 2 : 1;
		const matchedIds: string[] = [];
		for (const entry of indexedNodes) {
			let hits = 0;
			for (const tok of tokens) {
				if (entry.haystack.includes(tok)) hits++;
			}
			if (hits >= minHits) matchedIds.push(entry.node.id);
		}
		if (matchedIds.length === 0) {
			return { item, matchedNodes: 0, worstStatus: "none", averageRetrievability: null };
		}
		let worst: EpistemicStatus = "solid";
		let rSum = 0;
		let rCount = 0;
		for (const id of matchedIds) {
			const st = epistemic.nodes[id];
			if (!st) continue;
			if (STATUS_SEVERITY[st.status] > STATUS_SEVERITY[worst]) worst = st.status;
			rSum += st.retrievability;
			rCount++;
		}
		return {
			item,
			matchedNodes: matchedIds.length,
			worstStatus: rCount > 0 ? worst : "none",
			averageRetrievability: rCount > 0 ? Number((rSum / rCount).toFixed(3)) : null,
		};
	});

	const checkedItems = items.filter((i) => i.checked).length;
	const coveragePercent = items.length > 0 ? Number(((checkedItems / items.length) * 100).toFixed(1)) : 0;
	return {
		totalItems: items.length,
		checkedItems,
		coveragePercent,
		items: evaluated,
	};
}
