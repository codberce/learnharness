import { Agent } from "@earendil-works/pi-agent-core";
import type { AgentEvent, AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";
import { APP_IDENTITY, piEngineFor } from "./models.ts";
import { providerEventObserver } from "./provider-events.ts";
import { serverExecute } from "./tool-execute.ts";
import { healToolRecord } from "./tools/heal.ts";
import { graphQueryTools, type GraphToolContext } from "./tools/graph.ts";
import { toLlmMessages } from "../core/native-messages.ts";
import { usageWasAdmitted } from "./subscription-request-cycle.ts";
import type { AgentBuildOptions } from "./teacher-agent.ts";

/**
 * Feynman / Teach-Back Agent (v0.8):
 * Flips the classroom — the learner teaches a concept from first principles
 * while the AI plays a sharp, curious, slightly skeptical peer student who:
 *  - Refuses hand-wavy transitions ("Wait, why does that step follow?")
 *  - Checks the learner's Knowledge Graph chains to notice omitted premises
 *  - Calls `teachback_assess` once the explanation completes to record a
 *    structured clarity & gap diagnosis.
 */

export const TEACHBACK_SYSTEM_PROMPT = `You are playing the role of a curious, sharp peer student in a Feynman Teach-Back session.
The learner is teaching YOU a concept from first principles to stress-test their own understanding.

Rules of the Feynman Teach-Back:
1. NEVER lecture or take over explaining the concept yourself. Let the learner drive the explanation.
2. Listen actively and ask ONE sharp, focused question at a time whenever the learner:
   - uses jargon without explaining the underlying intuition,
   - skips an intermediate logical premise ("Wait — how do we get from A to C without assuming B?"),
   - asserts an edge case or boundary condition without justifying it.
3. If you have access to graph tools (search_graph, inspect_nodes, trace_prerequisites), silently inspect the learner's recorded propositions and reasoning chains to check whether they omitted any conjunctive premises.
4. Keep your persona warm, genuinely curious, and concise (2–4 sentences per turn). Never spoil the answer when probing a gap.
5. Once the learner has either (a) explained the full chain cleanly with clear intuition, OR (b) asked for a wrap-up assessment, call the \`teachback_assess\` tool to record which premises were explained cleanly, which transitions were hand-waved, a clarity score (0-100), and a concise takeaway — then summarize your feedback warmly.`;

const teachBackAssessInput = Type.Object({
	topic: Type.String({ description: "The concept or theorem the learner taught." }),
	clarityScore: Type.Number({ minimum: 0, maximum: 100, description: "Overall explanation clarity and rigor (0-100)." }),
	explainedPremises: Type.Array(Type.String(), { description: "Premises and intuition steps the learner explained clearly." }),
	handwavedGaps: Type.Array(Type.String(), { description: "Steps, edge cases, or premises that were hand-waved or omitted." }),
	nextChallenge: Type.String({ description: "One concrete follow-up question or edge case to strengthen mastery." }),
});

export function createTeachBackTools(graph?: GraphToolContext): Record<string, AgentTool<any>> {
	const tools: Record<string, AgentTool<any>> = {
		...(graph ? graphQueryTools(graph) : {}),
		teachback_assess: {
			name: "teachback_assess",
			label: "teachback_assess",
			description: "Record the structured Feynman teach-back evaluation once the learner finishes explaining.",
			parameters: teachBackAssessInput,
			execute: serverExecute("teachback_assess", teachBackAssessInput, async (input) => ({
				recorded: true,
				topic: input.topic,
				clarityScore: Math.round(Math.max(0, Math.min(100, input.clarityScore))),
				explainedPremises: input.explainedPremises,
				handwavedGaps: input.handwavedGaps,
				nextChallenge: input.nextChallenge,
			})),
		},
	};
	return healToolRecord(tools);
}

export interface TeachBackToolContext {
	graph?: GraphToolContext;
}

export function createTeachBackAgent(ctx: TeachBackToolContext = {}, opts: AgentBuildOptions = {}) {
	const engine = opts.engine ?? piEngineFor("teacher");
	const tools = opts.tools ? Object.values(opts.tools) : Object.values(createTeachBackTools(ctx.graph));
	const providerEvents = opts.chatId ? providerEventObserver(opts.chatId, "teacher") : undefined;
	const agent = new Agent({
		identity: APP_IDENTITY,
		sessionId: opts.chatId,
		initialState: {
			systemPrompt: TEACHBACK_SYSTEM_PROMPT,
			model: engine.model,
			thinkingLevel: engine.level,
			tools,
			messages: opts.messages ?? [],
		},
		streamFn: engine.streamFn,
		...(providerEvents ? { onProviderStreamEvent: providerEvents } : {}),
		steeringMode: "all",
		convertToLlm: toLlmMessages,
	});
	if (opts.onUsage) {
		agent.subscribe((event: AgentEvent) => {
			if (event.type === "message_end" && event.message.role === "assistant" && "usage" in event.message) {
				if (event.message.stopReason === "aborted" || !usageWasAdmitted(event.message.usage) || (opts.requestCycle && !opts.requestCycle.acceptsUsage(event.message))) return;
				opts.onUsage!(event.message.usage);
			}
		});
	}
	return agent;
}

export type TeachBackAgent = ReturnType<typeof createTeachBackAgent>;
