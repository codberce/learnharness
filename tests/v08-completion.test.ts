import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createRequire } from "node:module";
import { listSourceSegments } from "../src/agent/prompt-segments.ts";
import { composeInstructions } from "../src/agent/teacher-agent.ts";
import {
	createPropositionCandidateSearch,
	cosineSimilarity,
	semanticVector,
} from "../src/core/proposition-candidates.ts";
import {
	formatRetrievalWarmupPrompt,
	selectRetrievalWarmupCandidates,
	type EpistemicSnapshot,
	type GraphNode,
} from "../src/core/index.ts";
import {
	JS_SANDBOX_PROGRAM,
	runSandboxedJsSync,
	verifyModelSolutionSync,
} from "../plugins/coding-questions/src/runner.ts";
import { activate as activateDrawingPad } from "../plugins/drawing-pad/src/backend.ts";

const require = createRequire(import.meta.url);
const fcScheduler = require("../plugins/flashcards/src/scheduler.cjs");
const fcOptimizer = require("../plugins/flashcards/src/optimizer.cjs");

function mkNode(id: string, name: string, statement: string): GraphNode {
	return {
		id,
		name,
		statement,
		aliases: [],
		status: "understood",
		firstSeen: "2026-01-01T00:00:00Z",
		lastSeen: "2026-01-01T00:00:00Z",
		provenance: [],
	} as unknown as GraphNode;
}

describe("v0.8 completion suite", () => {
	it("places system-prompt.md and shared/* first so Prober and Teacher share an immutable cached prefix", () => {
		const proberSegs = listSourceSegments("prober").map((s) => s.path);
		const teacherSegs = listSourceSegments("teacher").map((s) => s.path);
		assert.equal(proberSegs[0], "system-prompt.md");
		assert.equal(teacherSegs[0], "system-prompt.md");

		const sharedCount = proberSegs.filter((p) => p.startsWith("shared/")).length;
		assert.ok(sharedCount >= 3, "expected multiple shared fragments");
		assert.deepEqual(
			proberSegs.slice(0, 1 + sharedCount),
			teacherSegs.slice(0, 1 + sharedCount),
		);

		const proberPrompt = composeInstructions("prober");
		const teacherPrompt = composeInstructions("teacher");
		let sharedLen = 0;
		const limit = Math.min(proberPrompt.length, teacherPrompt.length);
		while (sharedLen < limit && proberPrompt[sharedLen] === teacherPrompt[sharedLen]) sharedLen++;
		assert.ok(sharedLen > 4000, `expected substantial byte-identical prefix (>4000 chars), got ${sharedLen}`);
	});

	it("selects decaying and fragile retrieval warmup candidates and formats a concise warmup block", () => {
		const nodes: GraphNode[] = [
			mkNode("n1", "Eigenvalue equation", "Av = lambda v"),
			mkNode("n2", "Characteristic polynomial", "det(A - lambda I) = 0"),
			mkNode("n3", "Unrelated topic", "HTTP status codes"),
		];
		const epistemic = {
			computedAt: new Date().toISOString(),
			nodes: {
				n1: {
					nodeId: "n1",
					status: "decaying",
					retrievability: 0.42,
					calibrationGap: 0.3,
					practicePasses: 1,
					practiceFails: 1,
					isLeech: false,
					downstreamCount: 3,
					blastRadius: 3,
				},
				n2: {
					nodeId: "n2",
					status: "fragile",
					retrievability: 0.75,
					calibrationGap: 0.5,
					practicePasses: 0,
					practiceFails: 2,
					isLeech: false,
					downstreamCount: 1,
					blastRadius: 1,
				},
				n3: {
					nodeId: "n3",
					status: "solid",
					retrievability: 0.98,
					calibrationGap: 0,
					practicePasses: 5,
					practiceFails: 0,
					isLeech: false,
					downstreamCount: 0,
					blastRadius: 0,
				},
			},
			summary: {
				total: 3,
				solid: 1,
				decaying: 1,
				fragile: 1,
				misconceived: 0,
				unknown: 0,
				leeches: 0,
				averageRetrievability: 0.71,
			},
		} as unknown as EpistemicSnapshot;

		const candidates = selectRetrievalWarmupCandidates("eigenvalue characteristic", epistemic, nodes, 3);
		assert.equal(candidates.length, 2);
		assert.ok(candidates.some((c) => c.nodeId === "n1"));
		assert.ok(candidates.some((c) => c.nodeId === "n2"));
		const prompt = formatRetrievalWarmupPrompt(candidates);
		assert.ok(prompt, "expected warmup prompt string");
		assert.match(prompt, /Related Prior Propositions/i);
		assert.match(prompt, /Eigenvalue equation/);
		assert.match(prompt, /42%/);
	});

	it("hybrid lexical + semantic vector RRF dedup finds conceptual paraphrases and supports custom embeddings", () => {
		const v1 = semanticVector("rate of change instantaneous slope tangent");
		const v2 = semanticVector("derivative differentiation gradient");
		const v3 = semanticVector("tcp handshake packet routing");
		assert.ok(cosineSimilarity(v1, v2) > cosineSimilarity(v1, v3), "semantically related math concepts should be closer");

		const nodes: GraphNode[] = [
			mkNode("p_deriv", "Derivative definition", "The instantaneous rate of change of a function equals the slope of its tangent line."),
			mkNode("p_http", "HTTP idempotency", "GET and PUT requests produce the same server state when repeated."),
		];
		const search = createPropositionCandidateSearch(nodes);
		const hits = search({ id: "q1", name: "Differentiation", statement: "gradient calculus derivative", aliases: [] });
		assert.ok(hits.some((h) => h.node.id === "p_deriv"), "semantic vector search should match derivative via concept cluster");

		const custom = createPropositionCandidateSearch(nodes, {
			embed: (text: string) => (text.includes("alpha") || text.includes("HTTP") ? [1, 0] : [0, 1]),
		});
		const customHits = custom({ id: "q2", name: "alpha", statement: "alpha", aliases: [] });
		assert.equal(customHits[0]?.node.id, "p_http");
	});

	it("optimizes FSRS-6 parameters on review history and honors custom weights in scheduler.rate", () => {
		const now = Date.UTC(2026, 6, 1, 12, 0, 0);
		const DAY = 86400000;
		const reviews: Array<{ propositionId: string; rating: number; at: number }> = [];
		for (let i = 0; i < 30; i++) {
			const pid = `card-${i}`;
			reviews.push({ propositionId: pid, rating: 3, at: now - 20 * DAY });
			reviews.push({ propositionId: pid, rating: 1, at: now - 18 * DAY });
			reviews.push({ propositionId: pid, rating: 3, at: now - 17 * DAY });
			reviews.push({ propositionId: pid, rating: 1, at: now - 15 * DAY });
		}
		const res = fcOptimizer.optimizeParameters(reviews, { minReviews: 20 });
		assert.equal(res.ok, true);
		assert.equal(res.sampleCount, 90);
		assert.equal(res.weights.length, 21);
		assert.equal(res.improved, true);
		assert.ok(res.optimizedLogLoss < res.baselineLogLoss, `expected ${res.optimizedLogLoss} < ${res.baselineLogLoss}`);

		const sched = fcScheduler.createSchedule(now);
		const defaultNext = fcScheduler.rate(sched, 3, now, {});
		const customNext = fcScheduler.rate(sched, 3, now, { weights: res.weights });
		assert.notEqual(defaultNext.stability, customNext.stability);
	});

	it("runs JS coding tests inside an isolated node:vm sandbox with pose-time modelSolution verification", () => {
		const tests = {
			program: JS_SANDBOX_PROGRAM,
			args: [],
			code: `
				eval(ANSWER_TEXT);
				assert.strictEqual(doubleVal(21), 42);
				assert.strictEqual(typeof process, "undefined");
				assert.strictEqual(typeof require, "undefined");
				console.log("sandbox ok");
			`,
		};
		const pass = runSandboxedJsSync({ answer: "function doubleVal(n) { return n * 2; }", tests });
		assert.equal(pass.status, "passed");
		assert.equal(pass.exitCode, 0);
		assert.match(pass.stdout, /sandbox ok/);

		const timeout = runSandboxedJsSync({
			answer: "",
			tests: { program: JS_SANDBOX_PROGRAM, args: [], code: "while (true) {}" },
			timeoutMs: 80,
		});
		assert.equal(timeout.status, "error");
		assert.match(timeout.message ?? "", /timeout/i);

		assert.equal(verifyModelSolutionSync("```js\nfunction doubleVal(n) { return n * 2; }\n```", tests), undefined);
		const broken = verifyModelSolutionSync("```js\nfunction doubleVal(n) { return n + 1; }\n```", tests);
		assert.ok(Array.isArray(broken) && broken.length === 1);
		assert.match(broken[0]!, /Model solution failed pose-time sandbox verification/);
	});

	it("registers drawing-pad sketch_question, sketch_probe, sketch_problem, and ocr-latex RPC", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-draw-v08-"));
		const controller = new AbortController();
		const handlers = new Map<string, (input: unknown) => unknown>();
		const questions: unknown[] = [];
		const problems: unknown[] = [];
		const instrs: unknown[] = [];
		const cleanup = activateDrawingPad({
			dataDirectory: dir,
			signal: controller.signal,
			handle(name: string, fn: (input: unknown) => unknown) {
				handlers.set(name, fn);
				return () => { handlers.delete(name); };
			},
			events: { emit() {} },
			learning: { getSession: () => null },
			registerQuestionType(def: unknown) { questions.push(def); return () => {}; },
			registerProblemType(def: unknown) { problems.push(def); return () => {}; },
			registerInstructions(def: unknown) { instrs.push(def); return () => {}; },
			inference: {
				catalog: async () => ({ slots: { cheap: { model: { provider: "mock", id: "vision" } } }, models: [] }),
				complete: async () => ({ content: [{ type: "text", text: '{"latex":"\\\\int_0^1 x^2\\\\,dx = \\\\frac{1}{3}","plainText":"integral from 0 to 1 of x^2 dx = 1/3"}' }] }),
			},
		} as never);
		try {
			assert.equal(questions.length, 1);
			assert.equal(problems.length, 1);
			assert.equal(instrs.length, 2);
			assert.equal((questions[0] as { teach: { toolName: string }; probe: { toolName: string } }).teach.toolName, "sketch_question");
			assert.equal((questions[0] as { probe: { toolName: string } }).probe.toolName, "sketch_probe");
			assert.equal((problems[0] as { tool: { toolName: string } }).tool.toolName, "sketch_problem");
			const ocr = (await handlers.get("ocr-latex")!({ imageBase64: "iVBORw0KGgo=", mimeType: "image/png" })) as {
				ok: boolean;
				latex: string;
				plainText: string;
			};
			assert.equal(ocr.ok, true);
			assert.match(ocr.latex, /\\int_0\^1/);
		} finally {
			cleanup();
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});
