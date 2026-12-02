import type { PluginBackendContext } from "learnharness-plugin-api";
import { randomUUID } from "node:crypto";
import { definition, instructions, practiceInstructions, probeInstructions, problemDefinition, readTests } from "./contract.ts";
import { extractFencedCode, runTests, validateModelSolutionSpecSync, verifyModelSolutionAsync } from "./runner.ts";

export function activate(ctx: PluginBackendContext): () => void {
  const activeDryRuns = new Map<string, AbortController>();
  const unregisterDryRun = typeof ctx.handle === "function"
    ? ctx.handle("dry-run", async (input: unknown) => {
        if (!input || typeof input !== "object" || Array.isArray(input)) {
          throw new Error("Invalid dry-run input.");
        }
        const record = input as { answer?: unknown; tests?: unknown; runId?: unknown };
        if (typeof record.answer !== "string") throw new Error("Coding answers must be strings.");
        const tests = readTests({ tests: record.tests });
        const runId = typeof record.runId === "string" && record.runId.trim() ? record.runId.trim() : randomUUID();
        const ac = new AbortController();
        activeDryRuns.set(runId, ac);
        const signal = ctx.signal ? AbortSignal.any([ctx.signal, ac.signal]) : ac.signal;
        try {
          return await runTests({
            dataDirectory: ctx.dataDirectory,
            questionId: `dry-${randomUUID()}`,
            answer: record.answer,
            tests,
            signal,
          });
        } finally {
          activeDryRuns.delete(runId);
        }
      })
    : () => {};
  const unregisterCancelDryRun = typeof ctx.handle === "function"
    ? ctx.handle("cancel-dry-run", (input: unknown) => {
        const runId = input && typeof input === "object" && !Array.isArray(input)
          ? (input as { runId?: unknown }).runId
          : undefined;
        if (typeof runId === "string" && activeDryRuns.has(runId)) {
          activeDryRuns.get(runId)?.abort();
          return { cancelled: true };
        }
        return { cancelled: false };
      })
    : () => {};
  const unregisterVerifySolution = typeof ctx.handle === "function"
    ? ctx.handle("verify-solution", (input: unknown) => {
        if (!input || typeof input !== "object" || Array.isArray(input)) {
          throw new Error("Invalid verify-solution input.");
        }
        const record = input as { modelSolution?: unknown; tests?: unknown };
        if (typeof record.modelSolution !== "string") throw new Error("modelSolution must be a string.");
        const tests = readTests({ tests: record.tests });
        const preferred = tests.program === "cpp-runner"
          ? ["cpp", "c++", "cc", "cxx", "c"]
          : tests.program === "js-sandbox"
            ? ["js", "javascript", "mjs", "cjs"]
            : undefined;
        const code = extractFencedCode(record.modelSolution, preferred) ?? record.modelSolution;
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
        return validateModelSolutionSpecSync(payload.modelSolution, readTests(payload));
      } catch {
        return undefined;
      }
    },
    async verifyQuestion(context) {
      const payload = context.input.payload as { modelSolution?: unknown; tests?: unknown };
      if (typeof payload.modelSolution !== "string") return undefined;
      try {
        return await verifyModelSolutionAsync(payload.modelSolution, readTests(payload), context.signal);
      } catch (err) {
        if (context.signal.aborted) throw err;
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
        return validateModelSolutionSpecSync(context.input.modelSolution, readTests(context.input.payload));
      } catch {
        return undefined;
      }
    },
    async verifyProblem(context) {
      if (typeof context.input.modelSolution !== "string") return undefined;
      try {
        return await verifyModelSolutionAsync(context.input.modelSolution, readTests(context.input.payload), context.signal);
      } catch (err) {
        if (context.signal.aborted) throw err;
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
    for (const ac of activeDryRuns.values()) ac.abort();
    activeDryRuns.clear();
    unregisterProbeInstructions();
    unregisterInstructions();
    unregisterPracticeInstructions();
    unregisterProblem();
    unregisterQuestion();
    unregisterVerifySolution();
    unregisterCancelDryRun();
    unregisterDryRun();
  };
}
