import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { gradeDerivationOrder, shuffleDerivationSteps, type DerivationExercise } from "../src/core/derivation.ts";
import { createDemoBuilderTools } from "../src/agent/subagents/demo-builder.ts";
import { createTeachBackAgent, createTeachBackTools, TEACHBACK_SYSTEM_PROMPT } from "../src/agent/teachback-agent.ts";
import { createTeacherAgent } from "../src/agent/teacher-agent.ts";
import { DEMO_BRIDGE_SCRIPT } from "../components/artifacts/demo-card.tsx";
import { sanitizedRunnerEnv } from "../plugins/coding-questions/src/runner.ts";
import {
	createFauxCore,
	fauxAssistantMessage,
	fauxToolCall,
	type FauxResponseStep,
} from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";

function fauxEngine(steps: FauxResponseStep[]): PiEngine {
	const faux = createFauxCore({});
	faux.setResponses(steps);
	return { model: faux.getModel(), streamFn: faux.streamSimple };
}

describe("v0.8 Milestone 6 Subagents, Core Plugins & New Pedagogy Modes", () => {
	it("demo-builder edit_demo performs surgical edits without rewriting full HTML", async () => {
		const state = { html: "<!doctype html><body><h1 id='t'>Old</h1></body>", testedHtml: null, lastResult: null };
		const headless = {
			available: () => true,
			unavailableReason: () => null,
			runDemo: async () => ({ consoleErrors: [], pageErrors: [], failedRequests: [], ok: true }),
			renderSvg: async () => Buffer.alloc(0),
			renderPdfPages: async () => [],
		};
		const tools = createDemoBuilderTools(state, headless);
		assert.ok(tools.edit_demo, "edit_demo tool is registered");
		const res = await tools.edit_demo!.execute("tc1", { find: ">Old<", replace: ">New<" });
		const text = res.content.map((p) => (p.type === "text" ? p.text : "")).join("");
		assert.match(text, /Updated/);
		assert.equal(state.html, "<!doctype html><body><h1 id='t'>New</h1></body>");
	});

	it("DEMO_BRIDGE_SCRIPT captures unhandledrejection events", () => {
		assert.match(DEMO_BRIDGE_SCRIPT, /unhandledrejection/);
	});

	it("coding-questions sanitizedRunnerEnv strips API keys, tokens, and secrets", () => {
		const clean = sanitizedRunnerEnv({
			PATH: "/usr/bin",
			HOME: "/tmp",
			ANTHROPIC_API_KEY: "sk-ant-secret",
			OPENAI_API_KEY: "sk-openai-secret",
			LH_DESKTOP_API_SECRET: "desktop-secret",
			LH_ACCESS_TOKEN: "token-123",
			AWS_SECRET_ACCESS_KEY: "aws-secret",
		});
		assert.equal(clean.PATH, "/usr/bin");
		assert.equal(clean.HOME, "/tmp");
		assert.equal(clean.ANTHROPIC_API_KEY, undefined);
		assert.equal(clean.OPENAI_API_KEY, undefined);
		assert.equal(clean.LH_DESKTOP_API_SECRET, undefined);
		assert.equal(clean.LH_ACCESS_TOKEN, undefined);
		assert.equal(clean.AWS_SECRET_ACCESS_KEY, undefined);
	});

	it("Teacher cadence='flow' injects Flow Mode guidance into system prompt", () => {
		const engine = fauxEngine([]);
		const rigorous = createTeacherAgent(undefined, { engine, cadence: "rigorous" });
		const flow = createTeacherAgent(undefined, { engine, cadence: "flow" });
		assert.doesNotMatch(rigorous.state.systemPrompt, /Adaptive Cadence: Flow Mode/);
		assert.match(flow.state.systemPrompt, /Adaptive Cadence: Flow Mode/);
	});

	it("Feynman Teach-Back agent runs with Confused Peer prompt and teachback_assess tool", async () => {
		const engine = fauxEngine([
			() => fauxAssistantMessage([
				fauxToolCall("teachback_assess", {
					topic: "Bayes Theorem",
					clarityScore: 88,
					explainedPremises: ["Joint probability symmetry P(A,B) = P(B,A)"],
					handwavedGaps: ["Normalization constant P(B) when partitioning hypotheses"],
					nextChallenge: "Apply Bayes rule to a low base-rate medical test.",
				}, { id: "tb1" }),
			], { stopReason: "toolUse" }),
			() => fauxAssistantMessage("Great explanation! Let's tighten up how you compute the normalizing constant."),
		]);
		const agent = createTeachBackAgent({}, { engine });
		assert.equal(agent.state.systemPrompt, TEACHBACK_SYSTEM_PROMPT);
		assert.ok(createTeachBackTools().teachback_assess);
		await agent.prompt("Here is how Bayes theorem works...");
		const toolResult = agent.state.messages.find((m) => m.role === "toolResult");
		assert.ok(toolResult, "teachback_assess executed");
	});

	it("Derivation Builder shuffles deterministically and grades exact, out-of-order, and distractor submissions", () => {
		const exercise: DerivationExercise = {
			title: "Quadratic formula derivation",
			goal: "Complete the square to isolate x",
			steps: [
				{ id: "s1", text: "Divide by a: x^2 + (b/a)x + c/a = 0" },
				{ id: "s2", text: "Move constant: x^2 + (b/a)x = -c/a" },
				{ id: "s3", text: "Add (b/2a)^2 to both sides" },
				{ id: "d1", text: "Take square root of each term individually", distractor: true },
			],
			correctOrder: ["s1", "s2", "s3"],
		};
		const shufA = shuffleDerivationSteps(exercise.steps, "seed-1");
		const shufB = shuffleDerivationSteps(exercise.steps, "seed-1");
		assert.deepEqual(shufA.map((s) => s.id), shufB.map((s) => s.id));

		const exact = gradeDerivationOrder(["s1", "s2", "s3"], exercise);
		assert.equal(exact.exact, true);
		assert.equal(exact.score, 1);

		const swapped = gradeDerivationOrder(["s2", "s1", "s3"], exercise);
		assert.equal(swapped.exact, false);
		assert.equal(swapped.firstWrongIndex, 0);

		const withDistractor = gradeDerivationOrder(["s1", "d1", "s2", "s3"], exercise);
		assert.equal(withDistractor.exact, false);
		assert.deepEqual(withDistractor.distractorIds, ["d1"]);
	});
});
