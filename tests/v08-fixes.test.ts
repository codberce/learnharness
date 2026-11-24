import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { serializeForSummary } from "../src/core/compaction.ts";
import { simplifyChains } from "../src/core/graph.ts";
import { specNumbers } from "../src/agent/subagents/pdf-reader.ts";
import { isIsolatedPageRequestAllowed } from "../src/agent/subagents/headless.ts";
import { standaloneSvgProblem } from "../src/agent/subagents/visual-maker.ts";
import { admitPracticeProblem, concludeTool, type PracticeGate } from "../src/agent/tools/practice.ts";
import type { GraphChain, LhMessage } from "../src/core/index.ts";

describe("v0.8 Milestone 1 critical bug & security fixes", () => {
	it("serializeForSummary handles multimodal user messages and toolResult images without crashing", () => {
		const messages = [
			{
				id: "m1",
				role: "user",
				content: [
					{ type: "text", text: "Here is my handwritten derivation:" },
					{ type: "image", data: "iVBORw0KGgoAAAANSUhEUg==", mimeType: "image/png" },
				],
				timestamp: 1,
			},
			{
				id: "m2",
				role: "toolResult",
				toolCallId: "tc1",
				toolName: "read",
				content: [
					{ type: "text", text: "Loaded image" },
					{ type: "image", data: "AAAA".repeat(1000), mimeType: "image/jpeg" },
				],
				isError: false,
				timestamp: 2,
			},
		] as unknown as LhMessage[];
		const out = serializeForSummary(messages);
		assert.match(out, /\[LEARNER\] Here is my handwritten derivation:/);
		assert.match(out, /\[Image attached \(image\/png\)\]/);
		assert.match(out, /\[Image \(image\/jpeg\)\]/);
		assert.ok(!out.includes("AAAAAAAA"), "raw base64 should never leak into compaction summary");
	});

	it("specNumbers('all') expands 1..totalPages capped properly for extract and render", () => {
		assert.deepEqual(specNumbers("all", Infinity, 5), [1, 2, 3, 4, 5]);
		assert.deepEqual(specNumbers("all", 6, 12), [1, 2, 3, 4, 5, 6]);
		assert.deepEqual(specNumbers("all", 6, 3), [1, 2, 3]);
		assert.deepEqual(specNumbers("all", 6), [1, 2, 3, 4, 5, 6]);
		assert.deepEqual(specNumbers("1-3,5", 6), [1, 2, 3, 5]);
	});

	it("simplifyChains preserves stronger direct proofs while still dropping true conjunctive redundancies", () => {
		const chain = (id: string, premises: string[], conclusion: string, createdAt: string): GraphChain => ({
			id,
			premises,
			conclusion,
			createdAt,
			provenance: [{ chatId: "src_1", messageId: "" }],
		});
		// Counterexample: [A,B]=>X and [X]=>Y do NOT subsume [A]=>Y (B is missing!).
		const preserved = simplifyChains([
			chain("arg_1", ["n_a", "n_b"], "n_x", "2026-09-30T01:00:00.000Z"),
			chain("arg_2", ["n_x"], "n_y", "2026-09-30T02:00:00.000Z"),
			chain("arg_3", ["n_a"], "n_y", "2026-09-30T03:00:00.000Z"),
		]);
		assert.deepEqual(preserved.map((c) => c.id).sort(), ["arg_1", "arg_2", "arg_3"]);

		// True conjunctive redundancy: [A,B]=>X and [X,C]=>Y DO subsume [A,B,C]=>Y.
		const simplified = simplifyChains([
			chain("arg_1", ["n_a", "n_b"], "n_x", "2026-09-30T01:00:00.000Z"),
			chain("arg_2", ["n_x", "n_c"], "n_y", "2026-09-30T02:00:00.000Z"),
			chain("arg_3", ["n_a", "n_b", "n_c"], "n_y", "2026-09-30T03:00:00.000Z"),
		]);
		assert.deepEqual(simplified.map((c) => c.id).sort(), ["arg_1", "arg_2"]);
	});

	it("isIsolatedPageRequestAllowed blocks loopback, private IPs, metadata endpoints, and obfuscated IPs", () => {
		for (const blocked of [
			"http://127.0.0.1:3000/api/chats",
			"http://localhost:3000/api/settings",
			"http://sub.localhost/foo",
			"http://[::1]:8080/",
			"http://169.254.169.254/latest/meta-data/",
			"http://metadata.google.internal/computeMetadata/v1/",
			"http://10.0.0.1/admin",
			"http://192.168.1.5/",
			"http://172.16.0.1/",
			"http://0.0.0.0/",
			"http://2130706433/",
			"http://0x7f000001/",
			"http://mybox.local/",
		]) {
			assert.equal(isIsolatedPageRequestAllowed(blocked), false, `expected blocked: ${blocked}`);
		}
		assert.equal(isIsolatedPageRequestAllowed("https://cdn.jsdelivr.net/npm/d3@7/dist/d3.min.js"), true);
	});

	it("PracticeGate blocks posing a new problem in the same turn after conclude when pauseAfterConclude is enabled", async () => {
		const gate: PracticeGate = { problemActive: true, concludedThisTurn: false, pauseAfterConclude: true };
		const tool = concludeTool(gate);
		await tool.execute("tc_1", {
			outcome: "solved",
			verdict: "Clean solution.",
			rung: null,
			missClass: null,
			retest: false,
		});
		assert.equal(gate.problemActive, false);
		assert.equal(gate.concludedThisTurn, true);
		const denied = admitPracticeProblem(gate, {});
		assert.ok(denied, "expected same-turn pose after conclude to be rejected");
		assert.equal((denied.content[0] as { text: string }).text.includes("concluded a problem"), true);
	});

	it("standaloneSvgProblem rejects script tags, foreignObject, and event handlers", () => {
		assert.equal(standaloneSvgProblem(`<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="40"/></svg>`), null);
		assert.ok(standaloneSvgProblem(`<svg><script>alert(1)</script></svg>`));
		assert.ok(standaloneSvgProblem(`<svg onload="alert(1)"><rect width="10" height="10"/></svg>`));
		assert.ok(standaloneSvgProblem(`<svg><foreignObject><div>x</div></foreignObject></svg>`));
	});
});
