import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compileSessionToTextbookMarkdown } from "../src/core/textbook-compiler.ts";
import { buildAnswer, type QuestionData } from "../src/core/question-core.ts";
import { stripMarkdownForSpeech } from "../components/tts-button.tsx";
import type { ChatRecord, GraphChain, GraphNode } from "../src/core/contracts.ts";

describe("v0.8 Milestone 7 UX, Calibration Hygiene, TTS & Textbook Compiler", () => {
	it("compileSessionToTextbookMarkdown generates Obsidian-ready chapter with frontmatter, propositions, and chains", () => {
		const chat: Pick<ChatRecord, "id" | "title" | "kind" | "createdAt" | "updatedAt" | "messages" | "tree"> = {
			id: "chat_1",
			title: "Fourier Transform Foundations",
			kind: "teach",
			createdAt: "2026-11-20T10:00:00Z",
			updatedAt: "2026-11-20T11:00:00Z",
			tree: {
				version: 1,
				nodes: [
					{ id: "n1", title: "Orthogonality of sinusoids" },
					{ id: "n2", title: "Fourier coefficient projection" },
				],
				edges: [{ from: "n1", to: "n2" }],
			},
			messages: [
				{
					id: "m1",
					role: "assistant",
					content: [
						{
							type: "text",
							text: "Because complex exponentials form an orthogonal basis on L^2, projecting any periodic signal onto e^{i omega t} isolates the exact amplitude and phase of that frequency component.",
						},
					],
					api: "anthropic-messages",
					provider: "anthropic",
					model: "claude-sonnet-4-5",
					usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
					stopReason: "stop",
					timestamp: Date.now(),
				},
			],
		};
		const nodes: GraphNode[] = [
			{ id: "p1", name: "Sinusoid Orthogonality", statement: "Distinct harmonics have zero inner product.", aliases: ["Orthogonal Fourier basis"], createdAt: "2026-11-20T10:00:00Z", provenance: [{ chatId: "chat_1", messageId: "m1" }] },
			{ id: "p2", name: "Fourier Projection", statement: "Coefficients equal the inner product with basis functions.", aliases: [], createdAt: "2026-11-20T10:00:00Z", provenance: [{ chatId: "chat_1", messageId: "m1" }] },
		];
		const chains: GraphChain[] = [
			{ id: "arg_1", premises: ["p1"], conclusion: "p2", createdAt: "2026-11-20T10:00:00Z", provenance: [{ chatId: "chat_1", messageId: "m1" }] },
		];
		const chapter = compileSessionToTextbookMarkdown(chat, { nodes, chains });
		assert.equal(chapter.filename, "fourier-transform-foundations.md");
		assert.equal(chapter.propositionCount, 2);
		assert.equal(chapter.chainCount, 1);
		assert.match(chapter.markdown, /title: "Fourier Transform Foundations"/);
		assert.match(chapter.markdown, /\[\[Sinusoid Orthogonality\]\]/);
		assert.match(chapter.markdown, /Sinusoid Orthogonality ⇒ Fourier Projection/);
	});

	it("buildAnswer preserves confidenceTouched for honest calibration filtering", () => {
		const qd: QuestionData = {
			id: "q1",
			kind: "quiz",
			question: "2+2?",
			mode: "single-select",
			options: [{ label: "4", value: "4" }, { label: "5", value: "5" }],
			correctIndices: [1],
			createdAt: "2026-11-20T10:00:00Z",
		};
		const untouched = buildAnswer(qd, { values: ["4"], confidence: 50, confidenceTouched: false });
		assert.equal(untouched.confidence, 50);
		assert.equal(untouched.confidenceTouched, false);
		const touched = buildAnswer(qd, { values: ["4"], confidence: 90, confidenceTouched: true });
		assert.equal(touched.confidenceTouched, true);
	});

	it("stripMarkdownForSpeech cleans code blocks, math delimiters, and links", () => {
		const spoken = stripMarkdownForSpeech("## Title\nSee [Euler](https://example.com) for $e^{i\\pi}+1=0$ and ```js\nfoo()\n```");
		assert.ok(spoken.includes("Title"));
		assert.ok(spoken.includes("Euler"));
		assert.ok(!spoken.includes("https://"));
		assert.ok(!spoken.includes("```"));
	});
});
