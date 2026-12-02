import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import { appendSyllabusItems, evaluateSyllabusCoverage, parseSyllabusMarkdown, updateSyllabusMarkdown } from "../../core/syllabus.ts";
import { foldDiacritics, type EpistemicSnapshot } from "../../core/epistemic-state.ts";
import { sourceIdsInFolders, type SourceOrganization } from "../../core/source-organization.ts";
import type { GraphNode } from "../../core/contracts/graph.ts";
import { writeFileAtomicSync } from "../../store/atomic-write.ts";

const SAFE_SYLLABUS_NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N}._\-\s()&,+]{0,80}\.md$/iu;

export function resolveSyllabiDir(): string {
	if (process.env.LH_SYLLABI_DIR && process.env.LH_SYLLABI_DIR.trim()) {
		return path.resolve(process.env.LH_SYLLABI_DIR.trim());
	}
	return path.join(os.homedir(), "LearnHarness", "syllabi");
}

function safeSyllabusPath(dir: string, rawFile: string): string | null {
	const name = rawFile.trim().endsWith(".md") ? rawFile.trim() : `${rawFile.trim()}.md`;
	if (!SAFE_SYLLABUS_NAME_RE.test(name) || name.includes("..") || name.includes("/") || name.includes("\\")) {
		return null;
	}
	const root = path.resolve(dir) + path.sep;
	const resolved = path.resolve(dir, name);
	if (!resolved.startsWith(root)) return null;
	return resolved;
}

const syllabusStatusInput = Type.Object({
	file: Type.Optional(Type.String({ minLength: 1, description: "Syllabus Markdown filename inside ~/LearnHarness/syllabi/ (e.g. 'matematica.md' or 'romana'). Omit to list all available syllabus files." })),
	folder: Type.Optional(Type.String({ minLength: 1, description: "Optional subject folder name to scope the Knowledge Graph join (auto-inferred from the syllabus filename when a matching folder exists)." })),
});

const syllabusUpdateInput = Type.Object({
	file: Type.String({ minLength: 1, description: "Syllabus Markdown filename inside ~/LearnHarness/syllabi/ (e.g. 'matematica.md')." }),
	topic: Type.Optional(Type.String({ minLength: 1, description: "Checklist topic text (or unique substring) to update or append." })),
	lineNumber: Type.Optional(Type.Integer({ minimum: 1, description: "Optional 1-based line number from syllabus_status." })),
	checked: Type.Optional(Type.Boolean({ description: "true to mark [x] (demonstrated mastery/covered), false to mark [ ] (needs work/uncovered). Defaults to false when appending." })),
	note: Type.Optional(Type.String({ description: "Optional short trailing status note after ' — ', e.g. 'solid' or 'fragile: Rolle hypotheses'." })),
	section: Type.Optional(Type.String({ minLength: 1, description: "Optional Markdown section heading (e.g. 'Analiză') when appending a new topic." })),
	append: Type.Optional(Type.Boolean({ description: "Set true to append `topic` as a new checklist item (creates the file if missing, or inserts under `section` in an existing file)." })),
	addTopics: Type.Optional(
		Type.Array(
			Type.Object({
				topic: Type.String({ minLength: 1 }),
				section: Type.Optional(Type.String({ minLength: 1 })),
				checked: Type.Optional(Type.Boolean()),
				note: Type.Optional(Type.String()),
			}),
			{ minItems: 1, maxItems: 200, description: "Optional batch of checklist items to append to a new or existing syllabus file in one atomic write." },
		),
	),
});

export interface SyllabusToolContext {
	syllabiDir?: string;
	getGraphAndEpistemic?: () => { nodes: readonly GraphNode[]; epistemic: EpistemicSnapshot };
	sourceOrganization?: () => SourceOrganization;
}

export function syllabusReadTools(ctx: SyllabusToolContext = {}): Record<string, AgentTool<any>> {
	return {
		syllabus_status: {
			name: "syllabus_status",
			label: "syllabus_status",
			description:
				"Inspect local Markdown syllabus checklists under ~/LearnHarness/syllabi/ and compute quantified curriculum coverage joined against the Knowledge Graph and Epistemic State Engine.",
			parameters: syllabusStatusInput,
			execute: serverExecute("syllabus_status", syllabusStatusInput, async ({ file, folder }): Promise<string> => {
				const dir = ctx.syllabiDir ?? resolveSyllabiDir();
				if (!file) {
					if (!fs.existsSync(/* turbopackIgnore: true */ dir)) {
						return `No syllabi directory found yet at ${dir}. The learner can place Markdown checklists (e.g. matematica.md, romana.md, informatica.md) there.`;
					}
					const files = fs.readdirSync(/* turbopackIgnore: true */ dir).filter((f) => f.toLowerCase().endsWith(".md")).sort();
					if (files.length === 0) return `No .md syllabus files found in ${dir}.`;
					const lines = files.map((f) => {
						try {
							const items = parseSyllabusMarkdown(fs.readFileSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ dir, f), "utf8"));
							const checked = items.filter((i) => i.checked).length;
							const pct = items.length ? Math.round((checked / items.length) * 100) : 0;
							return `- **${f}**: ${checked}/${items.length} checked (${pct}%)`;
						} catch {
							return `- **${f}** (unreadable)`;
						}
					});
					return `Available syllabi in ${dir}:\n${lines.join("\n")}`;
				}

				const target = safeSyllabusPath(dir, file);
				if (!target) return `Invalid syllabus filename "${file}". Use a plain .md filename inside ~/LearnHarness/syllabi/.`;
				if (!fs.existsSync(/* turbopackIgnore: true */ target)) return `Syllabus file not found: ${path.basename(target)} (in ${dir}).`;

				const md = fs.readFileSync(/* turbopackIgnore: true */ target, "utf8");
				const items = parseSyllabusMarkdown(md);
				if (items.length === 0) return `${path.basename(target)} contains no Markdown checklist items (- [ ] / - [x]).`;

				const graphCtx = ctx.getGraphAndEpistemic?.();
				if (!graphCtx) {
					const checked = items.filter((i) => i.checked).length;
					const lines = items.map((i) => `L${i.lineNumber} [${i.checked ? "x" : " "}] ${i.section ? `(${i.section}) ` : ""}${i.topic}${i.note ? ` — ${i.note}` : ""}`);
					return `${path.basename(target)}: ${checked}/${items.length} checked.\n${lines.join("\n")}`;
				}

				let scopedNodes = graphCtx.nodes;
				let appliedFolderLabel: string | null = null;
				const org = ctx.sourceOrganization?.();
				if (org && org.folders.length > 0) {
					const needle = foldDiacritics(folder?.trim() || path.basename(target, ".md")).trim();
					if (needle) {
						const matchedFolders = org.folders.filter((f) => {
							const folded = foldDiacritics(f.name).trim();
							return folded.length >= 2 && (folded.includes(needle) || needle.includes(folded));
						});
						if (matchedFolders.length > 0) {
							const allowedSources = sourceIdsInFolders(org, matchedFolders.map((f) => f.id));
							scopedNodes = graphCtx.nodes.filter((n) => n.provenance.some((p) => allowedSources.has(p.chatId)));
							appliedFolderLabel = matchedFolders.map((f) => f.name).join(", ");
						}
					}
				}

				const report = evaluateSyllabusCoverage(items, scopedNodes, graphCtx.epistemic);
				const lines: string[] = [
					`## Syllabus Coverage: ${path.basename(target)}${appliedFolderLabel ? ` [folder: ${appliedFolderLabel}]` : ""} (${report.checkedItems}/${report.totalItems} checked — ${report.coveragePercent}%)`,
				];
				for (const entry of report.items) {
					const { item, matchedNodes, worstStatus, averageRetrievability } = entry;
					const epTag = matchedNodes > 0
						? ` [graph: ${matchedNodes} node(s), worst=${worstStatus}${averageRetrievability !== null ? `, R≈${Math.round(averageRetrievability * 100)}%` : ""}]`
						: " [graph: untouched]";
					lines.push(`- L${item.lineNumber} [${item.checked ? "x" : " "}] ${item.section ? `**${item.section}** · ` : ""}${item.topic}${item.note ? ` — ${item.note}` : ""}${epTag}`);
				}
				return lines.join("\n");
			}),
		},
	};
}

export function syllabusTools(ctx: SyllabusToolContext = {}): Record<string, AgentTool<any>> {
	return {
		...syllabusReadTools(ctx),
		syllabus_update: {
			name: "syllabus_update",
			label: "syllabus_update",
			description:
				"Update or append Markdown checklist items ([x] or [ ]) inside ~/LearnHarness/syllabi/ (creates the file if missing when appending/adding topics). Scoped strictly to ~/LearnHarness/syllabi/*.md.",
			parameters: syllabusUpdateInput,
			execute: serverExecute("syllabus_update", syllabusUpdateInput, async ({ file, topic, lineNumber, checked, note, section, append, addTopics }): Promise<string> => {
				const dir = ctx.syllabiDir ?? resolveSyllabiDir();
				const target = safeSyllabusPath(dir, file);
				if (!target) return `Invalid syllabus filename "${file}". Use a plain .md filename inside ~/LearnHarness/syllabi/.`;

				const exists = fs.existsSync(/* turbopackIgnore: true */ target);
				const baseContent = exists ? fs.readFileSync(/* turbopackIgnore: true */ target, "utf8") : `# ${path.basename(target, ".md")}\n`;

				if (Array.isArray(addTopics) && addTopics.length > 0) {
					fs.mkdirSync(dir, { recursive: true });
					const res = appendSyllabusItems(baseContent, addTopics);
					writeFileAtomicSync(target, res.updated);
					return `${exists ? "Updated" : "Created"} ${path.basename(target)}: added ${res.added} checklist item(s)${res.skipped ? ` (${res.skipped} duplicate skipped)` : ""}.`;
				}

				if (append || !exists) {
					if (!topic || !topic.trim()) {
						return exists
							? `Provide a topic when append=true for ${path.basename(target)}.`
							: `Syllabus file not found: ${path.basename(target)} (in ${dir}). Provide topic or addTopics to create it.`;
					}
					fs.mkdirSync(dir, { recursive: true });
					const res = appendSyllabusItems(baseContent, [{ topic: topic.trim(), section, checked: checked ?? false, note }]);
					writeFileAtomicSync(target, res.updated);
					return res.added > 0
						? `${exists ? "Appended to" : "Created"} ${path.basename(target)}: [${checked ? "x" : " "}] ${topic.trim()}${note?.trim() ? ` — ${note.trim()}` : ""}`
						: `Topic "${topic.trim()}" already exists in ${path.basename(target)}.`;
				}

				const result = updateSyllabusMarkdown(baseContent, { lineNumber, topicQuery: topic }, { checked: checked ?? false, note });
				if ("error" in result) return result.error;
				writeFileAtomicSync(target, result.updated);
				return `Updated ${path.basename(target)} L${result.matchedItem.lineNumber}: [${checked ? "x" : " "}] ${result.matchedItem.topic}${result.matchedItem.note ? ` — ${result.matchedItem.note}` : ""}`;
			}),
		},
	};
}
