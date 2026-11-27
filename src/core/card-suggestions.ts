/**
 * Deterministic Session Flashcard Suggester (pure, browser-safe).
 *
 * Extracts high-signal Q/A flashcard drafts from a session's linked Knowledge
 * Graph propositions, interactive quiz checks, and structured definitions in
 * assistant explanations — instant, zero extra model tokens.
 */

import type { ChatRecord, GraphNode } from "./contracts.ts";

export interface SuggestedFlashcard {
	id: string;
	name: string;
	question: string;
	answer: string;
	source: "graph" | "check" | "definition";
}

function cleanInline(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}

export function suggestFlashcardsFromSession(
	chat: Pick<ChatRecord, "id" | "title" | "messages">,
	graph: { nodes: readonly GraphNode[] },
	maxCards = 8,
): SuggestedFlashcard[] {
	const out: SuggestedFlashcard[] = [];
	const seen = new Set<string>();

	const pushCard = (card: SuggestedFlashcard) => {
		if (out.length >= maxCards) return;
		const key = card.question.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().slice(0, 64);
		if (!key || seen.has(key)) return;
		seen.add(key);
		out.push(card);
	};

	// 1. Propositions extracted from this session (highest epistemic precision)
	for (const node of graph.nodes) {
		if (!node.provenance.some((p) => p.chatId === chat.id)) continue;
		const name = cleanInline(node.name);
		const statement = node.statement.trim();
		if (!name || !statement) continue;
		pushCard({
			id: `graph:${node.id}`,
			name,
			question: `State and explain: ${name}`,
			answer: statement,
			source: "graph",
		});
	}

	// 2. Interactive quiz / probe questions posed during the session
	for (let i = 0; i < chat.messages.length; i++) {
		const msg = chat.messages[i]!;
		if (msg.role !== "assistant" || !Array.isArray(msg.content)) continue;
		for (const part of msg.content) {
			if (part.type !== "toolCall") continue;
			if (part.name !== "quiz" && part.name !== "probe") continue;
			const args = (part.arguments ?? {}) as { questions?: Array<{ question?: string; prompt?: string; answer?: string; explanation?: string; options?: Array<{ label?: string; text?: string; correct?: boolean }> }> };
			if (!Array.isArray(args.questions)) continue;
			for (let qi = 0; qi < args.questions.length; qi++) {
				const q = args.questions[qi];
				const prompt = cleanInline(String(q?.question ?? q?.prompt ?? ""));
				if (prompt.length < 12) continue;
				let answer = cleanInline(String(q?.explanation ?? q?.answer ?? ""));
				if (!answer && Array.isArray(q?.options)) {
					const correct = q.options.filter((o) => o?.correct).map((o) => cleanInline(String(o.label ?? o.text ?? ""))).filter(Boolean);
					if (correct.length > 0) answer = correct.join("; ");
				}
				if (!answer) continue;
				pushCard({
					id: `check:${i}:${qi}`,
					name: prompt.slice(0, 68),
					question: prompt,
					answer,
					source: "check",
				});
			}
		}
	}

	// 3. Structured markdown definitions (**Term**: explanation / **Term** — explanation)
	for (let i = 0; i < chat.messages.length; i++) {
		const msg = chat.messages[i]!;
		if (msg.role !== "assistant" || !Array.isArray(msg.content)) continue;
		for (const part of msg.content) {
			if (part.type !== "text" || typeof part.text !== "string") continue;
			const lines = part.text.split("\n");
			for (let li = 0; li < lines.length; li++) {
				const line = lines[li]!.trim();
				const match = /^(?:[-*]\s+)?\*\*([^*]{3,70})\*\*\s*(?::|—|–|-)\s+(.{20,360})$/.exec(line);
				if (!match) continue;
				const term = cleanInline(match[1]!);
				const def = cleanInline(match[2]!);
				if (/^(note|tip|hint|example|warning|goal|step \d+)$/i.test(term)) continue;
				pushCard({
					id: `def:${i}:${li}`,
					name: term,
					question: `What is ${term}?`,
					answer: def,
					source: "definition",
				});
			}
		}
	}

	return out;
}
