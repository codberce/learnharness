import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import type { ClozeExercise, CritiqueExercise, MatchExercise } from "../../core/exercises.ts";

// ─── 1. Cloze / Fill-in-the-Blank ───────────────────────────────────────────

const clozeBlankSchema = Type.Object({
	id: Type.String({ minLength: 1, description: "Unique placeholder key used in template as {{id}}, e.g. 'b1'." }),
	answer: Type.String({ minLength: 1, description: "Canonical expected fill-in text." }),
	accepted: Type.Optional(Type.Array(Type.String({ minLength: 1 }), { description: "Optional alternate valid answers." })),
	hint: Type.Optional(Type.String({ description: "Short optional cue if the learner asks for a nudge." })),
});

const clozeExerciseInput = Type.Object({
	title: Type.String({ minLength: 1, description: "Short exercise title." }),
	instruction: Type.Optional(Type.String({ description: "Optional 1-line prompt framing what to fill in." })),
	template: Type.String({ minLength: 1, description: "Passage, quote, formula, or code line with {{id}} blanks." }),
	blanks: Type.Array(clozeBlankSchema, { minItems: 1, maxItems: 10, description: "Metadata and answers for each {{id}} blank." }),
	wordBank: Type.Optional(Type.Array(Type.String({ minLength: 1 }), { description: "Optional pool of clickable words/phrases (can include 1-2 distractors). Omit for pure free-recall typing." })),
});

export const clozeExerciseTool: AgentTool<typeof clozeExerciseInput> = {
	name: "cloze_exercise",
	label: "cloze_exercise",
	description:
		"Present an interactive Fill-in-the-Blank (Cloze) card. Ideal for exact quotes, literary terms, historical dates/treaties, " +
		"definitions, formulas, or syntax lines where active recall of anchor words inside context beats MCQ.",
	parameters: clozeExerciseInput,
	execute: serverExecute("cloze_exercise", clozeExerciseInput, async (input): Promise<ClozeExercise> => ({
		title: input.title,
		...(input.instruction ? { instruction: input.instruction } : {}),
		template: input.template,
		blanks: input.blanks,
		...(input.wordBank?.length ? { wordBank: input.wordBank } : {}),
	})),
};

// ─── 2. Match & Categorize Pairs ────────────────────────────────────────────

const matchPairSchema = Type.Object({
	id: Type.String({ minLength: 1, description: "Short unique pair id, e.g. 'p1'." }),
	left: Type.String({ minLength: 1, description: "Prompt / concept / quote / item on the left." }),
	right: Type.String({ minLength: 1, description: "Matching category / figure of speech / date / definition on the right." }),
	explanation: Type.Optional(Type.String({ description: "Brief explanation revealed on check." })),
});

const matchExerciseInput = Type.Object({
	title: Type.String({ minLength: 1, description: "Short exercise title." }),
	instruction: Type.Optional(Type.String({ description: "Optional 1-line pairing instruction." })),
	pairs: Type.Array(matchPairSchema, { minItems: 2, maxItems: 8, description: "True pairs to match (right side is auto-shuffled)." }),
	distractorRights: Type.Optional(Type.Array(Type.String({ minLength: 1 }), { maxItems: 3, description: "Optional 1-2 plausible unmatched decoy right items." })),
});

export const matchExerciseTool: AgentTool<typeof matchExerciseInput> = {
	name: "match_exercise",
	label: "match_exercise",
	description:
		"Present an interactive Match & Categorize Pairs card. Ideal when testing discrimination across 3-6 related items at once " +
		"(quotes ↔ figures of speech, years ↔ events, organelles ↔ functions, theorems ↔ hypotheses, algorithms ↔ complexities).",
	parameters: matchExerciseInput,
	execute: serverExecute("match_exercise", matchExerciseInput, async (input): Promise<MatchExercise> => ({
		title: input.title,
		...(input.instruction ? { instruction: input.instruction } : {}),
		pairs: input.pairs,
		...(input.distractorRights?.length ? { distractorRights: input.distractorRights } : {}),
	})),
};

// ─── 3. Spot-the-Error / Diagnostic Critique ────────────────────────────────

const critiqueSegmentSchema = Type.Object({
	id: Type.String({ minLength: 1, description: "Unique segment id, e.g. 'l1'." }),
	label: Type.Optional(Type.String({ description: "Optional short line/step badge, e.g. 'Step 2' or 'Line 4'." })),
	text: Type.String({ minLength: 1, description: "The statement, proof step, code line, or essay sentence." }),
	isFlawed: Type.Boolean({ description: "True if this segment contains a real logical, factual, or code error." }),
	explanation: Type.String({ minLength: 1, description: "Why this segment is flawed (or why it is actually sound), shown after check." }),
});

const critiqueExerciseInput = Type.Object({
	title: Type.String({ minLength: 1, description: "Short exercise title." }),
	instruction: Type.Optional(Type.String({ description: "What kind of flaw to hunt for (e.g. 'Tap the step where the proof breaks')." })),
	kind: Type.Optional(Type.Union([Type.Literal("proof"), Type.Literal("code"), Type.Literal("essay"), Type.Literal("argument")])),
	segments: Type.Array(critiqueSegmentSchema, { minItems: 2, maxItems: 10, description: "Ordered lines/steps containing at least 1 flawed segment." }),
});

export const critiqueExerciseTool: AgentTool<typeof critiqueExerciseInput> = {
	name: "critique_exercise",
	label: "critique_exercise",
	description:
		"Present an interactive Spot-the-Error / Diagnostic Critique card. Show a short proof, C++ snippet, historical claim, or " +
		"essay paragraph with 1-2 realistic mistakes; the learner taps the flawed line(s) and explains why.",
	parameters: critiqueExerciseInput,
	execute: serverExecute("critique_exercise", critiqueExerciseInput, async (input): Promise<CritiqueExercise> => ({
		title: input.title,
		...(input.instruction ? { instruction: input.instruction } : {}),
		...(input.kind ? { kind: input.kind } : {}),
		segments: input.segments,
	})),
};

export function interactiveExerciseTools(): Record<string, AgentTool<any>> {
	return {
		cloze_exercise: clozeExerciseTool,
		match_exercise: matchExerciseTool,
		critique_exercise: critiqueExerciseTool,
	};
}
