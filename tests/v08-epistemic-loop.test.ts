import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
	deriveEpistemicSnapshot,
	extractPracticeEvidence,
	fsrsRetrievability,
	selectDailyPracticeQueue,
	type FlashcardScheduleSnapshot,
} from "../src/core/epistemic-state.ts";
import { computeCalibrationProfile, extractCalibrationSamples } from "../src/core/calibration.ts";
import type { GraphChain, GraphNode, LhMessage } from "../src/core/index.ts";

describe("v0.8 Milestone 3 Derived Epistemic State Engine & Calibration", () => {
	it("propagates fragility along conjunctive chains (Epistemic Blast Radius)", () => {
		const now = Date.parse("2026-11-24T12:00:00Z");
		const nodes: GraphNode[] = [
			{ id: "n_a", name: "Linearity", statement: "Operators act linearly on superpositions.", aliases: [], createdAt: "2026-11-01T00:00:00Z", provenance: [{ chatId: "c1", messageId: "m1" }] },
			{ id: "n_b", name: "Hermiticity", statement: "Observables are self-adjoint operators.", aliases: [], createdAt: "2026-11-01T00:00:00Z", provenance: [{ chatId: "c1", messageId: "m2" }] },
			{ id: "n_c", name: "Real Eigenvalues", statement: "Hermitian operators have real eigenvalues.", aliases: [], createdAt: "2026-11-01T00:00:00Z", provenance: [{ chatId: "c1", messageId: "m3" }] },
			{ id: "n_d", name: "Orthogonal Eigenbasis", statement: "Distinct eigenvalues yield orthogonal eigenstates.", aliases: [], createdAt: "2026-11-01T00:00:00Z", provenance: [{ chatId: "c2", messageId: "m4" }] },
		];
		const chains: GraphChain[] = [
			{ id: "arg_1", premises: ["n_a", "n_b"], conclusion: "n_c", createdAt: "2026-11-01T00:00:00Z", provenance: [{ chatId: "c1", messageId: "" }] },
			{ id: "arg_2", premises: ["n_c"], conclusion: "n_d", createdAt: "2026-11-01T00:00:00Z", provenance: [{ chatId: "c2", messageId: "" }] },
		];
		const flashcards = new Map<string, FlashcardScheduleSnapshot>([
			// n_a is a leech (4 lapses, decaying stability) -> high blast radius!
			["n_a", { propositionId: "n_a", stability: 1.2, difficulty: 8, reps: 6, lapses: 4, state: 2, due: now - 86_400_000, lastReview: now - 5 * 86_400_000, cueCount: 2 }],
			// n_b is rock solid (30d stability, reviewed yesterday)
			["n_b", { propositionId: "n_b", stability: 30, difficulty: 3, reps: 8, lapses: 0, state: 2, due: now + 29 * 86_400_000, lastReview: now - 86_400_000, cueCount: 2 }],
		]);

		const snap = deriveEpistemicSnapshot({
			nodes,
			chains,
			practice: [],
			teachingChecksByChat: new Map([["c1", [{ chatId: "c1", correct: true, dontKnow: false, at: now - 86_400_000 }]]]),
			flashcards,
			now,
		});

		assert.equal(snap.nodes.n_a!.status, "fragile");
		assert.equal(snap.nodes.n_a!.downstreamCount, 2, "n_a feeds n_c and transitively n_d");
		assert.equal(snap.nodes.n_b!.status, "solid");
		assert.ok(snap.nodes.n_d!.sandFoundations.includes("n_a"), "n_d stands on fragile foundation n_a");
		assert.equal(snap.topFragile[0]!.nodeId, "n_a", "highest blast-radius fragile premise ranks #1");
		assert.equal(snap.leechCount, 1);
		assert.equal(snap.dueFlashcardsCount, 1);
		assert.ok(fsrsRetrievability(0, 10) === 1);
		assert.ok(fsrsRetrievability(10, 10) < 0.91 && fsrsRetrievability(10, 10) > 0.89);

		// Daily queue interleaves birth sources (c1 and c2)
		const queue = selectDailyPracticeQueue(nodes, snap.nodes, 4);
		assert.equal(queue[0]!.nodeId, "n_a");
		assert.equal(queue[0]!.reason, "blast-radius");
	});

	it("extractPracticeEvidence links problem targets with conclude verdicts", () => {
		const msgs = [
			{
				id: "m1",
				role: "assistant",
				timestamp: 1000,
				content: [{ type: "toolCall", id: "tc1", name: "problem", arguments: { statement: "Solve", modelSolution: "42", target: ["n_a", "n_b"] } }],
			},
			{
				id: "m2",
				role: "assistant",
				timestamp: 2000,
				content: [{ type: "toolCall", id: "tc2", name: "conclude", arguments: { outcome: "solved", verdict: "Clean", rung: "R1", missClass: null, retest: false } }],
			},
		] as unknown as LhMessage[];
		const ev = extractPracticeEvidence("chat_p1", msgs);
		assert.equal(ev.length, 1);
		assert.deepEqual(ev[0]!.targetIds, ["n_a", "n_b"]);
		assert.equal(ev[0]!.outcome, "solved");
		assert.equal(ev[0]!.rung, "R1");
	});

	it("computeCalibrationProfile detects overconfidence and ignores untouched 50% defaults", () => {
		const msgs = [
			// Untouched default -> must be ignored!
			{ id: "r0", role: "toolResult", toolName: "quiz", timestamp: 1, details: { isCorrect: false, confidence: 50, confidenceTouched: false } },
			// 6 overconfident checks (90% stated, only 2/6 = 33% right)
			{ id: "r1", role: "toolResult", toolName: "quiz", timestamp: 2, details: { isCorrect: true, confidence: 90, confidenceTouched: true } },
			{ id: "r2", role: "toolResult", toolName: "quiz", timestamp: 3, details: { isCorrect: true, confidence: 90, confidenceTouched: true } },
			{ id: "r3", role: "toolResult", toolName: "quiz", timestamp: 4, details: { isCorrect: false, confidence: 90, confidenceTouched: true } },
			{ id: "r4", role: "toolResult", toolName: "quiz", timestamp: 5, details: { isCorrect: false, confidence: 90, confidenceTouched: true } },
			{ id: "r5", role: "toolResult", toolName: "quiz", timestamp: 6, details: { isCorrect: false, confidence: 90, confidenceTouched: true } },
			{ id: "r6", role: "toolResult", toolName: "quiz", timestamp: 7, details: { isCorrect: false, confidence: 90, confidenceTouched: true } },
		] as unknown as LhMessage[];
		const samples = extractCalibrationSamples(msgs);
		assert.equal(samples.length, 6, "untouched default 50% excluded");
		const profile = computeCalibrationProfile(samples);
		assert.ok(profile.bias > 0.5, `expected strong overconfidence bias, got ${profile.bias}`);
		assert.ok(profile.brierScore > 0.4);
		assert.match(profile.summary, /Overconfident/);
	});
});
