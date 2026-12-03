import * as path from "node:path";
import type { Abi } from "viem";
import { AnvilConfigurationError } from "../errors";
import type { AnvilConfiguration } from "../options/options-view";

/**
 * How much a failure captures: `minimal` (summary, reverted transactions'
 * call traces, log tail), `standard` (default: every transaction's call
 * trace, the pool's content, the JSON-RPC call log) or `debug` (plus opcode
 * traces of reverted transactions, call params, full node log, state dump).
 */
export type DiagnosticsVerbosity = "minimal" | "standard" | "debug";

/** When failure artifacts are written. */
export type DiagnosticsArtifactsPolicy = "on-failure" | "always" | "never";

/** Export formats of reports. */
export type DiagnosticsReportFormat = "json" | "text";

/** What exceeded thresholds do: warn (default) or fail the test / suite. */
export type DiagnosticsThresholdAction = "warn" | "fail";

/** Console output: failures and warnings (default), plus a line per test, or nothing. */
export type DiagnosticsConsole = "failures" | "summary" | "silent";

/** GitHub Actions annotations and job summary: `auto` (default) when `GITHUB_ACTIONS` is set. */
export type DiagnosticsGithubActions = "auto" | "on" | "off";

/** Budgets; exceeding one adds a warning (or fails, see `withThresholds`). */
export interface DiagnosticsThresholds {
  /** Gas of all transactions of one test. */
  readonly gasPerTest?: number;
  /** Gas of one transaction. */
  readonly gasPerTransaction?: number;
  /** JSON-RPC calls of one test. */
  readonly rpcCallsPerTest?: number;
  /** Repeated identical calls (same method and params) of one test. */
  readonly duplicateRpcCallsPerTest?: number;
  /** Calls of one method in one test, e.g. `{ eth_call: 20 }`. */
  readonly rpcCallsPerMethod?: Readonly<Record<string, number>>;
  /** Gas of all tests of a suite (test file). */
  readonly gasPerSuite?: number;
  /** JSON-RPC calls of all tests of a suite. */
  readonly rpcCallsPerSuite?: number;
}

/** Settings of {@link DiagnosticsOptions.withGasProfiling}. */
export interface GasProfilingSettings {
  /**
   * Opcode-level gas from `debug_traceTransaction`. `"auto"` (default): when
   * anvil runs with `--steps-tracing`; `true` requires it.
   */
  readonly opcodes?: boolean | "auto";
  /** Transactions traced per test for opcode gas (default 20). */
  readonly maxTracedTransactions?: number;
  /**
   * Opcodes listed: the expensive ones (storage, calls, creates, logs,
   * hashing, external code) plus any using at least this share of the
   * execution gas (default 0.05).
   */
  readonly minOpcodeShare?: number;
}

/** Settings of {@link DiagnosticsOptions.withRpcProfiling}. */
export interface RpcProfilingSettings {
  /** Keep each call's params in the call log (default: `debug` verbosity only). */
  readonly recordParams?: boolean;
  /** Calls kept in the call log per test (default 500); counts stay exact. */
  readonly maxRecordedCalls?: number;
}

/** Validated, frozen result of {@link DiagnosticsOptions.build}. */
export interface DiagnosticsConfiguration {
  /** `false`: nothing is recorded or written. */
  readonly enabled: boolean;
  /** Absolute folder of artifacts and reports. */
  readonly outputDir: string;
  readonly verbosity: DiagnosticsVerbosity;
  readonly artifacts: DiagnosticsArtifactsPolicy;
  /** Node log lines in artifacts; `undefined`: the whole log. */
  readonly logLines?: number;
  /** `false` when gas profiling is off. */
  readonly gas:
    | false
    | {
        readonly opcodes: boolean | "auto";
        readonly maxTracedTransactions: number;
        readonly minOpcodeShare: number;
      };
  /** `false` when JSON-RPC profiling is off. */
  readonly rpc:
    | false
    | { readonly recordParams: boolean; readonly maxRecordedCalls: number };
  readonly thresholds: DiagnosticsThresholds;
  readonly thresholdAction: DiagnosticsThresholdAction;
  /** Suite report exports written by `finishSuite()`. */
  readonly reports: readonly DiagnosticsReportFormat[];
  readonly console: DiagnosticsConsole;
  /** Resolved: annotations and job summary are written. */
  readonly githubActions: boolean;
  /** Dump the chain state into failure artifacts. */
  readonly stateDump: boolean;
  /** ABIs used to name functions and decode reverts. */
  readonly abis: readonly Abi[];
}

/** Default folder of artifacts and reports (relative to the working directory). */
export const DEFAULT_DIAGNOSTICS_DIR = "anvil-diagnostics";

/** Environment variables that override the code (handy in CI). */
export const DIAGNOSTICS_ENV = Object.freeze({
  /** `off` / `false` / `0` disables diagnostics, `on` enables them. */
  enabled: "ANVIL_DIAGNOSTICS",
  /** Output folder. */
  outputDir: "ANVIL_DIAGNOSTICS_DIR",
  /** `minimal`, `standard` or `debug`. */
  verbosity: "ANVIL_DIAGNOSTICS_VERBOSITY",
  /** `on-failure`, `always` or `never`. */
  artifacts: "ANVIL_DIAGNOSTICS_ARTIFACTS",
  /** Correlation id of the run (default: GitHub run id-attempt). */
  runId: "ANVIL_DIAGNOSTICS_RUN_ID",
} as const);

const VERBOSITIES: readonly DiagnosticsVerbosity[] = [
  "minimal",
  "standard",
  "debug",
];
const POLICIES: readonly DiagnosticsArtifactsPolicy[] = [
  "on-failure",
  "always",
  "never",
];
const FORMATS: readonly DiagnosticsReportFormat[] = ["json", "text"];
const CONSOLES: readonly DiagnosticsConsole[] = [
  "failures",
  "summary",
  "silent",
];
const GITHUB_MODES: readonly DiagnosticsGithubActions[] = ["auto", "on", "off"];
const THRESHOLD_KEYS = [
  "gasPerTest",
  "gasPerTransaction",
  "rpcCallsPerTest",
  "duplicateRpcCallsPerTest",
  "rpcCallsPerMethod",
  "gasPerSuite",
  "rpcCallsPerSuite",
] as const;

/** Node log lines per verbosity (`undefined`: all). */
const LOG_LINES: Record<DiagnosticsVerbosity, number | undefined> = {
  minimal: 100,
  standard: 1_000,
  debug: undefined,
};

interface Settings {
  enabled: boolean;
  outputDir?: string;
  verbosity: DiagnosticsVerbosity;
  artifacts: DiagnosticsArtifactsPolicy;
  logLines?: number | "all";
  gas: false | GasProfilingSettings;
  rpc: false | RpcProfilingSettings;
  thresholds: DiagnosticsThresholds;
  thresholdAction: DiagnosticsThresholdAction;
  reports: DiagnosticsReportFormat[];
  console: DiagnosticsConsole;
  githubActions: DiagnosticsGithubActions;
  stateDump?: boolean;
  abis: Abi[];
}

function show(value: unknown): string {
  if (typeof value === "bigint") return `${value}n`;
  return typeof value === "string" ? JSON.stringify(value) : String(value);
}

function fail(setting: string, message: string): never {
  throw new AnvilConfigurationError(
    `DiagnosticsOptions.${setting}(): ${message}`,
  );
}

function oneOf<T extends string>(
  setting: string,
  value: unknown,
  allowed: readonly T[],
): T {
  if (!allowed.includes(value as T)) {
    fail(
      setting,
      `expected ${allowed.map((v) => JSON.stringify(v)).join(", ")}, received ${show(value)}`,
    );
  }
  return value as T;
}

function count(
  setting: string,
  label: string,
  value: unknown,
  min = 0,
): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < min
  ) {
    fail(
      setting,
      `${label} must be an integer ≥ ${min}, received ${show(value)}`,
    );
  }
  return value;
}

function isAbi(value: unknown): value is Abi {
  return (
    Array.isArray(value) &&
    value.every(
      (item) =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as { type?: unknown }).type === "string",
    )
  );
}

/**
 * Settings of a node's {@link AnvilDiagnostics}: failure artifacts, gas and
 * JSON-RPC profiling, thresholds and report exports. Diagnostics are on by
 * default; environment variables ({@link DIAGNOSTICS_ENV}) override the code.
 * @example
 * new AnvilContainer(options).withDiagnostics((d) => d.withVerbosity("debug").withThresholds({ gasPerTest: 500_000 }))
 * @see {@link https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/debugging/diagnose-failures | Diagnose failing tests} (docs)
 */
export class DiagnosticsOptions {
  private readonly settings: Settings = {
    enabled: true,
    verbosity: "standard",
    artifacts: "on-failure",
    gas: {},
    rpc: {},
    thresholds: {},
    thresholdAction: "warn",
    reports: [],
    console: "failures",
    githubActions: "auto",
    abis: [],
  };

  /** Turns diagnostics off: nothing is recorded or written. */
  public disable(): this {
    this.settings.enabled = false;
    return this;
  }

  /** Turns diagnostics back on (the default). */
  public enable(): this {
    this.settings.enabled = true;
    return this;
  }

  /** Folder of artifacts and reports (default `<cwd>/anvil-diagnostics`). */
  public withOutputDir(directory: string): this {
    if (typeof directory !== "string" || directory.trim() === "") {
      fail(
        "withOutputDir",
        `expected a non-empty directory, received ${show(directory)}`,
      );
    }
    this.settings.outputDir = directory;
    return this;
  }

  /** How much a failure captures: `minimal`, `standard` (default) or `debug`. */
  public withVerbosity(verbosity: DiagnosticsVerbosity): this {
    this.settings.verbosity = oneOf("withVerbosity", verbosity, VERBOSITIES);
    return this;
  }

  /** When artifacts are written: `on-failure` (default), `always` or `never`. */
  public withArtifacts(policy: DiagnosticsArtifactsPolicy): this {
    this.settings.artifacts = oneOf("withArtifacts", policy, POLICIES);
    return this;
  }

  /** Node log lines in artifacts, or `"all"` (default: by verbosity, 100 / 1 000 / all). */
  public withLogLines(lines: number | "all"): this {
    this.settings.logLines =
      lines === "all" ? "all" : count("withLogLines", "lines", lines, 1);
    return this;
  }

  /** Gas profiling settings, or `false` to turn it off. */
  public withGasProfiling(settings: GasProfilingSettings | false = {}): this {
    if (settings === false) {
      this.settings.gas = false;
      return this;
    }
    if (typeof settings !== "object" || settings === null) {
      fail(
        "withGasProfiling",
        `expected settings or false, received ${show(settings)}`,
      );
    }
    const { opcodes, maxTracedTransactions, minOpcodeShare } = settings;
    if (
      opcodes !== undefined &&
      opcodes !== true &&
      opcodes !== false &&
      opcodes !== "auto"
    ) {
      fail(
        "withGasProfiling",
        `opcodes must be true, false or "auto", received ${show(opcodes)}`,
      );
    }
    if (maxTracedTransactions !== undefined) {
      count("withGasProfiling", "maxTracedTransactions", maxTracedTransactions);
    }
    if (
      minOpcodeShare !== undefined &&
      (typeof minOpcodeShare !== "number" ||
        !(minOpcodeShare >= 0 && minOpcodeShare <= 1))
    ) {
      fail(
        "withGasProfiling",
        `minOpcodeShare must be a number from 0 to 1, received ${show(minOpcodeShare)}`,
      );
    }
    this.settings.gas = { ...settings };
    return this;
  }

  /** JSON-RPC profiling settings, or `false` to turn it off. */
  public withRpcProfiling(settings: RpcProfilingSettings | false = {}): this {
    if (settings === false) {
      this.settings.rpc = false;
      return this;
    }
    if (typeof settings !== "object" || settings === null) {
      fail(
        "withRpcProfiling",
        `expected settings or false, received ${show(settings)}`,
      );
    }
    const { recordParams, maxRecordedCalls } = settings;
    if (recordParams !== undefined && typeof recordParams !== "boolean") {
      fail(
        "withRpcProfiling",
        `recordParams must be a boolean, received ${show(recordParams)}`,
      );
    }
    if (maxRecordedCalls !== undefined) {
      count("withRpcProfiling", "maxRecordedCalls", maxRecordedCalls);
    }
    this.settings.rpc = { ...settings };
    return this;
  }

  /**
   * Gas and JSON-RPC budgets, merged with earlier calls. Exceeding one adds a
   * warning to the report, the console and GitHub; `action: "fail"` also fails
   * the test (or the suite) with `THRESHOLD_EXCEEDED`.
   */
  public withThresholds(
    thresholds: DiagnosticsThresholds,
    action: DiagnosticsThresholdAction = this.settings.thresholdAction,
  ): this {
    if (typeof thresholds !== "object" || thresholds === null) {
      fail(
        "withThresholds",
        `expected an object, received ${show(thresholds)}`,
      );
    }
    for (const key of Object.keys(thresholds)) {
      if (!(THRESHOLD_KEYS as readonly string[]).includes(key)) {
        fail(
          "withThresholds",
          `unknown threshold "${key}"; use ${THRESHOLD_KEYS.join(", ")}`,
        );
      }
    }
    const { rpcCallsPerMethod, ...limits } = thresholds;
    for (const [key, value] of Object.entries(limits)) {
      if (value !== undefined) count("withThresholds", key, value);
    }
    if (rpcCallsPerMethod !== undefined) {
      if (typeof rpcCallsPerMethod !== "object" || rpcCallsPerMethod === null) {
        fail(
          "withThresholds",
          `rpcCallsPerMethod must map method names to limits, received ${show(rpcCallsPerMethod)}`,
        );
      }
      for (const [method, value] of Object.entries(rpcCallsPerMethod)) {
        count("withThresholds", `rpcCallsPerMethod.${method}`, value);
      }
    }
    this.settings.thresholds = {
      ...this.settings.thresholds,
      ...thresholds,
      ...(rpcCallsPerMethod
        ? {
            rpcCallsPerMethod: {
              ...this.settings.thresholds.rpcCallsPerMethod,
              ...rpcCallsPerMethod,
            },
          }
        : {}),
    };
    this.settings.thresholdAction = oneOf("withThresholds", action, [
      "warn",
      "fail",
    ]);
    return this;
  }

  /** Suite report exports written when the suite finishes (default none). */
  public withReports(...formats: DiagnosticsReportFormat[]): this {
    this.settings.reports = [
      ...new Set(
        formats.map((format) => oneOf("withReports", format, FORMATS)),
      ),
    ];
    return this;
  }

  /** Console output: `failures` (default), `summary` (a line per test) or `silent`. */
  public withConsole(output: DiagnosticsConsole): this {
    this.settings.console = oneOf("withConsole", output, CONSOLES);
    return this;
  }

  /** GitHub Actions annotations and job summary: `auto` (default), `on` or `off`. */
  public withGithubActions(mode: DiagnosticsGithubActions): this {
    this.settings.githubActions = oneOf(
      "withGithubActions",
      mode,
      GITHUB_MODES,
    );
    return this;
  }

  /** Dump the chain state into failure artifacts (default: `debug` verbosity only). */
  public withStateDump(enabled = true): this {
    if (typeof enabled !== "boolean") {
      fail("withStateDump", `expected a boolean, received ${show(enabled)}`);
    }
    this.settings.stateDump = enabled;
    return this;
  }

  /** ABIs to name called functions and decode custom errors in reports. */
  public withAbis(...abis: readonly Abi[]): this {
    for (const abi of abis) {
      if (!isAbi(abi)) {
        fail(
          "withAbis",
          `expected ABI arrays (viem Abi), received ${show(abi)}`,
        );
      }
    }
    this.settings.abis.push(...abis);
    return this;
  }

  /** Independent copy. */
  public clone(): DiagnosticsOptions {
    const copy = new DiagnosticsOptions();
    Object.assign(copy.settings, {
      ...this.settings,
      gas: this.settings.gas === false ? false : { ...this.settings.gas },
      rpc: this.settings.rpc === false ? false : { ...this.settings.rpc },
      thresholds: { ...this.settings.thresholds },
      reports: [...this.settings.reports],
      abis: [...this.settings.abis],
    });
    return copy;
  }

  /**
   * Validated, frozen settings with the environment overrides applied
   * ({@link DIAGNOSTICS_ENV}); checked against `configuration` when given
   * (`opcodes: true` needs `--steps-tracing`).
   * @throws AnvilConfigurationError
   */
  public build(
    configuration?: AnvilConfiguration,
    env: NodeJS.ProcessEnv = process.env,
  ): DiagnosticsConfiguration {
    const { settings } = this;
    const envEnabled = env[DIAGNOSTICS_ENV.enabled]?.trim().toLowerCase();
    let enabled = settings.enabled;
    if (envEnabled) {
      if (["off", "false", "0", "no"].includes(envEnabled)) enabled = false;
      else if (["on", "true", "1", "yes"].includes(envEnabled)) enabled = true;
      else {
        throw new AnvilConfigurationError(
          `${DIAGNOSTICS_ENV.enabled}=${env[DIAGNOSTICS_ENV.enabled]} is not valid: use on or off`,
        );
      }
    }
    const fromEnv = <T extends string>(name: string, allowed: readonly T[]) => {
      const value = env[name]?.trim();
      if (!value) return undefined;
      if (!allowed.includes(value as T)) {
        throw new AnvilConfigurationError(
          `${name}=${value} is not valid: use ${allowed.join(", ")}`,
        );
      }
      return value as T;
    };
    const verbosity =
      fromEnv(DIAGNOSTICS_ENV.verbosity, VERBOSITIES) ?? settings.verbosity;
    const artifacts =
      fromEnv(DIAGNOSTICS_ENV.artifacts, POLICIES) ?? settings.artifacts;
    const outputDir = path.resolve(
      env[DIAGNOSTICS_ENV.outputDir]?.trim() ||
        settings.outputDir ||
        DEFAULT_DIAGNOSTICS_DIR,
    );

    const gas =
      settings.gas === false
        ? false
        : Object.freeze({
            opcodes: settings.gas.opcodes ?? ("auto" as const),
            maxTracedTransactions: settings.gas.maxTracedTransactions ?? 20,
            minOpcodeShare: settings.gas.minOpcodeShare ?? 0.05,
          });
    if (
      enabled &&
      gas &&
      gas.opcodes === true &&
      configuration &&
      configuration.flags["--steps-tracing"] === undefined
    ) {
      throw new AnvilConfigurationError(
        "DiagnosticsOptions.withGasProfiling(): opcodes: true needs anvil's --steps-tracing " +
          '(debug_traceTransaction returns no opcode steps without it): add evm.withStepsTracing(), or use opcodes: "auto"',
        { flag: "--steps-tracing", relatedFlags: ["--steps-tracing"] },
      );
    }
    const rpc =
      settings.rpc === false
        ? false
        : Object.freeze({
            recordParams: settings.rpc.recordParams ?? verbosity === "debug",
            maxRecordedCalls: settings.rpc.maxRecordedCalls ?? 500,
          });
    const githubActions =
      settings.githubActions === "auto"
        ? env.GITHUB_ACTIONS === "true"
        : settings.githubActions === "on";

    return Object.freeze({
      enabled,
      outputDir,
      verbosity,
      artifacts,
      logLines:
        settings.logLines === "all"
          ? undefined
          : (settings.logLines ?? LOG_LINES[verbosity]),
      gas,
      rpc,
      thresholds: Object.freeze({ ...settings.thresholds }),
      thresholdAction: settings.thresholdAction,
      reports: Object.freeze([...settings.reports]),
      console: settings.console,
      githubActions,
      stateDump: settings.stateDump ?? verbosity === "debug",
      abis: Object.freeze([...settings.abis]),
    });
  }
}
