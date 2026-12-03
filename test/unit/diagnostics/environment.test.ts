import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { AnvilSuiteReport } from "../../../src";
import {
  annotation,
  appendStepSummary,
  runMetadata,
  stepSummary,
} from "../../../src/diagnostics/environment";

describe("runMetadata", () => {
  it("identifies a GitHub Actions run, its link, commit and ref", () => {
    expect(
      runMetadata({
        GITHUB_ACTIONS: "true",
        GITHUB_RUN_ID: "42",
        GITHUB_RUN_ATTEMPT: "2",
        GITHUB_SERVER_URL: "https://github.com",
        GITHUB_REPOSITORY: "o/r",
        GITHUB_SHA: "abc",
        GITHUB_REF_NAME: "main",
        GITHUB_HEAD_REF: "feature",
        JEST_WORKER_ID: "3",
      }),
    ).toEqual({
      id: "42-2",
      environment: "github-actions",
      url: "https://github.com/o/r/actions/runs/42/attempts/2",
      commit: "abc",
      ref: "feature",
      worker: "3",
      pid: process.pid,
      node: process.version,
    });
  });

  it("prefers ANVIL_DIAGNOSTICS_RUN_ID and falls back to a local id", () => {
    expect(
      runMetadata({ ANVIL_DIAGNOSTICS_RUN_ID: "nightly-7", CI: "1" }),
    ).toMatchObject({
      id: "nightly-7",
      environment: "ci",
    });
    const local = runMetadata({ VITEST_POOL_ID: "2", GITHUB_REF_NAME: "dev" });
    expect(local.id).toMatch(/^local-\d{4}-\d\d-\d\dT/);
    expect(local).toMatchObject({
      environment: "local",
      worker: "2",
      ref: "dev",
    });
    expect(local.url).toBeUndefined();
    expect(runMetadata({ GITHUB_ACTIONS: "true" }).id).toMatch(/^local-/);
  });
});

describe("GitHub Actions output", () => {
  it("escapes workflow command data and properties", () => {
    expect(
      annotation("error", "50% done\r\nnext", {
        title: "a: b, c",
        file: "test/x.ts",
      }),
    ).toBe("::error file=test/x.ts,title=a%3A b%2C c::50%25 done%0D%0Anext\n");
    expect(annotation("warning", "plain")).toBe("::warning::plain\n");
    expect(annotation("notice", "m", { title: undefined, file: "" })).toBe(
      "::notice::m\n",
    );
  });

  const report = {
    suite: "test/a|b.test.ts",
    tests: { total: 2, passed: 1, failed: 1, unknown: 0 },
    gas: { total: 1234567, transactions: 3, reverted: 1 },
    rpc: { total: 89, duplicateCalls: 2 },
    testReports: [
      { name: "ok", status: "passed", gas: 1000, transactions: 1, rpcCalls: 9 },
      {
        name: "bad\nname",
        status: "failed",
        gas: 2000,
        transactions: 2,
        rpcCalls: 80,
        artifactsDir: "d/x",
      },
      { name: "?", status: "unknown", gas: 0, transactions: 0, rpcCalls: 0 },
    ],
    warnings: [{ message: "over | budget" }],
  } as unknown as AnvilSuiteReport;

  it("summarises a suite as markdown", () => {
    const markdown = stepSummary(report);
    expect(markdown).toContain(
      "### ❌ Anvil diagnostics · `test/a\\|b.test.ts`",
    );
    expect(markdown).toContain(
      "1 passed · 1 failed · 0 unknown — gas **1,234,567** (3 tx, 1 reverted) — JSON-RPC **89** calls (2 duplicate)",
    );
    expect(markdown).toContain("| ❌ | bad name | 2,000 | 2 | 80 | `d/x` |");
    expect(markdown).toContain("| ✅ | ok | 1,000 | 1 | 9 |  |");
    expect(markdown).toContain("| ❔ | ? |");
    expect(markdown).toContain("- ⚠️ over \\| budget");
    const green = stepSummary({
      ...report,
      tests: { ...report.tests, failed: 0 },
      warnings: [],
    });
    expect(green).toContain("### ✅");
    expect(green).not.toContain("⚠️");
  });

  it("appends the summary to GITHUB_STEP_SUMMARY, best effort", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "anvil-summary-"));
    const file = path.join(dir, "summary.md");
    appendStepSummary("one\n", { GITHUB_STEP_SUMMARY: file });
    appendStepSummary("two\n", { GITHUB_STEP_SUMMARY: file });
    expect(fs.readFileSync(file, "utf8")).toBe("one\ntwo\n");
    expect(() => appendStepSummary("x", {})).not.toThrow();
    expect(() =>
      appendStepSummary("x", { GITHUB_STEP_SUMMARY: dir }),
    ).not.toThrow(); // a directory
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
