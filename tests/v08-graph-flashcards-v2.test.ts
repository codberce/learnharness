import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRequire } from "node:module";
import { computeLineage, nodesInRect } from "../components/graph-canvas.ts";
import { computeLensNodeStyle } from "../components/graph-command-drawer.tsx";
import { isNodeVisible } from "../components/graph-view.tsx";
import type { NodeEpistemicState, GraphNode } from "../src/core/index.ts";

const require = createRequire(import.meta.url);
const scheduler = require("../plugins/flashcards/src/scheduler.cjs");
const { statisticsSummary } = require("../plugins/flashcards/src/statistics.cjs");

describe("v0.8 Milestone 5 Graph Command Center & Flashcards v2", () => {
	it("computeLineage traces upstream ancestors and downstream descendants cleanly", () => {
		const edges = [
			{ from: "a", to: "b" },
			{ from: "b", to: "c" },
			{ from: "c", to: "d" },
			{ from: "x", to: "c" },
		];
		const lineage = computeLineage("c", edges);
		assert.deepEqual([...lineage.ancestors].sort(), ["a", "b", "x"]);
		assert.deepEqual([...lineage.descendants].sort(), ["d"]);
	});

	it("nodesInRect selects non-imp nodes inside screen lasso bounds", () => {
		const nodes = [
			{ id: "n1", x: 10, y: 10, label: "N1" },
			{ id: "n2", x: 50, y: 50, label: "N2" },
			{ id: "arg_1", x: 50, y: 50, label: "" },
			{ id: "n3", x: 200, y: 200, label: "N3" },
		];
		const hits = nodesInRect(nodes, { x: 0, y: 0, k: 1 }, { x1: 0, y1: 0, x2: 100, y2: 100 });
		assert.deepEqual(hits, ["n1", "n2"]);
	});

	it("isNodeVisible matches proposition aliases in addition to name and statement", () => {
		assert.equal(
			isNodeVisible({ name: "Gauss's law", statement: "Flux equals enclosed charge", aliases: ["Divergence theorem in electrostatics"] }, "divergence"),
			true,
		);
		assert.equal(
			isNodeVisible({ name: "Gauss's law", statement: "Flux equals enclosed charge", aliases: [] }, "divergence"),
			false,
		);
	});

	it("computeLensNodeStyle distinguishes retrievability and blast radius visually", () => {
		const node: GraphNode = {
			id: "n1",
			name: "Core axiom",
			statement: "Fundamental statement",
			aliases: [],
			createdAt: "2026-10-01T00:00:00Z",
			provenance: [],
		};
		const fragile: NodeEpistemicState = {
			nodeId: "n1",
			name: "Core axiom",
			status: "fragile",
			retrievability: 0.4,
			downstreamCount: 6,
			sandFoundations: [],
			blastRadius: 6,
			premiseLoad: 3,
			lastSeenAt: null,
			practiceStats: { attempts: 2, cleanSolves: 0, hintedSolves: 0, misses: 2, lastMissClass: "structural", lastRung: "R2" },
			flashcardStats: { hasCards: true, cueCount: 1, stability: 2, lapses: 5, due: true, leech: true },
			teachingStats: { sessionCount: 1, checkPasses: 0, checkMisses: 1 },
		};
		const retVisual = computeLensNodeStyle("retrievability", node, fragile, { maxDegree: 4, minCreated: 0, maxCreated: 1 });
		assert.equal(retVisual.color, "#ef4444");
		const blastVisual = computeLensNodeStyle("blast", node, fragile, { maxDegree: 4, minCreated: 0, maxCreated: 1 });
		assert.ok((blastVisual.radiusScale ?? 1) > 1.5);
		assert.equal(blastVisual.ringColor, "#f59e0b");
	});

	it("FSRS fuzzing spreads long intervals when enabled and chooseCue penalizes most recently reviewed cue", () => {
		const now = +new Date(2026, 0, 1, 12, 0);
		const initial = scheduler.createSchedule(now);
		const review = scheduler.rate(initial, 4, now, {}); // 8d exact
		assert.equal(review.scheduled_days, 8);
		const fuzzedLow = scheduler.rate(initial, 4, now, { fuzz: true }, () => 0);
		const fuzzedHigh = scheduler.rate(initial, 4, now, { fuzz: true }, () => 0.999);
		assert.ok(fuzzedLow.scheduled_days < fuzzedHigh.scheduled_days, "fuzzing widens interval range");

		const cues = [
			{ id: "c1", latestRating: 3, lastReviewedAt: now },
			{ id: "c2", latestRating: 3, lastReviewedAt: now - 10_000 },
		];
		// c1 gets 2 * 0.25 = 0.5 weight, c2 gets 2.0 weight -> total 2.5 -> 0.5/2.5 = 0.2 cutoff
		assert.equal(scheduler.chooseCue(cues, () => 0.25).id, "c2");
		assert.equal(scheduler.chooseCue(cues, () => 0.05).id, "c1");
	});

	it("flashcards statistics computes 30d trueRetention, averageStability, leeches, and suspended count", () => {
		const now = +new Date(2026, 0, 20, 12, 0);
		const state = {
			settings: { dayStart: 4, leechThreshold: 3 },
			propositions: {
				p1: { id: "p1", origin: "manual", cues: [{ id: "c1" }], schedule: { state: 2, stability: 12, lapses: 4, due: now, dueDay: "2026-01-20" } },
				p2: { id: "p2", origin: "manual", suspended: true, cues: [{ id: "c2" }], schedule: { state: 2, stability: 20, lapses: 0, due: now, dueDay: "2026-01-20" } },
			},
			reviews: [
				{ at: now - 86400000, rating: 3, before: { state: 2 } },
				{ at: now - 86400000, rating: 3, before: { state: 2 } },
				{ at: now - 86400000, rating: 1, before: { state: 2 } },
			],
		};
		const summary = statisticsSummary(state, new Set(["p1", "p2"]), now);
		assert.equal(summary.leechCount, 1);
		assert.equal(summary.suspendedCount, 1);
		assert.equal(summary.averageStability, 12);
		assert.ok(Math.abs(summary.trueRetention - 2 / 3) < 0.01);
	});
});
