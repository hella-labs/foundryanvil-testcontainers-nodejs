import * as path from "node:path";
import { parseAbi } from "viem";
import {
  AnvilConfigurationError,
  AnvilOptions,
  DEFAULT_DIAGNOSTICS_DIR,
  DIAGNOSTICS_ENV,
  DiagnosticsOptions,
} from "../../../src";
import { thrownBy } from "../../helpers/errors";

const NO_ENV: NodeJS.ProcessEnv = {};
const build = (options: DiagnosticsOptions, env: NodeJS.ProcessEnv = NO_ENV) =>
  options.build(undefined, env);

describe("DiagnosticsOptions", () => {
  it("has useful defaults: on, standard verbosity, artifacts on failure", () => {
    expect(build(new DiagnosticsOptions())).toEqual({
      enabled: true,
      outputDir: path.resolve(DEFAULT_DIAGNOSTICS_DIR),
      verbosity: "standard",
      artifacts: "on-failure",
      logLines: 1_000,
      gas: { opcodes: "auto", maxTracedTransactions: 20, minOpcodeShare: 0.05 },
      rpc: { recordParams: false, maxRecordedCalls: 500 },
      thresholds: {},
      thresholdAction: "warn",
      reports: [],
      console: "failures",
      githubActions: false,
      stateDump: false,
      abis: [],
    });
  });

  it("derives log lines, call params and the state dump from the verbosity", () => {
    expect(
      build(new DiagnosticsOptions().withVerbosity("minimal")),
    ).toMatchObject({
      logLines: 100,
      stateDump: false,
      rpc: { recordParams: false },
    });
    const debug = build(new DiagnosticsOptions().withVerbosity("debug"));
    expect(debug.logLines).toBeUndefined(); // the whole log
    expect(debug).toMatchObject({
      stateDump: true,
      rpc: { recordParams: true },
    });
    // Explicit settings win over the verbosity.
    expect(
      build(
        new DiagnosticsOptions()
          .withVerbosity("debug")
          .withLogLines(10)
          .withStateDump(false)
          .withRpcProfiling({ recordParams: false, maxRecordedCalls: 3 }),
      ),
    ).toMatchObject({
      logLines: 10,
      stateDump: false,
      rpc: { recordParams: false, maxRecordedCalls: 3 },
    });
    expect(
      build(new DiagnosticsOptions().withLogLines("all")).logLines,
    ).toBeUndefined();
    expect(build(new DiagnosticsOptions().withStateDump()).stateDump).toBe(
      true,
    );
  });

  it("configures every setting fluently", () => {
    const abi = parseAbi(["error Nope()"]);
    const configuration = build(
      new DiagnosticsOptions()
        .withOutputDir("out/diag")
        .withArtifacts("always")
        .withGasProfiling({
          opcodes: false,
          maxTracedTransactions: 5,
          minOpcodeShare: 0.2,
        })
        .withReports("json", "text", "json")
        .withConsole("summary")
        .withGithubActions("on")
        .withAbis(abi),
    );
    expect(configuration).toMatchObject({
      outputDir: path.resolve("out/diag"),
      artifacts: "always",
      gas: { opcodes: false, maxTracedTransactions: 5, minOpcodeShare: 0.2 },
      reports: ["json", "text"],
      console: "summary",
      githubActions: true,
      abis: [abi],
    });
    expect(Object.isFrozen(configuration)).toBe(true);
  });

  it("turns profiling and diagnostics off", () => {
    const off = build(
      new DiagnosticsOptions().withGasProfiling(false).withRpcProfiling(false),
    );
    expect(off.gas).toBe(false);
    expect(off.rpc).toBe(false);
    expect(build(new DiagnosticsOptions().disable()).enabled).toBe(false);
    expect(build(new DiagnosticsOptions().disable().enable()).enabled).toBe(
      true,
    );
    expect(
      build(new DiagnosticsOptions().withGasProfiling()).gas,
    ).toMatchObject({
      opcodes: "auto",
    });
    expect(
      build(new DiagnosticsOptions().withRpcProfiling()).rpc,
    ).toMatchObject({
      maxRecordedCalls: 500,
    });
  });

  it("merges thresholds and keeps the action unless given", () => {
    const options = new DiagnosticsOptions()
      .withThresholds(
        { gasPerTest: 1, rpcCallsPerMethod: { eth_call: 2 } },
        "fail",
      )
      .withThresholds({
        rpcCallsPerTest: 3,
        rpcCallsPerMethod: { eth_getLogs: 4 },
      });
    expect(build(options)).toMatchObject({
      thresholds: {
        gasPerTest: 1,
        rpcCallsPerTest: 3,
        rpcCallsPerMethod: { eth_call: 2, eth_getLogs: 4 },
      },
      thresholdAction: "fail",
    });
    expect(build(options.withThresholds({}, "warn")).thresholdAction).toBe(
      "warn",
    );
  });

  it("resolves GitHub Actions output from the environment in auto mode", () => {
    const github = { GITHUB_ACTIONS: "true" };
    expect(build(new DiagnosticsOptions(), github).githubActions).toBe(true);
    expect(
      build(new DiagnosticsOptions().withGithubActions("off"), github)
        .githubActions,
    ).toBe(false);
  });

  it("lets the environment override the code", () => {
    const env = {
      [DIAGNOSTICS_ENV.outputDir]: "/tmp/ci-diagnostics",
      [DIAGNOSTICS_ENV.verbosity]: "debug",
      [DIAGNOSTICS_ENV.artifacts]: "always",
    };
    expect(
      build(
        new DiagnosticsOptions().withOutputDir("x").withVerbosity("minimal"),
        env,
      ),
    ).toMatchObject({
      outputDir: "/tmp/ci-diagnostics",
      verbosity: "debug",
      artifacts: "always",
      logLines: undefined,
    });
    for (const value of ["off", "false", "0", "no", " OFF "]) {
      expect(
        build(new DiagnosticsOptions(), { ANVIL_DIAGNOSTICS: value }).enabled,
      ).toBe(false);
    }
    for (const value of ["on", "true", "1", "yes"]) {
      expect(
        build(new DiagnosticsOptions().disable(), { ANVIL_DIAGNOSTICS: value })
          .enabled,
      ).toBe(true);
    }
    expect(() =>
      build(new DiagnosticsOptions(), { ANVIL_DIAGNOSTICS: "maybe" }),
    ).toThrow("ANVIL_DIAGNOSTICS=maybe is not valid: use on or off");
    expect(() =>
      build(new DiagnosticsOptions(), { ANVIL_DIAGNOSTICS_VERBOSITY: "loud" }),
    ).toThrow(
      "ANVIL_DIAGNOSTICS_VERBOSITY=loud is not valid: use minimal, standard, debug",
    );
    expect(
      build(new DiagnosticsOptions(), { ANVIL_DIAGNOSTICS_DIR: "  " })
        .outputDir,
    ).toBe(path.resolve(DEFAULT_DIAGNOSTICS_DIR));
  });

  it("requires --steps-tracing for opcodes: true, but not for auto", () => {
    const plain = new AnvilOptions().build();
    const tracing = new AnvilOptions().evm.withStepsTracing().build();
    const strict = new DiagnosticsOptions().withGasProfiling({ opcodes: true });
    expect(() => strict.build(plain, NO_ENV)).toThrow(AnvilConfigurationError);
    expect(() => strict.build(plain, NO_ENV)).toThrow(
      /opcodes: true needs anvil's --steps-tracing .* add evm\.withStepsTracing\(\)/,
    );
    expect(thrownBy(() => strict.build(plain, NO_ENV))).toMatchObject({
      flag: "--steps-tracing",
    });
    expect(strict.build(tracing, NO_ENV).gas).toMatchObject({ opcodes: true });
    expect(new DiagnosticsOptions().build(plain, NO_ENV).gas).toMatchObject({
      opcodes: "auto",
    });
    // Not checked when diagnostics are off.
    expect(strict.clone().disable().build(plain, NO_ENV).enabled).toBe(false);
  });

  it("clones independently", () => {
    const base = new DiagnosticsOptions()
      .withThresholds({ gasPerTest: 1 })
      .withReports("json")
      .withAbis(parseAbi(["error A()"]));
    const copy = base
      .clone()
      .withThresholds({ gasPerTest: 2 })
      .withReports("text");
    expect(build(base)).toMatchObject({
      thresholds: { gasPerTest: 1 },
      reports: ["json"],
    });
    expect(build(copy)).toMatchObject({
      thresholds: { gasPerTest: 2 },
      reports: ["text"],
    });
    expect(
      build(new DiagnosticsOptions().withGasProfiling(false).clone()).gas,
    ).toBe(false);
    expect(
      build(new DiagnosticsOptions().withRpcProfiling(false).clone()).rpc,
    ).toBe(false);
  });

  it("rejects invalid values with the setting's name", () => {
    const options = new DiagnosticsOptions();
    const invalid: [() => unknown, RegExp][] = [
      [
        () => options.withOutputDir(" "),
        /withOutputDir\(\): expected a non-empty directory/,
      ],
      [
        () => options.withVerbosity("loud" as never),
        /withVerbosity\(\): expected "minimal", "standard", "debug", received "loud"/,
      ],
      [() => options.withArtifacts("sometimes" as never), /withArtifacts\(\)/],
      [
        () => options.withLogLines(0),
        /withLogLines\(\): lines must be an integer ≥ 1, received 0/,
      ],
      [() => options.withLogLines(1.5), /lines must be an integer/],
      [
        () => options.withGasProfiling(null as never),
        /withGasProfiling\(\): expected settings or false/,
      ],
      [
        () => options.withGasProfiling({ opcodes: "yes" as never }),
        /opcodes must be true, false or "auto"/,
      ],
      [
        () => options.withGasProfiling({ maxTracedTransactions: -1 }),
        /maxTracedTransactions must be an integer ≥ 0/,
      ],
      [
        () => options.withGasProfiling({ minOpcodeShare: 2 }),
        /minOpcodeShare must be a number from 0 to 1, received 2/,
      ],
      [
        () => options.withGasProfiling({ minOpcodeShare: "x" as never }),
        /minOpcodeShare/,
      ],
      [
        () => options.withRpcProfiling("x" as never),
        /withRpcProfiling\(\): expected settings or false/,
      ],
      [
        () => options.withRpcProfiling({ recordParams: 1 as never }),
        /recordParams must be a boolean/,
      ],
      [
        () => options.withRpcProfiling({ maxRecordedCalls: 10n as never }),
        /maxRecordedCalls must be an integer ≥ 0, received 10n/,
      ],
      [
        () => options.withThresholds(null as never),
        /withThresholds\(\): expected an object/,
      ],
      [
        () => options.withThresholds({ gasPerTset: 1 } as never),
        /unknown threshold "gasPerTset"; use gasPerTest/,
      ],
      [
        () => options.withThresholds({ gasPerTest: -1 }),
        /gasPerTest must be an integer ≥ 0/,
      ],
      [
        () => options.withThresholds({ rpcCallsPerMethod: 1 as never }),
        /rpcCallsPerMethod must map method names to limits/,
      ],
      [
        () => options.withThresholds({ rpcCallsPerMethod: { eth_call: 0.5 } }),
        /rpcCallsPerMethod\.eth_call must be an integer/,
      ],
      [
        () => options.withThresholds({}, "explode" as never),
        /withThresholds\(\): expected "warn", "fail"/,
      ],
      [
        () => options.withReports("xml" as never),
        /withReports\(\): expected "json", "text"/,
      ],
      [() => options.withConsole("loud" as never), /withConsole\(\)/],
      [
        () => options.withGithubActions(true as never),
        /withGithubActions\(\): expected "auto", "on", "off", received true/,
      ],
      [
        () => options.withStateDump("yes" as never),
        /withStateDump\(\): expected a boolean/,
      ],
      [
        () => options.withAbis({} as never),
        /withAbis\(\): expected ABI arrays/,
      ],
      [() => options.withAbis([1] as never), /withAbis\(\)/],
    ];
    for (const [call, message] of invalid) {
      expect(call).toThrow(AnvilConfigurationError);
      expect(call).toThrow(message);
    }
  });
});
