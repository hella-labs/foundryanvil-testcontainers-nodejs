/**
 * Diagnostics settings are plain, validated options: configure and check
 * them without Docker, share presets, and override them from CI.
 */
import * as path from "node:path";
import {
  AnvilConfigurationError,
  AnvilContainer,
  AnvilOptions,
  DIAGNOSTICS_ENV,
  DiagnosticsOptions,
} from "@hellaweb3/foundryanvil-testcontainers-nodejs";
import { exampleToken } from "../../src";

describe("diagnostics settings", () => {
  it("configures artifacts, profiling, budgets and reports", () => {
    // #region diagnostics-options
    const diagnostics = new DiagnosticsOptions()
      .withOutputDir("test-results/anvil") // default: anvil-diagnostics/
      .withVerbosity("debug") // + opcode traces, call params, full log, state dump
      .withArtifacts("on-failure") // or "always" / "never"
      .withLogLines(5_000) // node log lines in artifacts (default by verbosity)
      .withStateDump(false) // skip the (large) state dump of debug
      .withGasProfiling({
        opcodes: "auto", // when anvil runs with --steps-tracing
        maxTracedTransactions: 10, // per test
        minOpcodeShare: 0.1, // list opcodes above 10 % of the execution gas
      })
      .withRpcProfiling({ recordParams: true, maxRecordedCalls: 1_000 })
      .withThresholds(
        {
          gasPerTest: 2_000_000,
          gasPerTransaction: 500_000,
          rpcCallsPerTest: 300,
          duplicateRpcCallsPerTest: 50,
          rpcCallsPerMethod: { eth_call: 100 },
          gasPerSuite: 50_000_000,
          rpcCallsPerSuite: 5_000,
        },
        "warn", // or "fail": THRESHOLD_EXCEEDED fails the test / suite
      )
      .withReports("json", "text")
      .withConsole("summary") // a line per test; "failures" (default), "silent"
      .withGithubActions("auto") // annotations + job summary when on GitHub
      .withAbis(exampleToken.abi);

    const container = new AnvilContainer().withDiagnostics(diagnostics);
    expect(container.diagnosticsOptions).toBe(diagnostics);
    expect(diagnostics.build(undefined, {})).toMatchObject({
      outputDir: path.resolve("test-results/anvil"),
      verbosity: "debug",
      logLines: 5_000,
      stateDump: false,
      gas: { opcodes: "auto", maxTracedTransactions: 10 },
      thresholds: { gasPerTest: 2_000_000 },
    });
    // #endregion diagnostics-options
  });

  it("lets CI override the code with environment variables", () => {
    // #region ci-overrides
    const env = {
      [DIAGNOSTICS_ENV.verbosity]: "debug", // ANVIL_DIAGNOSTICS_VERBOSITY
      [DIAGNOSTICS_ENV.outputDir]: "/tmp/anvil-diagnostics", // ANVIL_DIAGNOSTICS_DIR
      [DIAGNOSTICS_ENV.artifacts]: "always", // ANVIL_DIAGNOSTICS_ARTIFACTS
      GITHUB_ACTIONS: "true", // set by GitHub: annotations and job summary
    };
    const configuration = new DiagnosticsOptions()
      .withVerbosity("minimal")
      .build(undefined, env); // start() reads process.env
    expect(configuration).toMatchObject({
      verbosity: "debug",
      outputDir: "/tmp/anvil-diagnostics",
      artifacts: "always",
      githubActions: true,
    });
    expect(
      new DiagnosticsOptions().build(undefined, { ANVIL_DIAGNOSTICS: "off" })
        .enabled,
    ).toBe(false);
    // #endregion ci-overrides
  });

  it("shares presets and turns diagnostics off", () => {
    // #region presets-and-off
    const ci = new DiagnosticsOptions().withVerbosity("debug");
    const strict = ci.clone().withThresholds({ gasPerTest: 500_000 }, "fail");
    expect(ci.build(undefined, {}).thresholds).toEqual({}); // untouched

    const quiet = new AnvilContainer().withDiagnostics(false); // nothing recorded
    expect(quiet.diagnosticsOptions.build(undefined, {}).enabled).toBe(false);
    expect(strict.clone().disable().enable().build(undefined, {}).enabled).toBe(
      true,
    );
    // #endregion presets-and-off
  });

  it("catches misconfiguration before start", () => {
    // #region diagnostics-validation
    // Opcode gas needs anvil's --steps-tracing: checked by prepare() / start().
    const container = new AnvilContainer().withDiagnostics((d) =>
      d.withGasProfiling({ opcodes: true }),
    );
    expect(() => container.prepare()).toThrow(AnvilConfigurationError);
    expect(() => container.prepare()).toThrow(/evm\.withStepsTracing\(\)/);
    expect(() =>
      new AnvilContainer(new AnvilOptions().evm.withStepsTracing())
        .withDiagnostics((d) => d.withGasProfiling({ opcodes: true }))
        .prepare(),
    ).not.toThrow();

    // Values are validated as you set them:
    expect(() =>
      new DiagnosticsOptions().withThresholds({ gasPerTset: 1 } as never),
    ).toThrow(/unknown threshold "gasPerTset"/);
    // #endregion diagnostics-validation
  });
});
