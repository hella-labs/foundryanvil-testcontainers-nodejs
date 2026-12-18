import * as fs from "node:fs";
import * as path from "node:path";
import type { Abi, Hex } from "viem";
import { AnvilTestClientError } from "../errors";
import type { AnvilConfiguration } from "../options/options-view";
import type { HexString } from "../types";
import {
  cleanOnce,
  relevantLogLines,
  suiteInstance,
  suiteName,
  suiteSlug,
  testSlug,
  writeFiles,
} from "./artifacts-writer";
import {
  type CollectContext,
  type CollectedProfile,
  collectProfile,
  fetchCallTraces,
} from "./collect";
import { AbiRegistry, messageOf } from "./decode";
import type {
  DiagnosticsConfiguration,
  DiagnosticsReportFormat,
  DiagnosticsThresholds,
} from "./diagnostics-options";
import {
  annotation,
  appendStepSummary,
  runMetadata,
  stepSummary,
} from "./environment";
import { formatReport } from "./format";
import { remediationHints } from "./hints";
import { mergeOpcodeTotals, type OpcodeTotals, topOpcodes } from "./opcodes";
import { createRawRpc, type RawRpc } from "./raw-rpc";
import {
  ProfileScope,
  type RawReceipt,
  type RpcEvent,
  RpcRecorder,
  safeJson,
} from "./recorder";
import {
  detectSuiteFile,
  detectTestOutcome,
  type TestOutcome,
} from "./test-context";
import {
  type AnvilProfile,
  type AnvilSuiteReport,
  type AnvilTestReport,
  DIAGNOSTICS_SCHEMA_VERSION,
  type DiagnosticsWarning,
  type NodeMetadata,
  type RpcMethodStats,
  type RunMetadata,
  type TestMetadata,
} from "./types";

/** @internal What a node's diagnostics need from the node. */
export interface AnvilDiagnosticsContext {
  readonly configuration: DiagnosticsConfiguration;
  readonly rpcUrl: string;
  /** Current chain id (follows `setChainId()`). */
  readonly chainId: () => number;
  readonly anvil: AnvilConfiguration;
  /** Container id, read when a report is made (custom runtimes may have none). */
  readonly containerId: () => string;
  /** The node's log, optionally the last `tail` lines. */
  readonly readLogs: (tail?: number) => Promise<string>;
  /** `anvil_dumpState` hex → JSON bytes. */
  readonly decodeState: (state: HexString) => Buffer;
  /** Console and GitHub output (default: process stderr / stdout). */
  readonly output?: {
    readonly stderr: (text: string) => void;
    readonly stdout: (text: string) => void;
  };
  readonly env?: NodeJS.ProcessEnv;
}

/** The framework context of an `afterEach` hook: Vitest's `ctx` or Mocha's `this`. */
export type TestFrameworkContext =
  { readonly task: unknown } | { readonly currentTest: unknown };

/** `directory` relative to the working directory when inside it. */
function shownDirectory(directory: string): string {
  const relative = path.relative(process.cwd(), directory);
  return relative && !relative.startsWith("..") && !path.isAbsolute(relative)
    ? relative
    : directory;
}

/** What a test's artifact folder holds, for its `summary.txt`. */
interface ArtifactsContents {
  readonly excerpt: readonly string[];
  readonly logLines: number | undefined;
  readonly quietLogs: boolean;
  readonly receipts: boolean;
  readonly callTraces: boolean;
  readonly opcodeTraces: boolean;
  readonly state: boolean;
  readonly stateError: string | undefined;
}

function artifactsSummary(
  report: AnvilTestReport,
  contents: ArtifactsContents,
): string {
  const lines = [formatReport(report), ""];
  if (contents.excerpt.length > 0) {
    lines.push(
      "Node log about this test's transactions (full log: anvil.log):",
      ...contents.excerpt.map((l) => `  ${l}`),
      "",
    );
  }
  const logScope =
    contents.logLines === undefined ? "all" : `last ${contents.logLines}`;
  const quietNote = contents.quietLogs
    ? " – empty: anvil ran with --quiet"
    : "";
  lines.push(
    "Files:",
    "  summary.txt   this summary",
    "  report.json   the full report: test, run and node metadata, gas, JSON-RPC call log, hints",
    `  anvil.log     the node's log (${logScope} lines)${quietNote}`,
    "  txpool.json   transaction pool when the test ended (pending and queued)",
    "  node.json     anvil command line, anvil_nodeInfo and anvil_metadata",
  );
  if (contents.receipts)
    lines.push("  receipts.json receipts of the test's transactions");
  if (contents.callTraces)
    lines.push(
      "  traces/       call traces (debug_traceTransaction callTracer) per transaction",
    );
  if (contents.opcodeTraces)
    lines.push(
      "               and opcode steps (*.opcodes.json) of reverted transactions",
    );
  if (contents.state)
    lines.push(
      "  state.json    chain state: `anvil --load-state state.json` to reproduce",
    );
  if (contents.stateError)
    lines.push(`  (state dump failed: ${contents.stateError})`);
  lines.push("");
  return lines.join("\n");
}

function errorInfo(error: unknown): TestMetadata["error"] {
  if (error === undefined) return undefined;
  if (
    error instanceof Error ||
    (error && typeof error === "object" && "message" in error)
  ) {
    const { name, message, stack } = error as Error;
    return {
      name: name ?? "Error",
      message: String(message),
      ...(stack ? { stack } : {}),
    };
  }
  return { name: "Error", message: messageOf(error) };
}

function resolveOutcome(
  input: TestOutcome | TestFrameworkContext | undefined,
): TestOutcome {
  if (input && "task" in input) return detectTestOutcome(undefined, input);
  if (input && "currentTest" in input) return detectTestOutcome(input);
  const detected = detectTestOutcome();
  const given = input ?? {};
  return {
    name: given.name ?? detected.name,
    file: given.file ?? detected.file,
    status:
      given.status ?? (given.error !== undefined ? "failed" : detected.status),
    error: given.error ?? detected.error,
    attempt: given.attempt ?? detected.attempt,
  };
}

/** @internal Warnings for the test-level thresholds. */
export function testWarnings(
  profile: AnvilProfile,
  thresholds: DiagnosticsThresholds,
): DiagnosticsWarning[] {
  const warnings: DiagnosticsWarning[] = [];
  const over = (
    threshold: string,
    limit: number | undefined,
    actual: number,
    what: string,
  ) => {
    if (limit !== undefined && actual > limit) {
      warnings.push({
        threshold,
        limit,
        actual,
        message: `${profile.name}: ${what} ${actual.toLocaleString("en-US")} > ${threshold} ${limit.toLocaleString("en-US")}`,
      });
    }
  };
  over("gasPerTest", thresholds.gasPerTest, profile.gas.total, "gas");
  for (const tx of profile.gas.transactions.slice(0, 50)) {
    over(
      "gasPerTransaction",
      thresholds.gasPerTransaction,
      tx.gasUsed,
      `${tx.function ?? "transaction"} ${tx.hash ?? ""} used gas`.replace(
        /\s+/g,
        " ",
      ),
    );
  }
  over(
    "rpcCallsPerTest",
    thresholds.rpcCallsPerTest,
    profile.rpc.total,
    "JSON-RPC calls",
  );
  over(
    "duplicateRpcCallsPerTest",
    thresholds.duplicateRpcCallsPerTest,
    profile.rpc.duplicateCalls,
    "duplicate JSON-RPC calls",
  );
  for (const [method, limit] of Object.entries(
    thresholds.rpcCallsPerMethod ?? {},
  )) {
    const count =
      profile.rpc.methods.find((m) => m.method === method)?.count ?? 0;
    over(`rpcCallsPerMethod.${method}`, limit, count, `${method} calls`);
  }
  return warnings;
}

/**
 * Diagnostics of a node (`anvil.diagnostics`): per-test gas and JSON-RPC
 * profiles, failure artifacts, budgets and reports. `useAnvil()` drives the
 * test lifecycle; without it call `beginTest()` / `endTest()` in your hooks.
 * Calls are attributed to the innermost `runTest()` / `measure()` scope, else
 * to the current test, else to "outside tests", so tests never mix metrics.
 * @see {@link https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/reference/diagnostics | Diagnostics reference} (docs)
 */
export class AnvilDiagnostics {
  readonly #context: AnvilDiagnosticsContext;
  readonly #recorder: RpcRecorder;
  readonly #registry: AbiRegistry;
  readonly #rpc: RawRpc;
  readonly #run: RunMetadata;
  readonly #reports: AnvilTestReport[] = [];
  #suiteFile?: string;
  /** The suite's name and folder, for the file they were computed from. */
  #suiteNames?: { file?: string; name: string; slug: string };
  #suiteInstance = 1;
  #suiteStartedAt = new Date();
  #clientVersion?: string;

  /** @internal Created by the started container. */
  constructor(context: AnvilDiagnosticsContext) {
    this.#context = context;
    const { configuration } = context;
    this.#recorder = new RpcRecorder({
      rpc: configuration.rpc !== false,
      transactions: configuration.gas !== false,
      recordParams:
        configuration.rpc !== false && configuration.rpc.recordParams,
      maxRecordedCalls:
        configuration.rpc === false ? 0 : configuration.rpc.maxRecordedCalls,
    });
    this.#registry = new AbiRegistry(configuration.abis);
    this.#rpc = createRawRpc(context.rpcUrl);
    this.#run = runMetadata(context.env);
  }

  /** `false` when turned off (`disable()` or `ANVIL_DIAGNOSTICS=off`). */
  public get enabled(): boolean {
    return this.#context.configuration.enabled;
  }

  /** Settings in effect (with environment overrides). */
  public get configuration(): DiagnosticsConfiguration {
    return this.#context.configuration;
  }

  /** Reports of the finished tests, in order. */
  public get reports(): readonly AnvilTestReport[] {
    return this.#reports;
  }

  /** Suite name: the test file relative to the working directory. */
  public get suite(): string {
    return this.#names().name;
  }

  /** @internal Called by the clients' transport for every JSON-RPC call. */
  public record(event: RpcEvent): void {
    if (this.enabled) this.#recorder.record(event);
  }

  /**
   * Starts a suite (test file): names it (detected when omitted) and clears
   * its artifacts of earlier runs. `useAnvil()` calls it in `beforeAll`.
   */
  public beginSuite(file?: string): void {
    if (!this.enabled) return;
    this.#suiteFile = file ?? detectSuiteFile() ?? this.#suiteFile;
    this.#suiteStartedAt = new Date();
    const directory = this.#suiteDir();
    cleanOnce(directory);
    this.#suiteInstance = suiteInstance(directory);
  }

  /**
   * Starts collecting a test's calls and transactions (a fresh, empty scope).
   * `useAnvil()` calls it after setup and after every test.
   */
  public beginTest(name = "test"): void {
    if (!this.enabled) return;
    this.#suiteFile ??= detectSuiteFile();
    this.#recorder.beginTest(name);
  }

  /**
   * Ends the current test: profiles it, checks the thresholds and, when it
   * failed (detected from Jest, Vitest or Mocha unless given), writes its
   * failure artifacts. Pass Vitest's hook `ctx` or Mocha's `this` for them.
   * @returns The report; `undefined` when no test was started or diagnostics are off.
   * @throws AnvilTestClientError `THRESHOLD_EXCEEDED` with `withThresholds(…, "fail")`
   */
  public async endTest(
    outcome?: TestOutcome | TestFrameworkContext,
  ): Promise<AnvilTestReport | undefined> {
    if (!this.enabled) return undefined;
    const scope = this.#recorder.takeTest();
    if (!scope) return undefined;
    return this.#guard("collecting the test's diagnostics", () =>
      this.#complete(scope, resolveOutcome(outcome)),
    );
  }

  /**
   * Runs `fn` as an isolated test: its calls are recorded only here, even
   * when tests run concurrently (`test.concurrent`, `Promise.all`). Writes
   * failure artifacts when it throws, then rethrows.
   * @example it.concurrent("deposits", () => anvil.diagnostics.runTest("deposits", async () => { … }))
   */
  public async runTest<T>(name: string, fn: () => T | Promise<T>): Promise<T> {
    if (!this.enabled) return fn();
    this.#suiteFile ??= detectSuiteFile();
    const scope = new ProfileScope(name, "test");
    let result: T;
    try {
      result = await this.#recorder.run(scope, fn);
    } catch (error: unknown) {
      await this.#guard("collecting the test's diagnostics", () =>
        this.#complete(scope, { name, status: "failed", error }),
      ).catch(() => undefined);
      throw error;
    }
    await this.#guard("collecting the test's diagnostics", () =>
      this.#complete(scope, { name, status: "passed" }),
    );
    return result;
  }

  /**
   * Profiles one operation: the gas and JSON-RPC calls of `fn` alone (they
   * also count for the test it runs in).
   * @example const { profile } = await anvil.diagnostics.measure("deposit", () => vault.deposit(1n))
   */
  public async measure<T>(
    name: string,
    fn: () => T | Promise<T>,
  ): Promise<{ result: T; profile: AnvilProfile }> {
    const scope = new ProfileScope(
      name,
      "operation",
      this.#recorder.activeScope(),
    );
    const result = this.enabled
      ? await this.#recorder.run(scope, fn)
      : await fn();
    return {
      result,
      profile: (await collectProfile(scope, this.#collectContext())).profile,
    };
  }

  /** Profile of the running test (or `runTest()` / `measure()` scope) so far. */
  public async currentProfile(): Promise<AnvilProfile> {
    return (
      await collectProfile(this.#recorder.activeScope(), this.#collectContext())
    ).profile;
  }

  /**
   * Forgets what the running test (or scope) recorded so far, e.g. after
   * fixtures built in `beforeEach` that should not count.
   */
  public reset(): void {
    this.#recorder.activeScope().reset();
  }

  /**
   * Writes failure artifacts for the running test (or scope) now, e.g. from a
   * `catch`; the test keeps running. `useAnvil()` does it when `setup` fails.
   * @returns The report, with `artifactsDir`.
   */
  public async captureArtifacts(
    outcome: TestOutcome = {},
  ): Promise<AnvilTestReport> {
    const scope = this.#recorder.activeScope();
    const resolved = { ...outcome, name: outcome.name ?? scope.name };
    const collected = await collectProfile(scope, this.#collectContext(), {
      keepStructLogs: this.configuration.verbosity === "debug",
    });
    const warnings = testWarnings(
      collected.profile,
      this.configuration.thresholds,
    );
    return this.#writeArtifacts(
      collected,
      this.#metadata(scope, resolved),
      warnings,
      resolved.error,
    );
  }

  /** Adds ABIs to name functions and decode custom errors in reports. */
  public registerAbi(...abis: readonly (Abi | readonly unknown[])[]): void {
    for (const abi of abis) this.#registry.register(abi);
  }

  /** Aggregates of the suite's tests so far, plus the calls outside tests. */
  public async suiteReport(): Promise<AnvilSuiteReport> {
    const outside = await collectProfile(
      this.#recorder.suite,
      this.#collectContext(),
    );
    const reports = this.#reports;
    const gasPerTest = reports.map((r) => r.gas.total);
    const rpcPerTest = reports.map((r) => r.rpc.total);
    const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
    const methods = new Map<string, RpcMethodStats>();
    const opcodeTotals: OpcodeTotals = new Map();
    for (const report of reports) {
      for (const m of report.rpc.methods) {
        const entry = methods.get(m.method);
        methods.set(m.method, {
          method: m.method,
          count: (entry?.count ?? 0) + m.count,
          errors: (entry?.errors ?? 0) + m.errors,
          totalMs: Math.round(((entry?.totalMs ?? 0) + m.totalMs) * 100) / 100,
          maxMs: Math.max(entry?.maxMs ?? 0, m.maxMs),
        });
      }
      mergeOpcodeTotals(
        opcodeTotals,
        new Map(
          report.gas.opcodes.map((op) => [
            op.op,
            { count: op.count, gas: op.gas },
          ]),
        ),
      );
    }
    const executionGas = [...opcodeTotals.values()].reduce(
      (a, { gas }) => a + gas,
      0,
    );
    const gasTotal = sum(gasPerTest);
    const rpcTotal = sum(rpcPerTest);
    const { thresholds } = this.configuration;
    const suiteWarnings: DiagnosticsWarning[] = [];
    const over = (
      threshold: string,
      limit: number | undefined,
      actual: number,
      what: string,
    ) => {
      if (limit !== undefined && actual > limit) {
        suiteWarnings.push({
          threshold,
          limit,
          actual,
          message: `suite ${this.suite}: ${what} ${actual.toLocaleString("en-US")} > ${threshold} ${limit.toLocaleString("en-US")}`,
        });
      }
    };
    over("gasPerSuite", thresholds.gasPerSuite, gasTotal, "gas");
    over(
      "rpcCallsPerSuite",
      thresholds.rpcCallsPerSuite,
      rpcTotal,
      "JSON-RPC calls",
    );
    const average = (total: number) =>
      reports.length > 0 ? Math.round(total / reports.length) : 0;
    return {
      schemaVersion: DIAGNOSTICS_SCHEMA_VERSION,
      suite: this.suite,
      run: this.#run,
      node: this.#node(),
      startedAt: this.#suiteStartedAt.toISOString(),
      endedAt: new Date().toISOString(),
      tests: {
        total: reports.length,
        passed: reports.filter((r) => r.test.status === "passed").length,
        failed: reports.filter((r) => r.test.status === "failed").length,
        unknown: reports.filter((r) => r.test.status === "unknown").length,
      },
      gas: {
        total: gasTotal,
        averagePerTest: average(gasTotal),
        maxPerTest: Math.max(0, ...gasPerTest),
        transactions: sum(reports.map((r) => r.gas.transactions.length)),
        reverted: sum(reports.map((r) => r.gas.reverted)),
        opcodes: topOpcodes(
          opcodeTotals,
          executionGas,
          this.configuration.gas ? this.configuration.gas.minOpcodeShare : 1,
        ),
      },
      rpc: {
        total: rpcTotal,
        errors: sum(reports.map((r) => r.rpc.errors)),
        averagePerTest: average(rpcTotal),
        maxPerTest: Math.max(0, ...rpcPerTest),
        duplicateCalls: sum(reports.map((r) => r.rpc.duplicateCalls)),
        methods: [...methods.values()].sort(
          (a, b) => b.count - a.count || a.method.localeCompare(b.method),
        ),
      },
      outsideTests: outside.profile,
      testReports: reports.map((r) => ({
        id: r.test.id,
        name: r.test.name,
        status: r.test.status,
        durationMs: r.test.durationMs,
        gas: r.gas.total,
        transactions: r.gas.transactions.length,
        revertedTransactions: r.gas.reverted,
        rpcCalls: r.rpc.total,
        duplicateRpcCalls: r.rpc.duplicateCalls,
        warnings: r.warnings.length,
        ...(r.artifactsDir ? { artifactsDir: r.artifactsDir } : {}),
      })),
      warnings: [...reports.flatMap((r) => r.warnings), ...suiteWarnings],
    };
  }

  /**
   * Writes the suite report as JSON and/or text (default: the configured
   * `withReports()` formats, else both) into the suite's folder.
   * @returns The written files.
   */
  public async exportReports(
    formats: readonly DiagnosticsReportFormat[] = this.configuration.reports
      .length > 0
      ? this.configuration.reports
      : ["json", "text"],
    directory: string = this.#suiteDir(),
  ): Promise<string[]> {
    const report = await this.suiteReport();
    return this.#export(report, formats, directory);
  }

  /**
   * Ends the suite: writes the configured report exports and the GitHub job
   * summary, and checks the suite thresholds. `useAnvil()` calls it in `afterAll`.
   * @returns The suite report; `undefined` when it could not be collected (reported on stderr).
   * @throws AnvilTestClientError `THRESHOLD_EXCEEDED` with `withThresholds(…, "fail")`
   */
  public async finishSuite(): Promise<AnvilSuiteReport | undefined> {
    if (!this.enabled) return undefined;
    return this.#guard("finishing the suite's diagnostics", () =>
      this.#finish(),
    );
  }

  // ------------------------------------------------------------- internals

  async #finish(): Promise<AnvilSuiteReport> {
    const report = await this.suiteReport();
    const { configuration } = this;
    if (configuration.reports.length > 0) {
      this.#export(report, configuration.reports, this.#suiteDir());
    }
    if (configuration.githubActions && report.tests.total > 0) {
      appendStepSummary(stepSummary(report), this.#context.env);
    }
    const suiteWarnings = report.warnings.filter((w) =>
      w.threshold.endsWith("PerSuite"),
    );
    for (const warning of suiteWarnings) this.#warn(warning);
    if (configuration.console === "summary" && report.tests.total > 0) {
      this.#stderr(
        `[anvil-diagnostics] suite ${report.suite}: ${report.tests.passed}/${report.tests.total} passed · ` +
          `gas ${report.gas.total.toLocaleString("en-US")} · ${report.rpc.total} JSON-RPC calls\n`,
      );
    }
    if (suiteWarnings.length > 0 && configuration.thresholdAction === "fail") {
      throw new AnvilTestClientError(
        "THRESHOLD_EXCEEDED",
        `Suite budget exceeded: ${suiteWarnings.map((w) => w.message).join("; ")}`,
      );
    }
    return report;
  }

  /**
   * Diagnostics never fail a test by accident: internal problems are reported
   * on stderr; only an exceeded budget (`THRESHOLD_EXCEEDED`) propagates.
   */
  async #guard<T>(what: string, fn: () => Promise<T>): Promise<T | undefined> {
    try {
      return await fn();
    } catch (error: unknown) {
      if ((error as { code?: unknown } | null)?.code === "THRESHOLD_EXCEEDED")
        throw error;
      this.#stderr(
        `[anvil-diagnostics] ${what} failed; the test result is unaffected: ${messageOf(error)}\n`,
      );
      return undefined;
    }
  }

  #collectContext(): CollectContext {
    return {
      rpc: this.#rpc,
      recorder: this.#recorder,
      registry: this.#registry,
      configuration: this.configuration,
      stepsTracing: this.#context.anvil.flags["--steps-tracing"] !== undefined,
    };
  }

  #names(): { file?: string; name: string; slug: string } {
    const file = this.#suiteFile ?? detectSuiteFile();
    if (this.#suiteNames?.file !== file || !this.#suiteNames) {
      const name = suiteName(file, process.cwd());
      this.#suiteNames = { file, name, slug: suiteSlug(name) };
    }
    return this.#suiteNames;
  }

  #suiteDir(): string {
    return path.join(this.configuration.outputDir, this.#names().slug);
  }

  #node(blockNumber?: number): NodeMetadata {
    const { anvil } = this.#context;
    return {
      rpcUrl: this.#context.rpcUrl,
      chainId: this.#context.chainId(),
      containerId: this.#context.containerId(),
      command: anvil.command.join(" "),
      ...(this.#clientVersion ? { clientVersion: this.#clientVersion } : {}),
      ...(blockNumber === undefined ? {} : { blockNumber }),
      forking: anvil.forking,
      stepsTracing: anvil.flags["--steps-tracing"] !== undefined,
    };
  }

  #metadata(scope: ProfileScope, outcome: TestOutcome): TestMetadata {
    const name = outcome.name ?? scope.name;
    const attempt = outcome.attempt ?? 1;
    const ended = new Date();
    const file = outcome.file ?? this.#suiteFile;
    const suite = this.#names();
    return {
      id: `${suite.slug}/${testSlug(name, attempt)}`,
      name,
      ...(file
        ? { file: file === suite.file ? suite.name : suiteName(file) }
        : {}),
      status: outcome.status ?? "unknown",
      attempt,
      ...(outcome.error === undefined
        ? {}
        : { error: errorInfo(outcome.error) }),
      startedAt: scope.startedAt.toISOString(),
      endedAt: ended.toISOString(),
      durationMs: ended.getTime() - scope.startedAt.getTime(),
    };
  }

  async #complete(
    scope: ProfileScope,
    outcome: TestOutcome,
  ): Promise<AnvilTestReport> {
    const { configuration } = this;
    const profiled = await collectProfile(scope, this.#collectContext(), {
      keepStructLogs: configuration.verbosity === "debug",
    });
    // The scope was named at beginTest(); the framework knows the real name.
    const collected = {
      ...profiled,
      profile: { ...profiled.profile, name: outcome.name ?? scope.name },
    };
    const warnings = testWarnings(collected.profile, configuration.thresholds);
    const failOnThreshold =
      warnings.length > 0 && configuration.thresholdAction === "fail";
    const thresholdError = failOnThreshold
      ? new AnvilTestClientError(
          "THRESHOLD_EXCEEDED",
          `Budget exceeded: ${warnings.map((w) => w.message).join("; ")}`,
        )
      : undefined;
    const failed = outcome.status === "failed" || failOnThreshold;
    const error = outcome.error ?? thresholdError;
    const metadata = this.#metadata(scope, {
      ...outcome,
      status: failed ? "failed" : outcome.status,
      error,
    });
    const write =
      configuration.artifacts === "always" ||
      (configuration.artifacts === "on-failure" && failed);
    const report = write
      ? await this.#writeArtifacts(collected, metadata, warnings, error)
      : this.#report(
          collected.profile,
          metadata,
          warnings,
          this.#hintsWithoutArtifacts(collected, failed, warnings, error),
        );
    this.#reports.push(report);
    for (const warning of warnings) this.#warn(warning, metadata.file);
    if (failed && report.artifactsDir) this.#announceFailure(report);
    else if (configuration.console === "summary") {
      this.#stderr(
        `[anvil-diagnostics] ${metadata.status === "passed" ? "✔" : "?"} ${metadata.name}: ` +
          `gas ${report.gas.total.toLocaleString("en-US")} in ${report.gas.transactions.length} tx · ` +
          `${report.rpc.total} JSON-RPC calls (${report.rpc.duplicateCalls} duplicate)\n`,
      );
    }
    if (thresholdError) throw thresholdError;
    return report;
  }

  #report(
    profile: AnvilProfile,
    test: TestMetadata,
    warnings: readonly DiagnosticsWarning[],
    hints: readonly string[],
    extra: { node?: NodeMetadata; artifactsDir?: string } = {},
  ): AnvilTestReport {
    return {
      schemaVersion: DIAGNOSTICS_SCHEMA_VERSION,
      ...profile,
      name: test.name,
      test,
      run: this.#run,
      node: extra.node ?? this.#node(),
      warnings,
      hints,
      ...(extra.artifactsDir ? { artifactsDir: extra.artifactsDir } : {}),
    };
  }

  /** Hints are for failures and exceeded budgets; a clean pass has none. */
  #hintsWithoutArtifacts(
    collected: CollectedProfile,
    failed: boolean,
    warnings: readonly DiagnosticsWarning[],
    error: unknown,
  ): string[] {
    if (!failed && warnings.length === 0) return [];
    return remediationHints({ profile: collected.profile, error, warnings });
  }

  async #writeArtifacts(
    collected: CollectedProfile,
    test: TestMetadata,
    warnings: readonly DiagnosticsWarning[],
    error: unknown,
  ): Promise<AnvilTestReport> {
    const { configuration } = this;
    const { profile } = collected;
    const transactions = profile.gas.transactions;
    const mined = transactions
      .filter(
        (tx) =>
          tx.hash && (tx.status === "success" || tx.status === "reverted"),
      )
      .map((tx) => tx.hash as Hex);

    const node = await this.#queryNode(configuration.verbosity);
    const traces = collected.callTraces;
    if (configuration.verbosity !== "minimal") {
      const limit = configuration.gas
        ? Math.max(configuration.gas.maxTracedTransactions, 1)
        : 20;
      await fetchCallTraces(this.#rpc, mined.slice(0, limit), traces);
    }

    const log = await this.#context
      .readLogs(configuration.logLines)
      .catch(
        (cause: unknown) =>
          `(could not read the node's log: ${messageOf(cause)})`,
      );
    const quietLogs = this.#context.anvil.quiet;
    const { state, stateError } = configuration.stateDump
      ? await this.#dumpState()
      : {};

    const directory = path.join(configuration.outputDir, ...test.id.split("/"));
    const hints = remediationHints({
      profile,
      error,
      warnings,
      pool: node.pool,
      quietLogs,
      traceFiles: traces.size > 0,
    });
    const nodeMetadata = this.#node(node.blockNumber);
    const report = this.#report(profile, test, warnings, hints, {
      node: nodeMetadata,
      artifactsDir: shownDirectory(directory),
    });

    const json = (value: unknown) => `${safeJson(value, 2)}\n`;
    const files: Record<string, string | Buffer> = {
      "report.json": json(report),
      "anvil.log": log,
      "txpool.json": json(node.txpool),
      "node.json": json({
        command: this.#context.anvil.command,
        ...node.info,
      }),
    };
    const receipts: Record<string, RawReceipt | undefined> = {};
    for (const hash of mined)
      receipts[hash] = this.#recorder.cachedReceipt(hash);
    if (mined.length > 0) files["receipts.json"] = json(receipts);
    for (const [hash, frame] of traces)
      files[`traces/${hash}.call.json`] = json(frame);
    for (const [hash, steps] of collected.structLogs) {
      files[`traces/${hash}.opcodes.json`] = json(steps);
    }
    if (state) files["state.json"] = state;

    const excerpt = relevantLogLines(
      log,
      transactions
        .map((tx) => tx.hash)
        .filter((hash): hash is Hex => Boolean(hash)),
    );
    files["summary.txt"] = artifactsSummary(report, {
      excerpt,
      logLines: configuration.logLines,
      quietLogs,
      receipts: mined.length > 0,
      callTraces: traces.size > 0,
      opcodeTraces: collected.structLogs.size > 0,
      state: Boolean(state),
      stateError,
    });
    try {
      writeFiles(directory, files);
    } catch (cause: unknown) {
      this.#stderr(
        `[anvil-diagnostics] could not write artifacts to ${directory}: ${messageOf(cause)}\n`,
      );
      return this.#report(profile, test, warnings, hints, {
        node: nodeMetadata,
      });
    }
    return report;
  }

  /** Pool, node info and metadata, block number and client version, in one batch. */
  async #queryNode(verbosity: DiagnosticsConfiguration["verbosity"]): Promise<{
    pool?: { pending: number; queued: number };
    blockNumber?: number;
    txpool: Record<string, unknown>;
    info: { nodeInfo: unknown; metadata: unknown };
  }> {
    const [
      status,
      nodeInfo,
      metadata,
      blockNumber,
      clientVersion,
      content,
      inspect,
    ] = await this.#rpc([
      { method: "txpool_status" },
      { method: "anvil_nodeInfo" },
      { method: "anvil_metadata" },
      { method: "eth_blockNumber" },
      { method: "web3_clientVersion" },
      ...(verbosity === "minimal" ? [] : [{ method: "txpool_content" }]),
      ...(verbosity === "debug" ? [{ method: "txpool_inspect" }] : []),
    ]);
    if (typeof clientVersion.result === "string")
      this.#clientVersion = clientVersion.result;
    const poolStatus = status.result as
      { pending?: Hex; queued?: Hex } | undefined;
    return {
      ...(poolStatus
        ? {
            pool: {
              pending: Number(BigInt(poolStatus.pending ?? "0x0")),
              queued: Number(BigInt(poolStatus.queued ?? "0x0")),
            },
          }
        : {}),
      ...(typeof blockNumber.result === "string"
        ? { blockNumber: Number(BigInt(blockNumber.result)) }
        : {}),
      txpool: {
        status: status.result ?? status.error,
        ...(content ? { content: content.result ?? content.error } : {}),
        ...(inspect ? { inspect: inspect.result ?? inspect.error } : {}),
      },
      info: {
        nodeInfo: nodeInfo.result ?? nodeInfo.error,
        metadata: metadata.result ?? metadata.error,
      },
    };
  }

  async #dumpState(): Promise<{ state?: Buffer; stateError?: string }> {
    const [dump] = await this.#rpc([{ method: "anvil_dumpState" }]);
    try {
      if (typeof dump.result !== "string")
        throw new Error(dump.error?.message ?? "no state");
      return { state: this.#context.decodeState(dump.result as HexString) };
    } catch (cause: unknown) {
      return { stateError: messageOf(cause) };
    }
  }

  #export(
    report: AnvilSuiteReport,
    formats: readonly DiagnosticsReportFormat[],
    directory: string,
  ): string[] {
    const base =
      this.#suiteInstance > 1
        ? `suite-report-${this.#suiteInstance}`
        : "suite-report";
    const files: Record<string, string> = {};
    if (formats.includes("json"))
      files[`${base}.json`] = `${safeJson(report, 2)}\n`;
    if (formats.includes("text"))
      files[`${base}.txt`] = `${formatReport(report)}\n`;
    const written: string[] = [];
    for (const [name, content] of Object.entries(files)) {
      const target = path.join(directory, name);
      try {
        fs.mkdirSync(directory, { recursive: true });
        fs.writeFileSync(target, content);
        written.push(target);
      } catch (cause: unknown) {
        this.#stderr(
          `[anvil-diagnostics] could not write ${target}: ${messageOf(cause)}\n`,
        );
      }
    }
    return written;
  }

  #announceFailure(report: AnvilTestReport): void {
    const { configuration } = this;
    const summary = path.join(report.artifactsDir ?? "", "summary.txt");
    if (configuration.console !== "silent") {
      const lines = [
        `[anvil-diagnostics] ✖ ${report.test.name} — artifacts: ${summary}`,
        ...report.hints
          .slice(0, 4)
          .map((hint, index) => `  ${index + 1}. ${hint}`),
        `  gas ${report.gas.total.toLocaleString("en-US")} in ${report.gas.transactions.length} tx ` +
          `(${report.gas.reverted} reverted, ${report.gas.rejected} rejected) · ` +
          `${report.rpc.total} JSON-RPC calls (${report.rpc.errors} failed)`,
      ];
      this.#stderr(`${lines.join("\n")}\n`);
    }
    if (configuration.githubActions) {
      this.#stdout(
        annotation(
          "error",
          [
            `Artifacts: ${report.artifactsDir}`,
            ...report.hints.slice(0, 3),
          ].join("\n"),
          {
            title: `Anvil diagnostics: ${report.test.name}`,
            file: report.test.file,
          },
        ),
      );
    }
  }

  #warn(warning: DiagnosticsWarning, file?: string): void {
    if (this.configuration.console !== "silent") {
      this.#stderr(`[anvil-diagnostics] ⚠ ${warning.message}\n`);
    }
    if (this.configuration.githubActions) {
      this.#stdout(
        annotation("warning", warning.message, {
          title: `Anvil budget: ${warning.threshold}`,
          file,
        }),
      );
    }
  }

  #stderr(text: string): void {
    (this.#context.output?.stderr ?? ((t: string) => process.stderr.write(t)))(
      text,
    );
  }

  #stdout(text: string): void {
    (this.#context.output?.stdout ?? ((t: string) => process.stdout.write(t)))(
      text,
    );
  }
}
