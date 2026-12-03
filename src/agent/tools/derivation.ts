import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import type { DerivationExercise } from "../../core/derivation.ts";

const derivationStepSchema = Type.Object({
	id: Type.String({ minLength: 1, description: "Short unique step identifier, e.g. 's1', 's2'." }),
	text: Type.String({ minLength: 1, description: "The mathematical or logical step statement." }),
	justification: Type.Optional(Type.String({ description: "Optional premise or rule justifying this step." })),
	distractor: Type.Optional(Type.Boolean({ description: "If true, this is a plausible but invalid step the learner must exclude." })),
});

const derivationExerciseInput = Type.Object({
	title: Type.String({ minLength: 1, description: "Short title of the proof or derivation." }),
	goal: Type.String({ minLength: 1, description: "What is being derived or proved." }),
	steps: Type.Array(derivationStepSchema, { minItems: 2, description: "All steps including optional distractors." }),
	correctOrder: Type.Array(Type.String({ minLength: 1 }), { minItems: 2, description: "Canonical ordered list of valid step IDs." }),
});

/** Interactive Sequence / Derivation Builder tool: renders an interactive
 *  step-ordering card for math proofs, essay blueprints, historical causality
 *  chains, or biological/algorithmic processes. */
export const derivationExerciseTool: AgentTool<typeof derivationExerciseInput> = {
	name: "derivation_exercise",
	label: "derivation_exercise",
	description:
		"Present an interactive Sequence / Derivation Builder card. Provide shuffled logical steps " +
		"(plus optional distractors) and their canonical correctOrder so the learner assembles and verifies " +
		"a proof, essay architecture, historical causal chain, or biological/algorithmic process.",
	parameters: derivationExerciseInput,
	execute: serverExecute("derivation_exercise", derivationExerciseInput, async (input): Promise<DerivationExercise> => {
		const validIds = new Set(input.steps.filter((s) => !s.distractor).map((s) => s.id));
		const filteredOrder = input.correctOrder.filter((id) => validIds.has(id));
		return {
			title: input.title,
			goal: input.goal,
			steps: input.steps,
			correctOrder: filteredOrder.length >= 2 ? filteredOrder : [...validIds],
		};
	}),
};
