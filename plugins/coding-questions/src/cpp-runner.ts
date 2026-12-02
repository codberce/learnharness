import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { CodingTestResult } from "./test-result.ts";

export const CPP_RUNNER_PROGRAM = "cpp-runner";

const ALLOWED_STANDARDS = new Set(["c++11", "c++14", "c++17", "c++20", "c11", "c17"]);
const SAFE_FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const OUTPUT_LIMIT = 64 * 1024;
/** Comparison buffer for stdout on learner/oracle runs (8 MiB) so large stress outputs never silently truncate at 128 KiB. */
const COMPARE_STDOUT_LIMIT = 8 * 1024 * 1024;
const COMPILE_TIMEOUT_MS = 15_000;
const GENERATOR_TIMEOUT_MS = 10_000;
/** Linux dynamic libstdc++/glibc shared-mapping VSZ overhead in MiB (bare C++17 iostream+fstream fits cleanly at memoryLimitMb=16 while 40 MiB O(n) arrays still trigger MLE). */
const LINUX_VSZ_OVERHEAD_MB = 18;

export interface CppTestCase {
  label?: string;
  stdin?: string;
  fileIn?: string;
  /** Optional argv passed to `generator` to synthesize large stress inputs (e.g. ["1000000"]). */
  genArgs?: string[];
  expectedStdout?: string;
  expectedFileOut?: string;
}

export interface CppTestSpec {
  standard: string;
  timeLimitMs: number;
  memoryLimitMb: number;
  inputFile?: string;
  outputFile?: string;
  harness?: string;
  /** Optional C++ generator program whose stdout becomes the case's stdin or `inputFile` (for n=10^5-10^6 stress tests). */
  generator?: string;
  /** Optional C++ reference oracle run on generated inputs when a stress case omits explicit expected output. */
  oracle?: string;
  cases: CppTestCase[];
}

function safeBasename(name: unknown, label: string): string | undefined {
  if (name === undefined || name === null || name === "") return undefined;
  if (typeof name !== "string" || !SAFE_FILENAME_RE.test(name.trim()) || name.includes("..")) {
    throw new Error(`${label} must be a safe local filename (e.g. "bac.txt").`);
  }
  return name.trim();
}

export function isCStandard(standard: string): boolean {
  return standard.startsWith("c") && !standard.startsWith("c++");
}

export function parseCppTestSpec(rawCode: string): CppTestSpec {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawCode);
  } catch {
    throw new Error("cpp-runner tests.code must be valid JSON specifying { cases: [...] }.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("cpp-runner tests.code must be a JSON object.");
  }
  const obj = parsed as Record<string, unknown>;
  const rawStd = typeof obj.standard === "string" ? obj.standard.trim().toLowerCase() : "c++17";
  const standard = ALLOWED_STANDARDS.has(rawStd) ? rawStd : "c++17";
  const rawTime = typeof obj.timeLimitMs === "number" && Number.isFinite(obj.timeLimitMs) ? Math.round(obj.timeLimitMs) : 2000;
  const timeLimitMs = Math.max(50, Math.min(15_000, rawTime));
  const rawMem = typeof obj.memoryLimitMb === "number" && Number.isFinite(obj.memoryLimitMb) ? Math.round(obj.memoryLimitMb) : 256;
  const memoryLimitMb = Math.max(16, Math.min(1024, rawMem));
  const inputFile = safeBasename(obj.inputFile, "inputFile");
  const outputFile = safeBasename(obj.outputFile, "outputFile");
  const harness = typeof obj.harness === "string" && obj.harness.trim() ? obj.harness : undefined;
  const generator = typeof obj.generator === "string" && obj.generator.trim() ? obj.generator : undefined;
  const oracle = typeof obj.oracle === "string" && obj.oracle.trim() ? obj.oracle : undefined;

  if (!Array.isArray(obj.cases) || obj.cases.length === 0 || obj.cases.length > 50) {
    throw new Error("cpp-runner requires between 1 and 50 test cases in `cases`.");
  }
  const cases: CppTestCase[] = obj.cases.map((item, idx) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`cpp-runner case #${idx + 1} must be an object.`);
    }
    const rec = item as Record<string, unknown>;
    const label = typeof rec.label === "string" && rec.label.trim() ? rec.label.trim() : `case-${idx + 1}`;
    const genArgs = Array.isArray(rec.genArgs)
      ? rec.genArgs.filter((a): a is string => typeof a === "string")
      : undefined;
    if (genArgs && !generator) {
      throw new Error(`cpp-runner case "${label}" specifies genArgs without a top-level generator.`);
    }
    const hasExpectedStdout = typeof rec.expectedStdout === "string";
    const hasExpectedFileOut = typeof rec.expectedFileOut === "string";
    if (hasExpectedFileOut && !outputFile) {
      throw new Error(`cpp-runner case "${label}" sets expectedFileOut without a top-level outputFile.`);
    }
    if (!hasExpectedStdout && !hasExpectedFileOut && !oracle) {
      throw new Error(`cpp-runner case "${label}" must specify expectedStdout, expectedFileOut, or provide a top-level oracle.`);
    }
    return {
      label,
      ...(typeof rec.stdin === "string" ? { stdin: rec.stdin } : {}),
      ...(typeof rec.fileIn === "string" ? { fileIn: rec.fileIn } : {}),
      ...(genArgs ? { genArgs } : {}),
      ...(hasExpectedStdout ? { expectedStdout: rec.expectedStdout as string } : {}),
      ...(hasExpectedFileOut ? { expectedFileOut: rec.expectedFileOut as string } : {}),
    };
  });

  return { standard, timeLimitMs, memoryLimitMb, inputFile, outputFile, harness, generator, oracle, cases };
}

/** Normalize exam outputs like PbInfo / Romanian Bac: trim trailing horizontal spaces per line and trailing blank lines. */
function normalizeOutput(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .join("\n")
    .replace(/\n+$/g, "");
}

function truncateText(text: string): { value: string; truncated: boolean } {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= OUTPUT_LIMIT) return { value: text, truncated: false };
  return { value: buf.subarray(0, OUTPUT_LIMIT).toString("utf8"), truncated: true };
}

const compilerCache = new Map<"c" | "cpp", { available: boolean; cmd: string }>();
export function detectCppCompiler(isC = false): { available: boolean; cmd: string } {
  const key = isC ? "c" : "cpp";
  const cached = compilerCache.get(key);
  if (cached) return cached;
  const candidates = isC ? ["gcc", "clang"] : ["g++", "clang++"];
  for (const cmd of candidates) {
    const res = spawnSync(cmd, ["--version"], { stdio: "ignore", timeout: 3000 });
    if (res.status === 0) {
      const entry = { available: true, cmd };
      compilerCache.set(key, entry);
      return entry;
    }
  }
  const miss = { available: false, cmd: candidates[0]! };
  compilerCache.set(key, miss);
  return miss;
}

interface ExecOutcome {
  status: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  stdout: string;
  stdoutTruncated: boolean;
  stderr: string;
  elapsedMs: number;
  errorMessage?: string;
}

/** Non-blocking process runner with POSIX process-group cleanup and AbortSignal support. */
async function execBoundedAsync(
  cmd: string,
  args: string[],
  opts: { cwd: string; env: NodeJS.ProcessEnv; input?: string; timeoutMs: number; signal?: AbortSignal; maxStdoutBytes?: number },
): Promise<ExecOutcome> {
  if (opts.signal?.aborted) throw new DOMException("Test run aborted", "AbortError");
  const start = Date.now();
  const maxOut = opts.maxStdoutBytes ?? OUTPUT_LIMIT * 2;
  let stdout = "";
  let stdoutTruncated = false;
  let stderr = "";
  let timedOut = false;
  let launchErr: string | undefined;

  let child;
  try {
    child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: opts.env,
      shell: false,
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"],
    });
  } catch (err) {
    return {
      status: null,
      signal: null,
      timedOut: false,
      stdout: "",
      stdoutTruncated: false,
      stderr: "",
      elapsedMs: Date.now() - start,
      errorMessage: err instanceof Error ? err.message : String(err),
    };
  }

  return new Promise<ExecOutcome>((resolve, reject) => {
    let settled = false;
    const killTree = () => {
      if (child.pid === undefined) return;
      if (process.platform !== "win32") {
        try { process.kill(-child.pid, "SIGKILL"); } catch {}
      }
      try { child.kill("SIGKILL"); } catch {}
    };
    const cleanup = () => {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
    };
    const finish = (status: number | null, sig: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true;
      cleanup();
      killTree();
      if (opts.signal?.aborted) {
        reject(new DOMException("Test run aborted", "AbortError"));
        return;
      }
      resolve({
        status,
        signal: sig,
        timedOut,
        stdout,
        stdoutTruncated,
        stderr,
        elapsedMs: Date.now() - start,
        ...(launchErr ? { errorMessage: launchErr } : {}),
      });
    };
    const onAbort = () => {
      killTree();
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
      finish(null, "SIGKILL");
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killTree();
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
      finish(null, "SIGKILL");
    }, opts.timeoutMs);

    opts.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (chunk: Buffer) => {
      const piece = chunk.toString("utf8");
      if (stdout.length < maxOut) {
        const remaining = maxOut - stdout.length;
        if (piece.length > remaining) {
          stdout += piece.slice(0, remaining);
          stdoutTruncated = true;
        } else {
          stdout += piece;
        }
      } else if (piece.length > 0) {
        stdoutTruncated = true;
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < OUTPUT_LIMIT) stderr += chunk.toString("utf8").slice(0, OUTPUT_LIMIT - stderr.length);
    });
    child.stdin.on("error", () => {});
    child.on("error", (err) => {
      launchErr = err.message;
      finish(null, null);
    });
    child.on("close", (code, sig) => finish(code, sig));
    child.stdin.end(opts.input ?? "", "utf8");
  });
}

function buildExecCommand(binPath: string, memoryLimitMb: number): { cmd: string; args: string[]; memMode: "linux-ulimit" | "darwin-rss" | "none" } {
  if (process.platform === "linux") {
    const memKb = (memoryLimitMb + LINUX_VSZ_OVERHEAD_MB) * 1024;
    return { cmd: "sh", args: ["-c", `ulimit -v ${memKb} 2>/dev/null; exec "$1"`, "sh", binPath], memMode: "linux-ulimit" };
  }
  if (process.platform === "darwin" && existsSync("/usr/bin/time")) {
    return { cmd: "/usr/bin/time", args: ["-l", binPath], memMode: "darwin-rss" };
  }
  return { cmd: binPath, args: [], memMode: "none" };
}

/** Extract peak RSS in MiB from macOS `/usr/bin/time -l` stderr output and return cleaned learner stderr. */
function parseDarwinPeakRss(rawStderr: string): { peakRssMb: number | null; cleanedStderr: string } {
  const match = /\s*(\d+)\s+maximum resident set size\b/i.exec(rawStderr);
  if (!match) return { peakRssMb: null, cleanedStderr: rawStderr };
  const bytes = Number(match[1]);
  const peakRssMb = Number.isFinite(bytes) && bytes > 0 ? bytes / (1024 * 1024) : null;
  const stripped = rawStderr.replace(/\n?\s*[\d.]+\s+real\s+[\d.]+\s+user\s+[\d.]+\s+sys[\s\S]*$/m, "").trim();
  return { peakRssMb, cleanedStderr: stripped };
}

/**
 * Non-blocking async C/C++ compiler + test runner (honors AbortSignal, never blocks
 * the Node.js event loop). Supports stdin/stdout, `bac.txt` file I/O, subprogram
 * `harness`, programmatic `generator` + `oracle` for n=10^5-10^6 stress tests,
 * per-case timing (ms), wall-clock TLE, and Linux virtual memory caps.
 */
export async function runCppTestsAsync({
  answer,
  rawSpec,
  env,
  signal,
}: {
  answer: string;
  rawSpec: string;
  env: NodeJS.ProcessEnv;
  signal?: AbortSignal;
}): Promise<CodingTestResult> {
  if (signal?.aborted) throw new DOMException("Test run aborted", "AbortError");
  let spec: CppTestSpec;
  try {
    spec = parseCppTestSpec(rawSpec);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { status: "error", exitCode: null, stdout: "", stderr: msg, stdoutTruncated: false, stderrTruncated: false, message: msg };
  }

  const isC = isCStandard(spec.standard);
  const compiler = detectCppCompiler(isC);
  const cppCompiler = detectCppCompiler(false);
  if (!compiler.available) {
    const msg = `No ${isC ? "C (gcc/clang)" : "C++ (g++/clang++)"} compiler found on PATH.`;
    return { status: "error", exitCode: null, stdout: "", stderr: msg, stdoutTruncated: false, stderrTruncated: false, message: msg };
  }

  const workspace = await fsp.mkdtemp(path.join(os.tmpdir(), "lh-cpp-"));
  try {
    const ext = isC ? "c" : "cpp";
    const answerFile = path.join(workspace, `answer.${ext}`);
    await fsp.writeFile(answerFile, answer, "utf8");

    let entryFile = answerFile;
    if (spec.harness) {
      entryFile = path.join(workspace, `harness.${ext}`);
      await fsp.writeFile(entryFile, spec.harness, "utf8");
    }

    const binPath = path.join(workspace, process.platform === "win32" ? "prog.exe" : "prog");
    const linkFlags = isCStandard(spec.standard) && process.platform !== "win32" ? ["-lm"] : [];
    const compile = await execBoundedAsync(
      compiler.cmd,
      ["-O2", `-std=${spec.standard}`, "-Wall", "-Wno-unused-result", entryFile, "-o", binPath, ...linkFlags],
      { cwd: workspace, env, timeoutMs: COMPILE_TIMEOUT_MS, signal },
    );
    if (compile.errorMessage) {
      const msg = `Compiler failed to launch: ${compile.errorMessage}`;
      return { status: "error", exitCode: null, stdout: "", stderr: msg, stdoutTruncated: false, stderrTruncated: false, message: msg };
    }
    if (compile.timedOut) {
      const msg = `Compilation timed out (>${COMPILE_TIMEOUT_MS} ms).`;
      return { status: "failed", exitCode: null, stdout: "", stderr: msg, stdoutTruncated: false, stderrTruncated: false, message: "Compilation timed out" };
    }
    if (compile.status !== 0) {
      const errOut = truncateText(compile.stderr || compile.stdout || "Compilation failed.");
      return { status: "failed", exitCode: compile.status ?? 1, stdout: "", stderr: errOut.value, stdoutTruncated: false, stderrTruncated: errOut.truncated, message: "Compilation failed" };
    }

    // Optional C++ generator binary (for n=10^5-10^6 Bac S.III.3 stress tests)
    let genBin: string | undefined;
    if (spec.generator) {
      if (!cppCompiler.available) {
        return { status: "error", exitCode: null, stdout: "", stderr: "g++/clang++ required for generator", stdoutTruncated: false, stderrTruncated: false, message: "Compiler unavailable for generator" };
      }
      const genSrc = path.join(workspace, "gen.cpp");
      genBin = path.join(workspace, process.platform === "win32" ? "gen.exe" : "gen");
      await fsp.writeFile(genSrc, spec.generator, "utf8");
      const genCompile = await execBoundedAsync(cppCompiler.cmd, ["-O2", "-std=c++17", genSrc, "-o", genBin], { cwd: workspace, env, timeoutMs: COMPILE_TIMEOUT_MS, signal });
      if (genCompile.status !== 0) {
        return { status: "error", exitCode: null, stdout: "", stderr: genCompile.stderr, stdoutTruncated: false, stderrTruncated: false, message: "Test generator failed to compile" };
      }
    }

    // Optional reference oracle binary (computes expected output on generated stress cases)
    let oracleBin: string | undefined;
    if (spec.oracle) {
      const oracleSrc = path.join(workspace, `oracle.${ext}`);
      oracleBin = path.join(workspace, process.platform === "win32" ? "oracle.exe" : "oracle");
      await fsp.writeFile(oracleSrc, spec.oracle, "utf8");
      const oracleCompile = await execBoundedAsync(compiler.cmd, ["-O2", `-std=${spec.standard}`, oracleSrc, "-o", oracleBin, ...linkFlags], { cwd: workspace, env, timeoutMs: COMPILE_TIMEOUT_MS, signal });
      if (oracleCompile.status !== 0) {
        return { status: "error", exitCode: null, stdout: "", stderr: oracleCompile.stderr, stdoutTruncated: false, stderrTruncated: false, message: "Reference oracle failed to compile" };
      }
    }

    const reportLines: string[] = [];
    const stderrLines: string[] = [];
    let passedCount = 0;
    let hadRunnerError = false;
    const { cmd: runCmd, args: runArgs, memMode } = buildExecCommand(binPath, spec.memoryLimitMb);

    for (const tc of spec.cases) {
      const label = tc.label ?? "case";
      let caseStdin = tc.stdin ?? "";
      let caseFileIn = tc.fileIn;

      if (tc.genArgs && genBin) {
        const genRun = await execBoundedAsync(genBin, tc.genArgs, {
          cwd: workspace,
          env,
          timeoutMs: GENERATOR_TIMEOUT_MS,
          signal,
          maxStdoutBytes: 32 * 1024 * 1024, // allow up to 32 MiB generated stress input (e.g. 10^6 ints)
        });
        if (genRun.status !== 0 || genRun.timedOut) {
          hadRunnerError = true;
          reportLines.push(`ERROR [${label}]: test generator failed`);
          continue;
        }
        if (genRun.stdoutTruncated) {
          hadRunnerError = true;
          reportLines.push(`ERROR [${label}]: test generator output exceeded 32 MiB limit (truncated)`);
          continue;
        }
        if (spec.inputFile) caseFileIn = genRun.stdout;
        else caseStdin = genRun.stdout;
      }

      if (spec.inputFile) {
        await fsp.writeFile(path.join(workspace, spec.inputFile), caseFileIn ?? caseStdin, "utf8");
      }

      let expectedStdout = tc.expectedStdout;
      let expectedFileOut = tc.expectedFileOut;
      if (expectedStdout === undefined && expectedFileOut === undefined && oracleBin) {
        if (spec.outputFile) await fsp.rm(path.join(workspace, spec.outputFile), { force: true }).catch(() => {});
        const oracleRun = await execBoundedAsync(oracleBin, [], { cwd: workspace, env, input: caseStdin, timeoutMs: Math.max(spec.timeLimitMs * 2, 5000), signal, maxStdoutBytes: COMPARE_STDOUT_LIMIT });
        if (oracleRun.status !== 0 || oracleRun.timedOut) {
          hadRunnerError = true;
          reportLines.push(`ERROR [${label}]: reference oracle failed`);
          continue;
        }
        if (!spec.outputFile && oracleRun.stdoutTruncated) {
          hadRunnerError = true;
          reportLines.push(`ERROR [${label}]: reference oracle stdout exceeded 8 MiB comparison limit`);
          continue;
        }
        if (spec.outputFile) {
          try {
            expectedFileOut = await fsp.readFile(path.join(workspace, spec.outputFile), "utf8");
          } catch {
            hadRunnerError = true;
            reportLines.push(`ERROR [${label}]: reference oracle did not create "${spec.outputFile}"`);
            continue;
          }
        } else {
          expectedStdout = oracleRun.stdout;
        }
        // Re-write inputFile before the learner binary runs in case the oracle modified it.
        if (spec.inputFile) {
          await fsp.writeFile(path.join(workspace, spec.inputFile), caseFileIn ?? caseStdin, "utf8");
        }
      }

      if (spec.outputFile) {
        await fsp.rm(path.join(workspace, spec.outputFile), { force: true }).catch(() => {});
      }

      const run = await execBoundedAsync(runCmd, runArgs, {
        cwd: workspace,
        env,
        input: caseStdin,
        timeoutMs: spec.timeLimitMs,
        signal,
        maxStdoutBytes: COMPARE_STDOUT_LIMIT,
      });

      const parsedMem = memMode === "darwin-rss" ? parseDarwinPeakRss(run.stderr) : { peakRssMb: null, cleanedStderr: run.stderr };
      const cleanErr = parsedMem.cleanedStderr;

      if (run.timedOut) {
        reportLines.push(`FAIL [${label}] (${run.elapsedMs} ms): Time Limit Exceeded (>${spec.timeLimitMs} ms)`);
        continue;
      }
      if (run.signal) {
        reportLines.push(`FAIL [${label}] (${run.elapsedMs} ms): Runtime Error (signal ${run.signal}${run.signal === "SIGSEGV" || run.signal === "SIGABRT" || run.signal === "SIGKILL" ? ` — possible MLE >${spec.memoryLimitMb}MB or out-of-bounds` : ""})`);
        if (cleanErr) stderrLines.push(`[${label}] ${cleanErr.trim()}`);
        continue;
      }
      if (run.status !== 0) {
        const likelyMle = (run.status === 126 || run.status === 137 || run.status === 139) || /Cannot allocate memory|ENOMEM|std::bad_alloc/i.test(cleanErr);
        reportLines.push(`FAIL [${label}] (${run.elapsedMs} ms): Nonzero exit code ${run.status}${likelyMle ? ` — possible MLE >${spec.memoryLimitMb}MB` : ""}`);
        if (cleanErr) stderrLines.push(`[${label}] ${cleanErr.trim()}`);
        continue;
      }
      if (parsedMem.peakRssMb !== null && parsedMem.peakRssMb > spec.memoryLimitMb) {
        reportLines.push(`FAIL [${label}] (${run.elapsedMs} ms): Memory Limit Exceeded (${parsedMem.peakRssMb.toFixed(1)} MB > ${spec.memoryLimitMb} MB)`);
        continue;
      }

      let ok = true;
      let checkedAny = false;
      if (expectedStdout !== undefined) {
        checkedAny = true;
        if (run.stdoutTruncated) {
          ok = false;
          reportLines.push(`FAIL [${label}] (${run.elapsedMs} ms): stdout exceeded 8 MiB comparison limit (output truncated)`);
        } else {
          const actual = normalizeOutput(run.stdout);
          const expected = normalizeOutput(expectedStdout);
          if (actual !== expected) {
            ok = false;
            reportLines.push(`FAIL [${label}] (${run.elapsedMs} ms): stdout mismatch\n  expected: ${JSON.stringify(expected.slice(0, 200))}\n  actual:   ${JSON.stringify(actual.slice(0, 200))}`);
          }
        }
      }
      if (ok && spec.outputFile && expectedFileOut !== undefined) {
        checkedAny = true;
        let fileActual = "";
        try {
          fileActual = normalizeOutput(await fsp.readFile(path.join(workspace, spec.outputFile), "utf8"));
        } catch {
          ok = false;
          reportLines.push(`FAIL [${label}] (${run.elapsedMs} ms): expected output file "${spec.outputFile}" was not created`);
        }
        if (ok) {
          const expected = normalizeOutput(expectedFileOut);
          if (fileActual !== expected) {
            ok = false;
            reportLines.push(`FAIL [${label}] (${run.elapsedMs} ms): ${spec.outputFile} mismatch\n  expected: ${JSON.stringify(expected.slice(0, 200))}\n  actual:   ${JSON.stringify(fileActual.slice(0, 200))}`);
          }
        }
      }
      if (!checkedAny) {
        ok = false;
        reportLines.push(`FAIL [${label}] (${run.elapsedMs} ms): no expected output specified to verify`);
      }
      if (ok) {
        passedCount++;
        reportLines.push(`PASS [${label}] (${run.elapsedMs} ms)`);
      }
    }

    const memLabel = memMode === "none" ? `${spec.memoryLimitMb}MB (unenforced on ${process.platform})` : `${spec.memoryLimitMb}MB`;
    const summary = `${passedCount}/${spec.cases.length} cases passed (limits: ${spec.timeLimitMs}ms, ${memLabel}, ${spec.standard})`;
    const out = truncateText([summary, ...reportLines].join("\n"));
    const err = truncateText(stderrLines.join("\n"));
    const allPassed = passedCount === spec.cases.length && !hadRunnerError;
    return {
      status: allPassed ? "passed" : hadRunnerError ? "error" : "failed",
      exitCode: allPassed ? 0 : hadRunnerError ? null : 1,
      stdout: out.value,
      stderr: err.value,
      stdoutTruncated: out.truncated,
      stderrTruncated: err.truncated,
      ...(hadRunnerError ? { message: "Test generator or reference oracle failed" } : {}),
    };
  } finally {
    await fsp.rm(workspace, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Bounded synchronous verifier used ONLY at pose-time (`validateQuestion` / `validateProblem`)
 * to catch broken modelSolutions before the learner sees the problem.
 */
export function runCppTestsSync({
  answer,
  rawSpec,
  env,
}: {
  answer: string;
  rawSpec: string;
  env: NodeJS.ProcessEnv;
}): CodingTestResult {
  let spec: CppTestSpec;
  try {
    spec = parseCppTestSpec(rawSpec);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { status: "error", exitCode: null, stdout: "", stderr: msg, stdoutTruncated: false, stderrTruncated: false, message: msg };
  }

  const isC = isCStandard(spec.standard);
  const compiler = detectCppCompiler(isC);
  const cppCompiler = detectCppCompiler(false);
  if (!compiler.available) {
    const msg = `No ${isC ? "C (gcc/clang)" : "C++ (g++/clang++)"} compiler found on PATH.`;
    return { status: "error", exitCode: null, stdout: "", stderr: msg, stdoutTruncated: false, stderrTruncated: false, message: msg };
  }

  const workspace = mkdtempSync(path.join(os.tmpdir(), "lh-cpp-"));
  try {
    const ext = isC ? "c" : "cpp";
    const answerFile = path.join(workspace, `answer.${ext}`);
    writeFileSync(answerFile, answer, "utf8");
    const entryFile = spec.harness ? path.join(workspace, `harness.${ext}`) : answerFile;
    if (spec.harness) writeFileSync(entryFile, spec.harness, "utf8");

    const binPath = path.join(workspace, process.platform === "win32" ? "prog.exe" : "prog");
    const linkFlags = isCStandard(spec.standard) && process.platform !== "win32" ? ["-lm"] : [];
    const compile = spawnSync(
      compiler.cmd,
      ["-O2", `-std=${spec.standard}`, "-Wall", "-Wno-unused-result", entryFile, "-o", binPath, ...linkFlags],
      { cwd: workspace, env, encoding: "utf8", timeout: COMPILE_TIMEOUT_MS, maxBuffer: OUTPUT_LIMIT * 2 },
    );
    if (compile.error) {
      const isTimeout = (compile.error as NodeJS.ErrnoException).code === "ETIMEDOUT";
      const msg = isTimeout ? `Compilation timed out (>${COMPILE_TIMEOUT_MS} ms).` : `Compiler failed to launch: ${compile.error.message}`;
      return { status: isTimeout ? "failed" : "error", exitCode: null, stdout: "", stderr: msg, stdoutTruncated: false, stderrTruncated: false, message: isTimeout ? "Compilation timed out" : msg };
    }
    if (compile.status !== 0) {
      const errOut = truncateText(compile.stderr || compile.stdout || "Compilation failed.");
      return { status: "failed", exitCode: compile.status ?? 1, stdout: "", stderr: errOut.value, stdoutTruncated: false, stderrTruncated: errOut.truncated, message: "Compilation failed" };
    }

    let genBin: string | undefined;
    if (spec.generator) {
      if (!cppCompiler.available) {
        const msg = "C++ compiler (g++ or clang++) is required to compile the test generator.";
        return { status: "error", exitCode: null, stdout: "", stderr: msg, stdoutTruncated: false, stderrTruncated: false, message: msg };
      }
      const genSrc = path.join(workspace, "gen.cpp");
      genBin = path.join(workspace, process.platform === "win32" ? "gen.exe" : "gen");
      writeFileSync(genSrc, spec.generator, "utf8");
      const gc = spawnSync(cppCompiler.cmd, ["-O2", "-std=c++17", genSrc, "-o", genBin], { cwd: workspace, env, encoding: "utf8", timeout: COMPILE_TIMEOUT_MS });
      if (gc.status !== 0) {
        return { status: "error", exitCode: null, stdout: "", stderr: gc.stderr || "Generator failed", stdoutTruncated: false, stderrTruncated: false, message: "Generator failed to compile" };
      }
    }

    let oracleBin: string | undefined;
    if (spec.oracle) {
      const oracleSrc = path.join(workspace, `oracle.${ext}`);
      oracleBin = path.join(workspace, process.platform === "win32" ? "oracle.exe" : "oracle");
      writeFileSync(oracleSrc, spec.oracle, "utf8");
      const oc = spawnSync(compiler.cmd, ["-O2", `-std=${spec.standard}`, oracleSrc, "-o", oracleBin, ...linkFlags], { cwd: workspace, env, encoding: "utf8", timeout: COMPILE_TIMEOUT_MS });
      if (oc.status !== 0) {
        return { status: "error", exitCode: null, stdout: "", stderr: oc.stderr || "Oracle failed", stdoutTruncated: false, stderrTruncated: false, message: "Oracle failed to compile" };
      }
    }

    const { cmd: runCmd, args: runArgs, memMode } = buildExecCommand(binPath, spec.memoryLimitMb);
    const reportLines: string[] = [];
    let passedCount = 0;

    for (const tc of spec.cases) {
      const label = tc.label ?? "case";
      let caseStdin = tc.stdin ?? "";
      let caseFileIn = tc.fileIn;
      if (tc.genArgs && genBin) {
        const gr = spawnSync(genBin, tc.genArgs, { cwd: workspace, env, encoding: "utf8", timeout: GENERATOR_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
        if (gr.status !== 0) { reportLines.push(`ERROR [${label}]: generator failed`); continue; }
        if (spec.inputFile) caseFileIn = gr.stdout;
        else caseStdin = gr.stdout;
      }
      if (spec.inputFile) writeFileSync(path.join(workspace, spec.inputFile), caseFileIn ?? caseStdin, "utf8");

      let expectedStdout = tc.expectedStdout;
      let expectedFileOut = tc.expectedFileOut;
      if (expectedStdout === undefined && expectedFileOut === undefined && oracleBin) {
        if (spec.outputFile) try { rmSync(path.join(workspace, spec.outputFile), { force: true }); } catch {}
        const orun = spawnSync(oracleBin, [], { cwd: workspace, env, input: caseStdin, encoding: "utf8", timeout: Math.max(spec.timeLimitMs * 2, 5000), maxBuffer: COMPARE_STDOUT_LIMIT });
        if (orun.status !== 0) { reportLines.push(`ERROR [${label}]: oracle failed`); continue; }
        if (spec.outputFile) {
          try {
            expectedFileOut = readFileSync(path.join(workspace, spec.outputFile), "utf8");
          } catch {
            reportLines.push(`ERROR [${label}]: reference oracle did not create "${spec.outputFile}"`);
            continue;
          }
        } else {
          expectedStdout = orun.stdout ?? "";
        }
        if (spec.inputFile) {
          writeFileSync(path.join(workspace, spec.inputFile), caseFileIn ?? caseStdin, "utf8");
        }
      }

      if (spec.outputFile) try { rmSync(path.join(workspace, spec.outputFile), { force: true }); } catch {}
      const start = Date.now();
      const run = spawnSync(runCmd, runArgs, { cwd: workspace, env, input: caseStdin, encoding: "utf8", timeout: spec.timeLimitMs, maxBuffer: COMPARE_STDOUT_LIMIT });
      const elapsedMs = Date.now() - start;
      const timedOut = (run.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT" || run.signal === "SIGTERM";
      if (timedOut) { reportLines.push(`FAIL [${label}] (${elapsedMs} ms): Time Limit Exceeded (>${spec.timeLimitMs} ms)`); continue; }
      if (run.signal || run.status !== 0) { reportLines.push(`FAIL [${label}] (${elapsedMs} ms): exited with ${run.signal ?? run.status}`); continue; }

      let ok = true;
      let checkedAny = false;
      if (expectedStdout !== undefined) {
        checkedAny = true;
        if (normalizeOutput(run.stdout ?? "") !== normalizeOutput(expectedStdout)) {
          ok = false;
          reportLines.push(`FAIL [${label}] (${elapsedMs} ms): stdout mismatch`);
        }
      }
      if (ok && spec.outputFile && expectedFileOut !== undefined) {
        checkedAny = true;
        try {
          const actual = normalizeOutput(readFileSync(path.join(workspace, spec.outputFile), "utf8"));
          if (actual !== normalizeOutput(expectedFileOut)) {
            ok = false;
            reportLines.push(`FAIL [${label}] (${elapsedMs} ms): ${spec.outputFile} mismatch`);
          }
        } catch {
          ok = false;
          reportLines.push(`FAIL [${label}] (${elapsedMs} ms): output file missing`);
        }
      }
      if (!checkedAny) { ok = false; reportLines.push(`FAIL [${label}] (${elapsedMs} ms): no expected output`); }
      if (ok) { passedCount++; reportLines.push(`PASS [${label}] (${elapsedMs} ms)`); }
    }

    const memLabel = memMode === "none" ? `${spec.memoryLimitMb}MB (unenforced on ${process.platform})` : `${spec.memoryLimitMb}MB`;
    const summary = `${passedCount}/${spec.cases.length} cases passed (limits: ${spec.timeLimitMs}ms, ${memLabel}, ${spec.standard})`;
    const out = truncateText([summary, ...reportLines].join("\n"));
    return {
      status: passedCount === spec.cases.length ? "passed" : "failed",
      exitCode: passedCount === spec.cases.length ? 0 : 1,
      stdout: out.value,
      stderr: "",
      stdoutTruncated: out.truncated,
      stderrTruncated: false,
    };
  } finally {
    try { rmSync(workspace, { recursive: true, force: true }); } catch {}
  }
}
