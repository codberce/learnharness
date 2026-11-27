/**
 * Textbook Chapter Compiler (pure, browser-safe).
 *
 * Compiles a LearnHarness session + its extracted knowledge-graph nodes &
 * conjunctive chains into a clean, Obsidian-ready Markdown textbook chapter
 * with YAML frontmatter, derivation outlines, and review takeaways.
 */

import type { ChatRecord, GraphChain, GraphNode } from "./contracts.ts";
import type { LhMessage } from "./native-messages.ts";

function formatDerivationLine(chain: GraphChain, byId: Record<string, GraphNode>): string {
	const premises = chain.premises.map((id) => byId[id]?.name ?? id);
	const conclusion = byId[chain.conclusion]?.name ?? chain.conclusion;
	return premises.length > 0 ? `${premises.join(" ∧ ")} ⇒ ${conclusion}` : conclusion;
}

function assistantPlainText(msg: LhMessage): string {
	if (msg.role !== "assistant" || !Array.isArray(msg.content)) return "";
	return msg.content
		.filter((part): part is { type: "text"; text: string } => part.type === "text" && typeof part.text === "string")
		.map((part) => part.text)
		.join("\n\n");
}

export interface CompiledTextbookChapter {
	title: string;
	filename: string;
	markdown: string;
	propositionCount: number;
	chainCount: number;
}

function slugify(title: string): string {
	return (
		title
			.normalize("NFD")
			.replace(/[\u0300-\u036f]/g, "")
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "")
			.slice(0, 64) || "session-notes"
	);
}

export function compileSessionToTextbookMarkdown(
	chat: Pick<ChatRecord, "id" | "title" | "kind" | "createdAt" | "updatedAt" | "messages" | "tree">,
	graph: { nodes: GraphNode[]; chains: GraphChain[] },
): CompiledTextbookChapter {
	const sessionNodes = graph.nodes.filter((n) => n.provenance.some((p) => p.chatId === chat.id));
	const sessionNodeIds = new Set(sessionNodes.map((n) => n.id));
	const allById = Object.fromEntries(graph.nodes.map((n) => [n.id, n]));
	const sessionChains = graph.chains.filter(
		(c) => sessionNodeIds.has(c.conclusion) || c.premises.some((p) => sessionNodeIds.has(p)),
	);

	const lines: string[] = [];
	const safeTitle = chat.title || "Untitled Chapter";
	lines.push("---");
	lines.push(`title: "${safeTitle.replace(/"/g, '\\"')}"`);
	lines.push(`session_id: ${chat.id}`);
	lines.push(`kind: ${chat.kind ?? "teach"}`);
	lines.push(`created: ${chat.createdAt.slice(0, 10)}`);
	lines.push(`propositions: ${sessionNodes.length}`);
	lines.push(`chains: ${sessionChains.length}`);
	lines.push("---", "");
	lines.push(`# ${safeTitle}`, "");

	if (chat.tree && chat.tree.nodes.length > 0) {
		lines.push("## Learning Roadmap", "");
		for (const node of chat.tree.nodes) {
			lines.push(`- **${node.title}**`);
		}
		lines.push("");
	}

	if (sessionNodes.length > 0) {
		lines.push("## Core Propositions", "");
		for (const node of sessionNodes) {
			lines.push(`### [[${node.name}]]`);
			lines.push("");
			lines.push(node.statement);
			if (node.aliases.length > 0) {
				lines.push("");
				lines.push(`*Also phrased as:* ${node.aliases.join(" · ")}`);
			}
			lines.push("");
		}
	}

	if (sessionChains.length > 0) {
		lines.push("## Logical Derivations", "");
		for (const chain of sessionChains) {
			lines.push(`- ${formatDerivationLine(chain, allById)}`);
		}
		lines.push("");
	}

	// Extract substantive tutor explanations from assistant messages
	const sections: string[] = [];
	for (const msg of chat.messages) {
		if (msg.role !== "assistant") continue;
		const text = assistantPlainText(msg).trim();
		if (text.length >= 60) sections.push(text);
	}
	if (sections.length > 0) {
		lines.push("## Key Explanations & Walkthrough", "");
		sections.forEach((sec, idx) => {
			lines.push(`### Section ${idx + 1}`, "");
			lines.push(sec, "");
		});
	}

	const markdown = lines.join("\n").trim() + "\n";
	return {
		title: safeTitle,
		filename: `${slugify(safeTitle)}.md`,
		markdown,
		propositionCount: sessionNodes.length,
		chainCount: sessionChains.length,
	};
}
