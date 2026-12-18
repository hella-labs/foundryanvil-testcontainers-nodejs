import {
  callerFile,
  detectSuiteFile,
  detectTestOutcome,
} from "../../../src/diagnostics/test-context";

describe("detectTestOutcome", () => {
  it("reads Jest's state in afterEach-like contexts (this test is running)", () => {
    expect(detectTestOutcome()).toEqual({
      name: "detectTestOutcome reads Jest's state in afterEach-like contexts (this test is running)",
      file: __filename,
      status: "passed", // no error recorded yet
      error: undefined,
      attempt: 1,
    });
  });

  it("reads Mocha's this.currentTest", () => {
    const error = new Error("boom");
    expect(
      detectTestOutcome({
        currentTest: {
          title: "fails",
          fullTitle: () => "suite fails",
          state: "failed",
          err: error,
          file: "/x/a.spec.js",
          currentRetry: () => 1,
        },
      }),
    ).toEqual({
      name: "suite fails",
      file: "/x/a.spec.js",
      status: "failed",
      error,
      attempt: 2,
    });
    expect(
      detectTestOutcome({ currentTest: { title: "t", state: "passed" } }),
    ).toMatchObject({
      name: "t",
      status: "passed",
      attempt: 1,
    });
    expect(detectTestOutcome({ currentTest: { title: "t" } }).status).toBe(
      "unknown",
    );
  });

  it("reads Vitest's hook context", () => {
    const error = new Error("boom");
    const file = { name: "a.test.ts", filepath: "/x/a.test.ts" };
    const suite = { name: "vault", suite: file };
    expect(
      detectTestOutcome(undefined, {
        task: {
          name: "fails",
          suite,
          file,
          result: { state: "fail", errors: [error], retryCount: 1 },
        },
      }),
    ).toEqual({
      name: "vault > fails",
      file: "/x/a.test.ts",
      status: "failed",
      error,
      attempt: 2,
    });
    expect(
      detectTestOutcome(undefined, {
        task: { name: "ok", result: { state: "pass" } },
      }),
    ).toMatchObject({ name: "ok", status: "passed", attempt: 1 });
    expect(
      detectTestOutcome(undefined, { task: { name: "running" } }).status,
    ).toBe("unknown");
  });

  it("reports unknown when Jest's circus state is missing", () => {
    const globals = globalThis as unknown as Record<symbol, unknown>;
    const symbol = Object.getOwnPropertySymbols(globalThis).find(
      (s) => s.description === "JEST_STATE_SYMBOL",
    )!;
    const state = globals[symbol];
    try {
      delete globals[symbol];
      expect(detectTestOutcome().status).toBe("unknown");
    } finally {
      globals[symbol] = state;
    }
    expect(detectTestOutcome().status).toBe("passed"); // found again
  });

  it("reports unknown without a framework, and unwraps circus error pairs", () => {
    const globals = globalThis as unknown as Record<string | symbol, unknown>;
    const symbol = Object.getOwnPropertySymbols(globalThis).find(
      (s) => s.description === "JEST_STATE_SYMBOL",
    )!;
    const state = globals[symbol] as { currentlyRunningTest: unknown };
    const running = state.currentlyRunningTest;
    const error = new Error("first");
    try {
      state.currentlyRunningTest = {
        name: "x",
        errors: [[error, new Error("async")]],
      };
      expect(detectTestOutcome()).toMatchObject({
        status: "failed",
        error,
        attempt: 1,
      });
      state.currentlyRunningTest = {
        name: "x",
        errors: [error],
        invocations: 3,
      };
      expect(detectTestOutcome()).toMatchObject({
        status: "failed",
        error,
        attempt: 3,
      });
      state.currentlyRunningTest = null;
      expect(detectTestOutcome().status).toBe("unknown");
      const expectGlobal = globals.expect;
      let outcome: unknown;
      try {
        globals.expect = {
          getState: () => {
            throw new Error("no state");
          },
        };
        outcome = detectTestOutcome();
      } finally {
        globals.expect = expectGlobal;
      }
      expect(outcome).toEqual({
        name: undefined,
        file: undefined,
        status: "unknown",
      });
    } finally {
      state.currentlyRunningTest = running;
    }
  });
});

describe("detectSuiteFile", () => {
  it("reads Mocha, Vitest and Jest", () => {
    expect(detectSuiteFile({ test: { file: "/m.spec.js" } })).toBe(
      "/m.spec.js",
    );
    expect(detectSuiteFile({ test: { parent: { file: "/p.spec.js" } } })).toBe(
      "/p.spec.js",
    );
    expect(detectSuiteFile(undefined, { filepath: "/v.test.ts" })).toBe(
      "/v.test.ts",
    );
    expect(
      detectSuiteFile(undefined, { file: { filepath: "/w.test.ts" } }),
    ).toBe("/w.test.ts");
    expect(detectSuiteFile()).toBe(__filename);
  });
});

describe("callerFile", () => {
  it("skips the library's own frames", () => {
    const stack = [
      "Error",
      "    at callerFile (/lib/dist/index.cjs:10:5)",
      "    at useAnvil (/lib/dist/index.cjs:20:5)",
      "    at Object.<anonymous> (/project/test/vault.test.ts:7:15)",
    ].join("\n");
    expect(callerFile(2, stack)).toBe("/project/test/vault.test.ts");
    const sources = [
      "Error",
      "    at callerFile (/lib/src/diagnostics/test-context.ts:10:5)",
      "    at useAnvil (/lib/src/client/use-anvil.ts:20:5)",
      "    at node:internal/modules:1:1",
      "    at file:///project/test/vault.test.mjs:3:1",
    ].join("\n");
    expect(callerFile(2, sources)).toBe("/project/test/vault.test.mjs");
    expect(
      callerFile(
        2,
        "Error\n    at C:\\lib\\x.js:1:1\n    at C:\\lib\\x.js:2:2\n    at C:\\p\\t.test.js:3:3",
      ),
    ).toBe("C:\\p\\t.test.js");
    expect(callerFile(2, "Error\n    at native")).toBeUndefined();
    expect(callerFile(1)).toBe(__filename); // called directly: one library frame
  });
});
