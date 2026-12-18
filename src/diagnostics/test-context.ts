/**
 * Reads the current test's name, file and outcome from the test framework
 * inside an `afterEach` hook: Jest (circus state), Vitest (the hook's
 * context argument) and Mocha (`this.currentTest`). Anything else reports
 * `unknown`; pass the outcome to `endTest()` yourself then.
 */
import type { TestStatus } from "./types";

/** What `endTest()` knows about the test that just ran; detected when omitted. */
export interface TestOutcome {
  /** Test name, e.g. `vault > rejects early withdrawals`. */
  readonly name?: string;
  /** Test file. */
  readonly file?: string;
  /** `failed` writes failure artifacts. */
  readonly status?: TestStatus;
  /** The test's error. */
  readonly error?: unknown;
  /** Retry attempt, from 1. */
  readonly attempt?: number;
}

interface JestTest {
  name?: string;
  errors?: unknown[];
  invocations?: number;
}

let jestSymbol: symbol | undefined;

function jestState(): { currentlyRunningTest?: JestTest | null } | undefined {
  const globals = globalThis as Record<symbol, unknown>;
  // jest-circus keeps its state under an unregistered symbol: find it once.
  if (!jestSymbol || !(jestSymbol in globals)) {
    jestSymbol = Object.getOwnPropertySymbols(globalThis).find(
      (candidate) => candidate.description === "JEST_STATE_SYMBOL",
    );
  }
  return jestSymbol
    ? (globals[jestSymbol] as { currentlyRunningTest?: JestTest | null })
    : undefined;
}

function expectState(): { currentTestName?: string; testPath?: string } {
  const expect = (globalThis as { expect?: { getState?: () => unknown } })
    .expect;
  try {
    return expect?.getState?.() ?? {};
  } catch {
    return {};
  }
}

interface VitestTask {
  name?: string;
  type?: string;
  suite?: VitestTask;
  filepath?: string;
  file?: { filepath?: string };
  result?: { state?: string; errors?: unknown[]; retryCount?: number };
}

function vitestName(task: VitestTask): string {
  const names: string[] = [];
  for (let node: VitestTask | undefined = task; node; node = node.suite) {
    if (node.filepath === undefined && node.name) names.unshift(node.name);
  }
  return names.join(" > ");
}

interface MochaTest {
  title?: string;
  state?: string;
  err?: unknown;
  file?: string;
  fullTitle?: () => string;
  currentRetry?: () => number;
  parent?: { file?: string };
}

function mochaOutcome(mocha: MochaTest & { title: string }): TestOutcome {
  let status: TestStatus = "unknown";
  if (mocha.state === "failed" || mocha.state === "passed")
    status = mocha.state;
  return {
    name:
      typeof mocha.fullTitle === "function" ? mocha.fullTitle() : mocha.title,
    file: mocha.file,
    status,
    error: mocha.err,
    attempt: (mocha.currentRetry?.() ?? 0) + 1,
  };
}

function vitestOutcome(task: VitestTask): TestOutcome {
  const state = task.result?.state;
  const failed = state === "fail" || (task.result?.errors?.length ?? 0) > 0;
  let status: TestStatus = "unknown";
  if (failed) status = "failed";
  else if (state === "pass") status = "passed";
  return {
    name: vitestName(task),
    file: task.file?.filepath,
    status,
    error: task.result?.errors?.[0],
    attempt: (task.result?.retryCount ?? 0) + 1,
  };
}

function jestOutcome(): TestOutcome {
  const jest = jestState()?.currentlyRunningTest;
  const { currentTestName, testPath } = expectState();
  if (jest && Array.isArray(jest.errors)) {
    const [first] = jest.errors;
    return {
      name: currentTestName ?? jest.name,
      file: testPath,
      status: jest.errors.length > 0 ? "failed" : "passed",
      // circus stores [error, asyncError] pairs.
      error: Array.isArray(first) ? (first as unknown[])[0] : first,
      attempt: jest.invocations ?? 1,
    };
  }
  return { name: currentTestName, file: testPath, status: "unknown" };
}

/** @internal The outcome of the test whose `afterEach` is running. */
export function detectTestOutcome(
  thisArg?: unknown,
  hookArg?: unknown,
): TestOutcome {
  const mocha = (thisArg as { currentTest?: MochaTest } | undefined)
    ?.currentTest;
  if (mocha && typeof mocha === "object" && typeof mocha.title === "string") {
    return mochaOutcome(mocha as MochaTest & { title: string });
  }
  const task = (hookArg as { task?: VitestTask } | undefined)?.task;
  if (task && typeof task === "object" && typeof task.name === "string") {
    return vitestOutcome(task);
  }
  return jestOutcome();
}

/** @internal The running test file, from the framework or a hook's context. */
export function detectSuiteFile(
  thisArg?: unknown,
  hookArg?: unknown,
): string | undefined {
  const mocha = thisArg as
    { test?: { file?: string; parent?: { file?: string } } } | undefined;
  const fromMocha = mocha?.test?.file ?? mocha?.test?.parent?.file;
  if (typeof fromMocha === "string") return fromMocha;
  const vitest = hookArg as
    { file?: { filepath?: string }; filepath?: string } | undefined;
  const fromVitest = vitest?.filepath ?? vitest?.file?.filepath;
  if (typeof fromVitest === "string") return fromVitest;
  return expectState().testPath;
}

/** File paths of a stack trace's frames, top first. */
function stackFiles(stack: string): string[] {
  return (
    stack
      .split("\n")
      .slice(1)
      // "at fn (/path/file.ts:1:2)" or "at /path/file.ts:1:2"; not "at node:internal/…".
      .map((line) =>
        /(?:\(|\bat )((?:file:\/\/)?(?:\/|[A-Za-z]:\\)[^():]+):\d+:\d+\)?\s*$/.exec(
          line,
        ),
      )
      .filter((match): match is RegExpExecArray => match !== null)
      .map((match) => match[1].replace(/^file:\/\//, ""))
  );
}

/**
 * @internal The file that called into the library: the first stack frame
 * outside the files of the top `libraryFrames` frames (this function and its
 * library callers). Works for sources, bundles and linked packages alike.
 */
export function callerFile(
  libraryFrames = 2,
  stack = new Error().stack ?? "",
): string | undefined {
  const files = stackFiles(stack);
  const library = new Set(files.slice(0, libraryFrames));
  return files.find((file) => !library.has(file) && !file.startsWith("node:"));
}
