import type { PluginBackendContext } from "learnharness-plugin-api";
import { randomUUID } from "node:crypto";
import { definition, instructions, practiceInstructions, probeInstructions, problemDefinition, readTests } from "./contract.ts";
import { extractFencedCode, runTests, verifyModelSolutionSync } from "./runner.ts";

export function activate(ctx: PluginBackendContext): () => void {
  const unregisterDryRun = typeof ctx.handle === "function"
    ? ctx.handle("dry-run", (input: unknown) => {
        if (!input || typeof input !== "object" || Array.isArray(input)) {
          throw new Error("Invalid dry-run input.");
        }
        const record = input as { answer?: unknown; tests?: unknown };
        if (typeof record.answer !== "string") throw new Error("Coding answers must be strings.");
        const tests = readTests({ tests: record.tests });
        return runTests({
          dataDirectory: ctx.dataDirectory,
          questionId: `dry-${randomUUID()}`,
          answer: record.answer,
          tests,
          signal: ctx.signal,
        });
      })
    : () => {};
  const unregisterVerifySolution = typeof ctx.handle === "function"
    ? ctx.handle("verify-solution", (input: unknown) => {
        if (!input || typeof input !== "object" || Array.isArray(input)) {
          throw new Error("Invalid verify-solution input.");
        }
        const record = input as { modelSolution?: unknown; tests?: unknown };
        if (typeof record.modelSolution !== "string") throw new Error("modelSolution must be a string.");
        const code = extractFencedCode(record.modelSolution) ?? record.modelSolution;
        const tests = readTests({ tests: record.tests });
        return runTests({
          dataDirectory: ctx.dataDirectory,
          questionId: `verify-${randomUUID()}`,
          answer: code,
          tests,
          signal: ctx.signal,
        });
      })
    : () => {};
  const unregisterQuestion = ctx.registerQuestionType({
    ...definition,
    validateQuestion(context) {
      const payload = context.input.payload as { modelSolution?: unknown; tests?: unknown };
      if (typeof payload.modelSolution !== "string") return undefined;
      try {
        return verifyModelSolutionSync(payload.modelSolution, readTests(payload));
      } catch {
        return undefined;
      }
    },
    gradeAnswer(context) {
      if (typeof context.answer !== "string") throw new Error("Coding answers must be strings.");
      return runTests({
        dataDirectory: ctx.dataDirectory,
        questionId: context.questionId,
        answer: context.answer,
        tests: readTests(context.input.payload),
        signal: context.signal,
      });
    },
  });
  const unregisterProblem = ctx.registerProblemType({
    ...problemDefinition,
    validateProblem(context) {
      if (typeof context.input.modelSolution !== "string") return undefined;
      try {
        return verifyModelSolutionSync(context.input.modelSolution, readTests(context.input.payload));
      } catch {
        return undefined;
      }
    },
    processSubmission(context) {
      if (typeof context.submission !== "string") throw new Error("Coding submissions must be strings.");
      return runTests({
        dataDirectory: ctx.dataDirectory,
        questionId: context.problemId,
        answer: context.submission,
        tests: readTests(context.input.payload),
        signal: context.signal,
      });
    },
  });
  const unregisterPracticeInstructions = ctx.registerInstructions({ agents: ["practice"], text: practiceInstructions });
  const unregisterInstructions = ctx.registerInstructions({ agents: ["teacher"], text: instructions });
  const unregisterProbeInstructions = ctx.registerInstructions({ agents: ["prober"], text: probeInstructions });
  return () => {
    unregisterProbeInstructions();
    unregisterInstructions();
    unregisterPracticeInstructions();
    unregisterProblem();
    unregisterQuestion();
    unregisterVerifySolution();
    unregisterDryRun();
  };
}
