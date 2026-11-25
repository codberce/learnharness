import type { PluginProblemTypeDefinition, PluginQuestionTypeDefinition } from "learnharness-plugin-api";

export const SKETCH_QUESTION_TYPE_ID = "sketch";
export const SKETCH_PROBLEM_TYPE_ID = "sketch";

export type SketchPayload = {
  promptHints?: string;
  backgroundGrid?: "none" | "grid" | "axes";
};
export type SketchQuestionPayload = SketchPayload & { modelSolution: string };
export type SketchAnswerValue = {
  imageDataUrl: string;
  notes?: string;
};

export const sketchInstructions =
  "When a teaching or probing question calls for sketching a graph, free-body diagram, circuit, tree, geometric construction, or handwritten derivation, you may use sketch_question (teaching) or sketch_probe (probing). Supply backgroundGrid ('none', 'grid', or 'axes'), optional promptHints, and a Markdown modelSolution describing the expected diagram/derivation. The learner submits a PNG sketch directly without needing to type text.";

export const sketchPracticeInstructions =
  "When a practice problem calls for drawing a diagram, graph, geometric construction, or handwritten derivation, you may use sketch_problem. Supply the host's statement, mode, optional target, committed modelSolution, and payload:{backgroundGrid?,promptHints?}. The learner can sketch directly on the embedded canvas and submit without typing text.";

export const sketchQuestionDefinition = {
  id: SKETCH_QUESTION_TYPE_ID,
  label: "Sketch question",
  contractVersion: 1,
  showThinking: true,
  questionSchema: {
    type: "object",
    properties: {
      promptHints: {
        type: "string",
        description: "Optional brief hint shown above the sketch canvas (e.g. 'Label axes x and f\'(x)').",
      },
      backgroundGrid: {
        type: "string",
        enum: ["none", "grid", "axes"],
        description: "Optional background guide on the canvas: 'none', 'grid', or 'axes'.",
      },
      modelSolution: {
        type: "string",
        pattern: "\\S",
        description: "Required Markdown model solution explaining the expected sketch/derivation; revealed only after submission.",
      },
    },
    required: ["modelSolution"],
    additionalProperties: false,
  },
  answerSchema: {
    type: "object",
    properties: {
      imageDataUrl: { type: "string", pattern: "^data:image/png;base64," },
      notes: { type: "string" },
    },
    required: ["imageDataUrl"],
    additionalProperties: false,
  },
  probe: {
    toolName: "sketch_probe",
    description: "Ask the learner to draw a quick diagram, graph, or handwritten step during knowledge probing.",
  },
  teach: {
    toolName: "sketch_question",
    description: "Ask the learner to sketch a graph, diagram, or handwritten derivation inline during teaching.",
  },
} satisfies PluginQuestionTypeDefinition;

export const sketchProblemDefinition = {
  id: SKETCH_PROBLEM_TYPE_ID,
  label: "Sketch problem",
  contractVersion: 1,
  tool: {
    toolName: "sketch_problem",
    description: "Pose a practice problem answered by sketching a diagram, graph, or handwritten work on an inline canvas.",
  },
  problemSchema: {
    type: "object",
    properties: {
      promptHints: sketchQuestionDefinition.questionSchema.properties.promptHints,
      backgroundGrid: sketchQuestionDefinition.questionSchema.properties.backgroundGrid,
    },
    additionalProperties: false,
  },
  submissionSchema: sketchQuestionDefinition.answerSchema,
} satisfies PluginProblemTypeDefinition;
