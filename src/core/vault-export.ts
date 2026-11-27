/**
 * Obsidian / Markdown Vault Exporter with [[wikilinks]] & Store-mode ZIP builder
 * (pure, zero external dependencies).
 *
 * Compiles the entire Knowledge Graph into a clean, folder-ready Obsidian vault:
 *   - `_Index.md` (Map of Content grouped by source session)
 *   - `Propositions/<Note Name>.md` (YAML frontmatter, statement, [[Prerequisites]],
 *     [[Leads To]], and source sessions)
 */

import type { GraphChain, GraphNode } from "./contracts.ts";

export interface VaultFile {
	path: string;
	content: string;
}

function sanitizeFileName(raw: string): string {
	const cleaned = raw
		.replace(/[\\/:*?"<>|#^\[\]]+/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 80);
	return cleaned || "Untitled Proposition";
}

function yamlEscape(raw: string): string {
	return `"${raw.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export function compileGraphToObsidianVault(
	graph: { nodes: readonly GraphNode[]; chains: readonly GraphChain[] },
	sessionTitles: Readonly<Record<string, string>>,
): VaultFile[] {
	const files: VaultFile[] = [];
	const usedNames = new Map<string, number>();
	const wikiNameById = new Map<string, string>();

	// Assign unique, Obsidian-safe note names for every proposition.
	for (const node of graph.nodes) {
		const base = sanitizeFileName(node.name);
		const key = base.toLowerCase();
		const count = usedNames.get(key) ?? 0;
		usedNames.set(key, count + 1);
		wikiNameById.set(node.id, count === 0 ? base : `${base} (${count + 1})`);
	}

	// Build premise <-> conclusion adjacency across chains.
	const prerequisitesById = new Map<string, Set<string>>();
	const consequencesById = new Map<string, Set<string>>();
	for (const chain of graph.chains) {
		let prereqs = prerequisitesById.get(chain.conclusion);
		if (!prereqs) {
			prereqs = new Set<string>();
			prerequisitesById.set(chain.conclusion, prereqs);
		}
		for (const p of chain.premises) {
			prereqs.add(p);
			let cons = consequencesById.get(p);
			if (!cons) {
				cons = new Set<string>();
				consequencesById.set(p, cons);
			}
			cons.add(chain.conclusion);
		}
	}

	// Group nodes by first session source for the `_Index.md` Map of Content.
	const bySource = new Map<string, GraphNode[]>();
	for (const node of graph.nodes) {
		const firstChat = node.provenance[0]?.chatId ?? "";
		const label = firstChat ? (sessionTitles[firstChat] ?? firstChat) : "Standalone";
		const bucket = bySource.get(label) ?? [];
		bucket.push(node);
		bySource.set(label, bucket);

		const noteName = wikiNameById.get(node.id)!;
		const prereqs = [...(prerequisitesById.get(node.id) ?? [])]
			.map((id) => wikiNameById.get(id))
			.filter((name): name is string => Boolean(name));
		const cons = [...(consequencesById.get(node.id) ?? [])]
			.map((id) => wikiNameById.get(id))
			.filter((name): name is string => Boolean(name));
		const sources = [...new Set(node.provenance.map((p) => sessionTitles[p.chatId] ?? p.chatId).filter(Boolean))];

		const lines: string[] = [
			"---",
			`id: ${yamlEscape(node.id)}`,
			`title: ${yamlEscape(node.name)}`,
			`tags: [learnharness]`,
			"---",
			"",
			`# ${node.name}`,
			"",
			node.statement.trim(),
			"",
		];
		if (prereqs.length > 0) {
			lines.push("## Prerequisites", "");
			for (const p of prereqs) lines.push(`- [[${p}]]`);
			lines.push("");
		}
		if (cons.length > 0) {
			lines.push("## Leads To", "");
			for (const c of cons) lines.push(`- [[${c}]]`);
			lines.push("");
		}
		if (sources.length > 0) {
			lines.push("## Sources", "");
			for (const s of sources) lines.push(`- ${s}`);
			lines.push("");
		}
		files.push({
			path: `Propositions/${noteName}.md`,
			content: lines.join("\n"),
		});
	}

	// Build `_Index.md` Map of Content.
	const indexLines: string[] = [
		"---",
		'title: "LearnHarness Knowledge Vault"',
		`propositions: ${graph.nodes.length}`,
		`chains: ${graph.chains.length}`,
		"---",
		"",
		"# LearnHarness Knowledge Vault",
		"",
		`Exported ${graph.nodes.length} propositions and ${graph.chains.length} logical chains.`,
		"",
	];
	for (const [group, nodes] of [...bySource.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
		indexLines.push(`## ${group}`, "");
		for (const node of nodes) {
			const noteName = wikiNameById.get(node.id)!;
			indexLines.push(`- [[${noteName}]]`);
		}
		indexLines.push("");
	}
	files.unshift({
		path: "_Index.md",
		content: indexLines.join("\n"),
	});

	return files;
}

// ── Minimal RFC 1952 / PKWARE Store-mode (method 0) ZIP builder ─────────────

const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		table[n] = c >>> 0;
	}
	return table;
})();

function crc32(bytes: Uint8Array): number {
	let c = 0xffffffff;
	for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}

export function buildZipArchive(files: readonly VaultFile[]): Uint8Array {
	const enc = new TextEncoder();
	const localParts: Uint8Array[] = [];
	const centralParts: Uint8Array[] = [];
	let offset = 0;

	for (const file of files) {
		const nameBytes = enc.encode(file.path);
		const dataBytes = enc.encode(file.content);
		const crc = crc32(dataBytes);

		const local = new Uint8Array(30 + nameBytes.length);
		const lv = new DataView(local.buffer);
		lv.setUint32(0, 0x04034b50, true); // Local file header signature
		lv.setUint16(4, 20, true); // Version needed
		lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
		lv.setUint16(8, 0, true); // Store (no compression)
		lv.setUint16(10, 0, true);
		lv.setUint16(12, 0, true);
		lv.setUint32(14, crc, true);
		lv.setUint32(18, dataBytes.length, true);
		lv.setUint32(22, dataBytes.length, true);
		lv.setUint16(26, nameBytes.length, true);
		lv.setUint16(28, 0, true);
		local.set(nameBytes, 30);

		const central = new Uint8Array(46 + nameBytes.length);
		const cv = new DataView(central.buffer);
		cv.setUint32(0, 0x02014b50, true); // Central directory header signature
		cv.setUint16(4, 20, true);
		cv.setUint16(6, 20, true);
		cv.setUint16(8, 0x0800, true);
		cv.setUint16(10, 0, true);
		cv.setUint16(12, 0, true);
		cv.setUint16(14, 0, true);
		cv.setUint32(16, crc, true);
		cv.setUint32(20, dataBytes.length, true);
		cv.setUint32(24, dataBytes.length, true);
		cv.setUint16(28, nameBytes.length, true);
		cv.setUint16(30, 0, true);
		cv.setUint16(32, 0, true);
		cv.setUint16(34, 0, true);
		cv.setUint16(36, 0, true);
		cv.setUint32(38, 0, true);
		cv.setUint32(42, offset, true);
		central.set(nameBytes, 46);

		localParts.push(local, dataBytes);
		centralParts.push(central);
		offset += local.length + dataBytes.length;
	}

	const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
	const eocd = new Uint8Array(22);
	const ev = new DataView(eocd.buffer);
	ev.setUint32(0, 0x06054b50, true);
	ev.setUint16(4, 0, true);
	ev.setUint16(6, 0, true);
	ev.setUint16(8, files.length, true);
	ev.setUint16(10, files.length, true);
	ev.setUint32(12, centralSize, true);
	ev.setUint32(16, offset, true);
	ev.setUint16(20, 0, true);

	const total = offset + centralSize + eocd.length;
	const out = new Uint8Array(total);
	let pos = 0;
	for (const part of localParts) {
		out.set(part, pos);
		pos += part.length;
	}
	for (const part of centralParts) {
		out.set(part, pos);
		pos += part.length;
	}
	out.set(eocd, pos);
	return out;
}
