import test from "node:test";
import assert from "node:assert/strict";
import { CPP_RUNNER_PROGRAM, detectCppCompiler, parseCppTestSpec, runCppTestsAsync, runCppTestsSync } from "../src/cpp-runner.ts";
import { verifyModelSolutionAsync, verifyModelSolutionSync } from "../src/runner.ts";

test("parseCppTestSpec validates schema, defaults, clamping, and safe filenames", () => {
  const spec = parseCppTestSpec(JSON.stringify({
    standard: "c++17",
    timeLimitMs: 1000,
    memoryLimitMb: 64,
    inputFile: "bac.txt",
    cases: [{ label: "sample", fileIn: "1 2 3\n", expectedStdout: "6" }],
  }));
  assert.equal(spec.standard, "c++17");
  assert.equal(spec.timeLimitMs, 1000);
  assert.equal(spec.memoryLimitMb, 64);
  assert.equal(spec.inputFile, "bac.txt");
  assert.equal(spec.cases.length, 1);

  assert.throws(() => parseCppTestSpec(JSON.stringify({ inputFile: "../etc/passwd", cases: [{ stdin: "", expectedStdout: "1" }] })));
  assert.throws(() => parseCppTestSpec(JSON.stringify({ cases: [{ stdin: "1" }] })), /expectedStdout, expectedFileOut/);
  assert.throws(() => parseCppTestSpec(JSON.stringify({ cases: [{ stdin: "1", expectedFileOut: "2" }] })), /outputFile/);
  assert.throws(() => parseCppTestSpec("not json"));
  assert.throws(() => parseCppTestSpec(JSON.stringify({ cases: [] })));
});

const compilerAvailable = detectCppCompiler().available;

test("cpp-runner compiles and runs bac.txt file I/O, subprogram harness, TLE, and pose-time verification", { skip: !compilerAvailable }, () => {
  // 1. bac.txt streaming problem (Subiectul III.3 style)
  const bacSpec = JSON.stringify({
    standard: "c++17",
    timeLimitMs: 1500,
    memoryLimitMb: 128,
    inputFile: "bac.txt",
    cases: [
      { label: "sample", fileIn: "10 20 30\n", expectedStdout: "60" },
      { label: "single", fileIn: "42\n", expectedStdout: "42" },
    ],
  });
  const goodCpp = `#include <fstream>
#include <iostream>
using namespace std;
int main() {
  ifstream fin("bac.txt");
  long long x, s = 0;
  while (fin >> x) s += x;
  cout << s << "\\n";
  return 0;
}`;
  const res = runCppTestsSync({ answer: goodCpp, rawSpec: bacSpec, env: process.env });
  assert.equal(res.status, "passed", res.stdout + "\n" + res.stderr);
  assert.match(res.stdout, /2\/2 cases passed/);

  // 2. Subprogram harness (Subiectul III.1 style)
  const subprogramSpec = JSON.stringify({
    standard: "c++17",
    timeLimitMs: 1000,
    harness: `#include <iostream>
#include "answer.cpp"
int main() {
  int n, r = 0;
  std::cin >> n;
  dublu(n, r);
  std::cout << r << "\\n";
  return 0;
}`,
    cases: [{ label: "basic", stdin: "21\n", expectedStdout: "42" }],
  });
  const subRes = runCppTestsSync({
    answer: `void dublu(int n, int &r) { r = n * 2; }`,
    rawSpec: subprogramSpec,
    env: process.env,
  });
  assert.equal(subRes.status, "passed", subRes.stdout + "\n" + subRes.stderr);

  // 3. TLE detection on infinite loop
  const tleSpec = JSON.stringify({
    standard: "c++17",
    timeLimitMs: 150,
    cases: [{ label: "tle", stdin: "", expectedStdout: "ok" }],
  });
  const tleRes = runCppTestsSync({
    answer: `int main() { while (true) {} return 0; }`,
    rawSpec: tleSpec,
    env: process.env,
  });
  assert.equal(tleRes.status, "failed");
  assert.match(tleRes.stdout, /Time Limit Exceeded/);

  // 4. Pose-time modelSolution verification catches buggy AI C++ solutions
  const verifyOk = verifyModelSolutionSync("```cpp\n" + goodCpp + "\n```", {
    program: CPP_RUNNER_PROGRAM,
    args: [],
    code: bacSpec,
  });
  assert.equal(verifyOk, undefined);

  const verifyBad = verifyModelSolutionSync("```cpp\n#include <iostream>\nint main(){ std::cout << 999; }\n```", {
    program: CPP_RUNNER_PROGRAM,
    args: [],
    code: bacSpec,
  });
  assert.ok(Array.isArray(verifyBad) && verifyBad.length > 0 && /failed pose-time verification/i.test(verifyBad[0]!));
});

test("cpp-runner supports async execution, AbortSignal, C11, and programmatic generator + oracle stress tests", { skip: !compilerAvailable }, async () => {
  // 1. Large Bac Subiectul III.3 streaming stress test via generator + oracle (n = 100_000)
  const stressSpec = JSON.stringify({
    standard: "c++17",
    timeLimitMs: 1000,
    memoryLimitMb: 64,
    inputFile: "bac.txt",
    generator: `#include <iostream>
#include <cstdlib>
int main(int argc, char** argv) {
  int n = argc > 1 ? std::atoi(argv[1]) : 1000;
  for (int i = 1; i <= n; ++i) std::cout << (i % 97) << (i == n ? '\\n' : ' ');
  return 0;
}`,
    oracle: `#include <fstream>
#include <iostream>
int main() {
  std::ifstream fin("bac.txt");
  long long x, mx = -1, cnt = 0;
  while (fin >> x) {
    if (x > mx) { mx = x; cnt = 1; }
    else if (x == mx) { ++cnt; }
  }
  std::cout << mx << ' ' << cnt << '\\n';
  return 0;
}`,
    cases: [
      { label: "small", genArgs: ["200"] },
      { label: "stress-100k", genArgs: ["100000"] },
    ],
  });

  const linearSolution = `#include <fstream>
#include <iostream>
using namespace std;
int main() {
  ifstream fin("bac.txt");
  long long x, mx = -1, cnt = 0;
  while (fin >> x) {
    if (x > mx) { mx = x; cnt = 1; }
    else if (x == mx) ++cnt;
  }
  cout << mx << ' ' << cnt << '\\n';
  return 0;
}`;
  const passRes = await runCppTestsAsync({ answer: linearSolution, rawSpec: stressSpec, env: process.env });
  assert.equal(passRes.status, "passed", passRes.stdout + "\n" + passRes.stderr);
  assert.match(passRes.stdout, /2\/2 cases passed/);

  // 2. AbortSignal cancels long-running C++ process promptly
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 120);
  const abortSpec = JSON.stringify({
    standard: "c++17",
    timeLimitMs: 5000,
    cases: [{ label: "hang", stdin: "", expectedStdout: "ok" }],
  });
  await assert.rejects(
    () => runCppTestsAsync({
      answer: `int main() { while (true) {} }`,
      rawSpec: abortSpec,
      env: process.env,
      signal: ac.signal,
    }),
    (err: unknown) => err instanceof Error && err.name === "AbortError",
  );

  // 3. C11 standard compiles with C compiler and links -lm (<math.h>)
  const c11Spec = JSON.stringify({
    standard: "c11",
    timeLimitMs: 1000,
    cases: [{ label: "c11-math", stdin: "81\n", expectedStdout: "9" }],
  });
  const c11Res = await runCppTestsAsync({
    answer: `#include <stdio.h>
#include <math.h>
int main(void) { double n; if (scanf("%lf", &n) == 1) printf("%.0f\\n", sqrt(n)); return 0; }`,
    rawSpec: c11Spec,
    env: process.env,
  });
  assert.equal(c11Res.status, "passed", c11Res.stdout + "\n" + c11Res.stderr);

  // 4. Non-blocking async pose-time modelSolution verification
  const asyncOk = await verifyModelSolutionAsync("```cpp\n" + linearSolution + "\n```", {
    program: CPP_RUNNER_PROGRAM,
    args: [],
    code: stressSpec,
  });
  assert.equal(asyncOk, undefined);

  const asyncBad = await verifyModelSolutionAsync("```cpp\n#include <iostream>\nint main(){ std::cout << \"0 0\\n\"; }\n```", {
    program: CPP_RUNNER_PROGRAM,
    args: [],
    code: stressSpec,
  });
  assert.ok(Array.isArray(asyncBad) && asyncBad.length > 0 && /failed pose-time verification/i.test(asyncBad[0]!));

  // Unfenced modelSolution must be rejected rather than silently skipped
  const asyncUnfenced = await verifyModelSolutionAsync("Just prose without a fenced C++ code block.", {
    program: CPP_RUNNER_PROGRAM,
    args: [],
    code: stressSpec,
  });
  assert.ok(Array.isArray(asyncUnfenced) && asyncUnfenced.length > 0 && /fenced code block/i.test(asyncUnfenced[0]!));

  // 5. Linux memory limit enforcement: valid O(1) fstream+iostream passes at 16MB, while 40MB O(n) array hits MLE
  if (process.platform === "linux") {
    const o1Spec = JSON.stringify({
      standard: "c++17",
      timeLimitMs: 1000,
      memoryLimitMb: 16,
      inputFile: "bac.txt",
      cases: [{ label: "o1-16mb", fileIn: "10 20 12\n", expectedStdout: "42" }],
    });
    const o1Res = await runCppTestsAsync({
      answer: `#include <fstream>\n#include <iostream>\nint main(){ std::ifstream fin("bac.txt"); long long x, s = 0; while (fin >> x) s += x; std::cout << s << "\\n"; return 0; }`,
      rawSpec: o1Spec,
      env: process.env,
    });
    assert.equal(o1Res.status, "passed", o1Res.stdout + "\n" + o1Res.stderr);

    const mleSpec = JSON.stringify({
      standard: "c++17",
      timeLimitMs: 1000,
      memoryLimitMb: 16,
      cases: [{ label: "mle", stdin: "", expectedStdout: "0" }],
    });
    const mleRes = await runCppTestsAsync({
      answer: `#include <iostream>\nint v[10000000];\nint main(){ v[0]=1; std::cout << v[9999999] << "\\n"; return 0; }`,
      rawSpec: mleSpec,
      env: process.env,
    });
    assert.equal(mleRes.status, "failed");
    assert.match(mleRes.stdout, /MLE|signal/i);
  }

  // 6. Large >128 KiB stdout comparison detects divergence past 128 KiB (no silent truncation)
  const bigOutSpec = JSON.stringify({
    standard: "c++17",
    timeLimitMs: 1500,
    oracle: `#include <iostream>
int main(){ for(int i=0;i<30000;++i) std::cout << "12345\\n"; return 0; }`,
    cases: [{ label: "big-stdout", stdin: "" }],
  });
  const bigWrong = await runCppTestsAsync({
    answer: `#include <iostream>
int main(){ for(int i=0;i<29999;++i) std::cout << "12345\\n"; std::cout << "99999\\n"; return 0; }`,
    rawSpec: bigOutSpec,
    env: process.env,
  });
  assert.equal(bigWrong.status, "failed", "divergence past 128 KiB must fail, not silently pass");
});
