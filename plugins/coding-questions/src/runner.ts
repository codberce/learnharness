import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import util from "node:util";
import vm from "node:vm";
import type { CodingTestResult, CodingTests } from "./test-result.ts";
import { CPP_RUNNER_PROGRAM, detectCppCompiler, isCStandard, parseCppTestSpec, runCppTestsAsync, runCppTestsSync } from "./cpp-runner.ts";

export { CPP_RUNNER_PROGRAM };

const TIMEOUT_MS = 30_000;
const SANDBOX_TIMEOUT_MS = 5_000;
const OUTPUT_LIMIT = 64 * 1024;
export const JS_SANDBOX_PROGRAM = "js-sandbox";

function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException("Test run aborted", "AbortError");
}

function capture() {
  const bytes = Buffer.alloc(OUTPUT_LIMIT);
  let length = 0;
  let truncated = false;
  return {
    append(chunk: Buffer) {
      const remaining = OUTPUT_LIMIT - length;
      const count = Math.min(remaining, chunk.length);
      chunk.copy(bytes, length, 0, count);
      length += count;
      if (chunk.length > remaining) truncated = true;
    },
    text() {
      let end = length;
      if (truncated && end > 0) {
        // A byte cap can split a valid UTF-8 character. Do not turn its
        // incomplete prefix into a replacement character (which adds bytes).
        let start = end - 1;
        while (start > 0 && (bytes[start]! & 0xc0) === 0x80) start--;
        const lead = bytes[start]!;
        const width = lead >= 0xf0 && lead <= 0xf4 ? 4
          : lead >= 0xe0 && lead <= 0xef ? 3
          : lead >= 0xc2 && lead <= 0xdf ? 2 : 1;
        if (end - start < width) end = start;
      }
      return bytes.subarray(0, end).toString("utf8");
    },
    truncated: () => truncated,
  };
}

const SENSITIVE_ENV_PATTERNS = [
  /API_KEY$/i,
  /SECRET$/i,
  /TOKEN$/i,
  /PASSWORD$/i,
  /PASSPHRASE$/i,
  /^LH_DESKTOP_/i,
  /^LH_AUTH_/i,
  /^LH_ACCESS_/i,
  /^AWS_/i,
  /^GITHUB_TOKEN$/i,
];

/** Scrub sensitive credentials from spawned test subprocesses so untrusted
 *  model-authored test scripts cannot exfiltrate host API keys via env. */
export function sanitizedRunnerEnv(baseEnv: Record<string, string | undefined> = process.env): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue;
    if (SENSITIVE_ENV_PATTERNS.some((re) => re.test(key))) continue;
    out[key] = value;
  }
  return out;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function observeProcess(
  cwd: string,
  tests: CodingTests,
  signal?: AbortSignal,
): Promise<CodingTestResult> {
  checkAbort(signal);
  const stdout = capture();
  const stderr = capture();
  const result = (status: CodingTestResult["status"], exitCode: number | null, message?: string): CodingTestResult => ({
    status, exitCode, stdout: stdout.text(), stderr: stderr.text(),
    stdoutTruncated: stdout.truncated(), stderrTruncated: stderr.truncated(),
    ...(message === undefined ? {} : { message }),
  });

  let child;
  try {
    child = spawn(tests.program, tests.args, {
      cwd,
      env: sanitizedRunnerEnv(process.env) as NodeJS.ProcessEnv,
      shell: false,
      // A separate POSIX process group lets us kill descendants even when the
      // driver exits first and its descendants still hold our output pipes.
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"],
    });
  } catch (error) {
    checkAbort(signal);
    return result("error", null, `Could not launch test process: ${errorMessage(error)}`);
  }

  return new Promise<CodingTestResult>((resolve, reject) => {
    let timedOut = false;
    let launchError: Error | undefined;
    let rootExited = false;
    let pipesClosed = false;
    let finishing = false;
    let exitCode: number | null = null;
    let exitSignal: NodeJS.Signals | null = null;
    let termination: Promise<void> | undefined;
    const terminate = (): Promise<void> => {
      if (termination) return termination;
      if (child.pid === undefined) return Promise.resolve();
      if (process.platform !== "win32") {
        try { process.kill(-child.pid, "SIGKILL"); }
        catch { /* The group may already be gone or have escaped. */ }
        if (!rootExited) child.kill("SIGKILL");
        termination = Promise.resolve();
      } else {
        // Best effort on Windows: taskkill cannot recover a process tree after
        // its root has already exited. POSIX group cleanup is stronger.
        termination = new Promise<void>((done) => {
          const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, shell: false });
          killer.on("error", () => { child.kill("SIGKILL"); });
          killer.on("close", () => { child.kill("SIGKILL"); done(); });
        });
      }
      return termination;
    };
    const finalize = () => {
      // On deadline/cancellation, pipe EOF is not an authority to wait on:
      // an escaped descendant can retain inherited descriptors indefinitely.
      if (finishing || !rootExited || (!pipesClosed && !timedOut && !signal?.aborted)) return;
      finishing = true;
      clearTimeout(timer);
      void (async () => {
        try {
          await terminate();
          checkAbort(signal);
          if (timedOut) resolve(result("error", exitCode, "Test process exceeded the 30 second timeout"));
          else if (launchError) resolve(result("error", null, `Could not launch test process: ${launchError.message}`));
          else if (exitSignal !== null) resolve(result("error", exitCode, `Test process terminated by signal ${exitSignal}`));
          else if (exitCode === null) resolve(result("error", null, "Test process exited without an exit code"));
          else resolve(result(exitCode === 0 ? "passed" : "failed", exitCode));
        } catch (error) { reject(error); }
        finally { signal?.removeEventListener("abort", onAbort); }
      })();
    };
    const stop = () => {
      void terminate();
      // We can only kill our group/tree best-effort, not processes that create
      // another session. Release our handles even if those processes survive.
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
      finalize();
    };
    const onAbort = () => { stop(); };
    const timer = setTimeout(() => { timedOut = true; stop(); }, TIMEOUT_MS);
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (chunk: Buffer) => { stdout.append(chunk); });
    child.stderr.on("data", (chunk: Buffer) => { stderr.append(chunk); });
    // A driver is allowed to stop reading stdin (and still return a valid exit
    // status). In particular, EPIPE must not become an unhandled stream error.
    child.stdin.on("error", () => {});
    child.on("error", (error) => {
      launchError = error;
      if (child.pid === undefined) rootExited = true;
      void terminate();
      finalize();
    });
    child.on("exit", (code, observedSignal) => {
      rootExited = true;
      exitCode = code;
      exitSignal = observedSignal;
      void terminate();
      finalize();
    });
    child.on("close", (code, observedSignal) => {
      if (!rootExited) {
        rootExited = true;
        exitCode = code;
        exitSignal = observedSignal;
      }
      pipesClosed = true;
      finalize();
    });
    child.stdin.end(tests.code, "utf8");
    // Account for a signal that became aborted before listener registration.
    if (signal?.aborted) onAbort();
  });
}

/** Extract a fenced code block from a Markdown modelSolution, preferring blocks tagged with one of `preferredLanguages` when present. */
export function extractFencedCode(markdown: string, preferredLanguages?: readonly string[]): string | null {
  const re = /```([^\n]*)\n([\s\S]*?)```/g;
  let first: string | null = null;
  const wanted = preferredLanguages?.map(l => l.toLowerCase()) ?? [];
  for (const match of markdown.matchAll(re)) {
    const lang = (match[1] ?? "").trim().toLowerCase().split(/\s+/)[0] ?? "";
    const code = match[2] ?? "";
    if (first === null) first = code;
    if (wanted.length > 0 && wanted.includes(lang)) return code;
  }
  return first;
}

/** Zero-dependency isolated JS execution using node:vm with NO host process/fs/require/network globals. */
export function runSandboxedJsSync({ answer, tests, timeoutMs = SANDBOX_TIMEOUT_MS }: {
  answer: string;
  tests: CodingTests;
  timeoutMs?: number;
}): CodingTestResult {
  const stdout = capture();
  const stderr = capture();
  const formatArgs = (...args: unknown[]) => args.map((a) => (typeof a === "string" ? a : util.inspect(a, { depth: 4 }))).join(" ") + "\n";

  const makeAssert = () => ({
    ok(value: unknown, msg?: string) {
      if (!value) throw new Error(msg || "Assertion failed: expected truthy value");
    },
    strictEqual(actual: unknown, expected: unknown, msg?: string) {
      if (!Object.is(actual, expected)) {
        throw new Error(msg || `Assertion failed: expected ${util.inspect(expected)}, got ${util.inspect(actual)}`);
      }
    },
    deepStrictEqual(actual: unknown, expected: unknown, msg?: string) {
      if (!util.isDeepStrictEqual(actual, expected)) {
        throw new Error(msg || `Assertion failed: expected ${util.inspect(expected)}, got ${util.inspect(actual)}`);
      }
    },
    throws(fn: () => unknown, msg?: string) {
      let threw = false;
      try { fn(); } catch { threw = true; }
      if (!threw) throw new Error(msg || "Assertion failed: expected function to throw");
    },
  });

  // Isolated V8 context — explicitly omits process, require, fs, child_process, fetch, Buffer, global.
  const sandbox: Record<string, unknown> = Object.create(null);
  sandbox.ANSWER_TEXT = answer;
  sandbox.readAnswer = () => answer;
  sandbox.assert = Object.freeze(makeAssert());
  sandbox.console = Object.freeze({
    log: (...args: unknown[]) => stdout.append(Buffer.from(formatArgs(...args), "utf8")),
    info: (...args: unknown[]) => stdout.append(Buffer.from(formatArgs(...args), "utf8")),
    warn: (...args: unknown[]) => stderr.append(Buffer.from(formatArgs(...args), "utf8")),
    error: (...args: unknown[]) => stderr.append(Buffer.from(formatArgs(...args), "utf8")),
  });
  sandbox.process = undefined;
  sandbox.require = undefined;
  sandbox.module = undefined;
  sandbox.exports = undefined;
  sandbox.fetch = undefined;
  sandbox.Buffer = undefined;

  const context = vm.createContext(sandbox, {
    codeGeneration: { strings: true, wasm: false },
  });
  const effectiveTimeout = Math.max(50, Math.min(timeoutMs, TIMEOUT_MS));
  try {
    const script = new vm.Script(tests.code, { filename: "sandbox-tests.js" });
    script.runInContext(context, { timeout: effectiveTimeout, breakOnSigint: true });
    return {
      status: "passed",
      exitCode: 0,
      stdout: stdout.text(),
      stderr: stderr.text(),
      stdoutTruncated: stdout.truncated(),
      stderrTruncated: stderr.truncated(),
    };
  } catch (err) {
    const msg = errorMessage(err);
    const timedOut = /Script execution timed out/i.test(msg);
    stderr.append(Buffer.from(msg + "\n", "utf8"));
    return {
      status: timedOut ? "error" : "failed",
      exitCode: timedOut ? null : 1,
      stdout: stdout.text(),
      stderr: stderr.text(),
      stdoutTruncated: stdout.truncated(),
      stderrTruncated: stderr.truncated(),
      ...(timedOut ? { message: `Sandboxed JS test exceeded the ${effectiveTimeout}ms timeout` } : {}),
    };
  }
}

/** Synchronous structural spec validation for validateQuestion / validateProblem (zero blocking). */
export function validateModelSolutionSpecSync(modelSolution: string, tests: CodingTests): string[] | undefined {
  if (tests.program === JS_SANDBOX_PROGRAM) {
    const code = extractFencedCode(modelSolution, ["js", "javascript", "mjs", "cjs"]);
    if (!code || !/\S/.test(code)) return undefined;
    const outcome = runSandboxedJsSync({ answer: code, tests });
    if (outcome.status === "passed") return undefined;
    const detail = outcome.message || outcome.stderr.trim() || outcome.stdout.trim() || `exit ${outcome.exitCode}`;
    return [`Model solution failed pose-time sandbox verification: ${detail.slice(0, 400)}`];
  }
  if (tests.program === CPP_RUNNER_PROGRAM) {
    try {
      parseCppTestSpec(tests.code);
    } catch (err) {
      return [`Invalid cpp-runner test specification: ${errorMessage(err)}`];
    }
    return undefined;
  }
  return undefined;
}

/** Non-blocking asynchronous pose-time verification (supports AbortSignal, never freezes event loop on large C++ stress suites). */
export async function verifyModelSolutionAsync(
  modelSolution: string,
  tests: CodingTests,
  signal?: AbortSignal,
): Promise<string[] | undefined> {
  checkAbort(signal);
  if (tests.program === CPP_RUNNER_PROGRAM) {
    let spec;
    try {
      spec = parseCppTestSpec(tests.code);
    } catch (err) {
      return [`Invalid cpp-runner test specification: ${errorMessage(err)}`];
    }
    if (!detectCppCompiler(isCStandard(spec.standard)).available) return undefined;
    const code = extractFencedCode(modelSolution, ["cpp", "c++", "cc", "cxx", "c"]);
    if (!code || !/\S/.test(code)) {
      return ["C++ modelSolution must contain a fenced code block (```cpp ... ```) so it can be verified at pose time."];
    }
    const outcome = await runCppTestsAsync({
      answer: code,
      rawSpec: tests.code,
      env: sanitizedRunnerEnv(process.env) as NodeJS.ProcessEnv,
      signal,
    });
    if (outcome.status === "passed") return undefined;
    const detail = outcome.stderr.trim() || outcome.stdout.trim() || outcome.message || `exit ${outcome.exitCode}`;
    return [`C++ model solution failed pose-time verification: ${detail.slice(0, 500)}`];
  }
  return undefined;
}

/** Verify a posed problem's modelSolution synchronously for js-sandbox and cpp-runner. */
export function verifyModelSolutionSync(modelSolution: string, tests: CodingTests): string[] | undefined {
  if (tests.program === JS_SANDBOX_PROGRAM) {
    const code = extractFencedCode(modelSolution, ["js", "javascript", "mjs", "cjs"]);
    if (!code || !/\S/.test(code)) return undefined;
    const outcome = runSandboxedJsSync({ answer: code, tests });
    if (outcome.status === "passed") return undefined;
    const detail = outcome.message || outcome.stderr.trim() || outcome.stdout.trim() || `exit ${outcome.exitCode}`;
    return [`Model solution failed pose-time sandbox verification: ${detail.slice(0, 400)}`];
  }
  if (tests.program === CPP_RUNNER_PROGRAM) {
    let spec;
    try {
      spec = parseCppTestSpec(tests.code);
    } catch (err) {
      return [`Invalid cpp-runner test specification: ${errorMessage(err)}`];
    }
    if (!detectCppCompiler(isCStandard(spec.standard)).available) return undefined;
    const code = extractFencedCode(modelSolution, ["cpp", "c++", "cc", "cxx", "c"]);
    if (!code || !/\S/.test(code)) {
      return ["C++ modelSolution must contain a fenced code block (```cpp ... ```) so it can be verified at pose time."];
    }
    const outcome = runCppTestsSync({
      answer: code,
      rawSpec: tests.code,
      env: sanitizedRunnerEnv(process.env) as NodeJS.ProcessEnv,
    });
    if (outcome.status === "passed") return undefined;
    const detail = outcome.stderr.trim() || outcome.stdout.trim() || outcome.message || `exit ${outcome.exitCode}`;
    return [`C++ model solution failed pose-time verification: ${detail.slice(0, 500)}`];
  }
  return undefined;
}

/** Run the teacher's process recipe verbatim, or route js-sandbox / cpp-runner recipes to built-in runners. */
export async function runTests({ dataDirectory, questionId, answer, tests, signal }: {
  dataDirectory: string;
  questionId: string;
  answer: string;
  tests: CodingTests;
  signal?: AbortSignal;
}): Promise<CodingTestResult> {
  checkAbort(signal);
  if (tests.program === JS_SANDBOX_PROGRAM) {
    return runSandboxedJsSync({ answer, tests });
  }
  if (tests.program === CPP_RUNNER_PROGRAM) {
    return await runCppTestsAsync({
      answer,
      rawSpec: tests.code,
      env: sanitizedRunnerEnv(process.env) as NodeJS.ProcessEnv,
      signal,
    });
  }
  if (!questionId || questionId === "." || questionId === ".." || /[/\\\0]/u.test(questionId) || path.isAbsolute(questionId)) {
    throw new Error("questionId must be a single safe path segment");
  }
  const runsDirectory = path.resolve(dataDirectory, "test-runs");
  const questionDirectory = path.resolve(runsDirectory, questionId);
  if (path.dirname(questionDirectory) !== runsDirectory) {
    throw new Error("questionId must be a single safe path segment");
  }
  let workspace: string | undefined;
  try {
    await mkdir(questionDirectory, { recursive: true });
    checkAbort(signal);
    workspace = await mkdtemp(path.join(questionDirectory, "attempt-"));
    checkAbort(signal);
    await writeFile(path.join(workspace, "answer.txt"), answer, "utf8");
    checkAbort(signal);
    return await observeProcess(workspace, tests, signal);
  } finally {
    try {
      if (workspace !== undefined) await rm(workspace, { recursive: true, force: true });
    } finally { checkAbort(signal); }
  }
}
