/**
 * Report shapes of the diagnostics: plain JSON-compatible data (gas as
 * numbers, wei as decimal strings), so `JSON.stringify(report)` just works.
 */
import type { Address, Hex } from "viem";

/** Version of the report layout; bumped on breaking changes. */
export const DIAGNOSTICS_SCHEMA_VERSION = 1;

/** Outcome of a test as seen by the diagnostics. */
export type TestStatus = "passed" | "failed" | "unknown";

/** A decoded revert: custom error, `Error(string)` or `Panic(uint256)`. */
export interface RevertInfo {
  /** Human readable reason, e.g. `InsufficientAllowance(0x…, 0, 1)`. */
  readonly reason: string;
  /** Error name when decoded (`"Error"`, `"Panic"` or a custom error). */
  readonly errorName?: string;
  /** Decoded arguments, as strings. */
  readonly args?: readonly string[];
  /** Raw revert data. */
  readonly data?: Hex;
}

/** Gas of one opcode within a transaction or a test. */
export interface OpcodeGas {
  /** Opcode name, e.g. `SSTORE`. */
  readonly op: string;
  /** Times it ran. */
  readonly count: number;
  /** Gas it cost itself (for calls/creates: without the callee's execution). */
  readonly gas: number;
  /** Share of the execution gas, 0–1. */
  readonly share: number;
}

/** Opcode-level gas of one transaction (needs anvil's `--steps-tracing`). */
export interface OpcodeGasProfile {
  /** Gas spent executing opcodes. */
  readonly executionGas: number;
  /** `gasUsed - executionGas`: intrinsic cost (21 000 + calldata) minus refunds. */
  readonly intrinsicGas: number;
  /** EVM steps executed. */
  readonly steps: number;
  /** The expensive opcodes, most gas first. */
  readonly opcodes: readonly OpcodeGas[];
}

/** A transaction sent during a test (or a send the node refused). */
export interface TransactionGas {
  /** Hash; `undefined` for `rejected` sends. */
  readonly hash?: Hex;
  /** `rejected`: the node refused the send (e.g. it would revert, bad nonce). */
  readonly status: "success" | "reverted" | "pending" | "rejected";
  /** JSON-RPC method that sent it, e.g. `eth_sendTransaction`. */
  readonly method: string;
  readonly from?: Address;
  readonly to?: Address | null;
  /** Address of a deployed contract. */
  readonly contractAddress?: Address;
  /** Called function, e.g. `deposit(uint256)`, or its selector; `deploy` for deployments. */
  readonly function?: string;
  /** Gas used (0 while pending or when rejected). */
  readonly gasUsed: number;
  /** Gas limit of the transaction, when known. */
  readonly gasLimit?: number;
  /** Effective gas price in wei (decimal string). */
  readonly effectiveGasPrice?: string;
  /** `gasUsed × effectiveGasPrice` in wei (decimal string). */
  readonly fee?: string;
  readonly blockNumber?: number;
  /** Why it reverted (mined reverts) or was rejected. */
  readonly revert?: RevertInfo;
  /** The node's error for `rejected` sends. */
  readonly error?: string;
  /** Opcode-level gas, when opcode profiling ran. */
  readonly opcodes?: OpcodeGasProfile;
}

/** Whether opcode-level gas was collected, and why not. */
export type OpcodeProfilingStatus =
  | "collected"
  /** Disabled by `withGasProfiling({ opcodes: false })`. */
  | "off"
  /** anvil runs without `--steps-tracing` (`evm.withStepsTracing()`). */
  | "unavailable"
  /** No mined transaction to trace. */
  | "none";

/** Gas used by the transactions of a test or operation. */
export interface GasProfile {
  /** Gas used by all mined transactions (successful and reverted). */
  readonly total: number;
  /** Sum of the fees in wei (decimal string). */
  readonly totalFee: string;
  readonly succeeded: number;
  readonly reverted: number;
  readonly pending: number;
  readonly rejected: number;
  /** Every transaction, in the order they were sent. */
  readonly transactions: readonly TransactionGas[];
  /** Expensive opcodes over all traced transactions, most gas first. */
  readonly opcodes: readonly OpcodeGas[];
  readonly opcodeProfiling: OpcodeProfilingStatus;
}

/** Calls of one JSON-RPC method. */
export interface RpcMethodStats {
  readonly method: string;
  readonly count: number;
  /** Calls answered with an error. */
  readonly errors: number;
  /** Total time in ms. */
  readonly totalMs: number;
  /** Slowest call in ms. */
  readonly maxMs: number;
}

/** The same method with the same params, called more than once. */
export interface DuplicateRpcCall {
  readonly method: string;
  /** The params as JSON (truncated). */
  readonly params: string;
  /** Times it was called. */
  readonly count: number;
}

/** A failed JSON-RPC call, with its decoded revert when it reverted. */
export interface RpcFailure {
  readonly method: string;
  readonly code?: number;
  readonly message: string;
  readonly revert?: RevertInfo;
}

/** One recorded JSON-RPC call (the per-test call log). */
export interface RpcCallRecord {
  /** Position in the scope, from 1. */
  readonly seq: number;
  readonly method: string;
  /** Milliseconds since the scope began. */
  readonly atMs: number;
  readonly durationMs: number;
  readonly ok: boolean;
  readonly error?: string;
  /** Params, when `withRpcProfiling({ recordParams: true })` or `debug` verbosity. */
  readonly params?: unknown;
}

/** JSON-RPC volume of a test or operation. */
export interface RpcProfile {
  /** Calls sent to the node. */
  readonly total: number;
  readonly errors: number;
  /** Time spent waiting for the node, in ms. */
  readonly totalMs: number;
  /** Per method, most calls first. */
  readonly methods: readonly RpcMethodStats[];
  /** Identical calls made more than once, most repeated first. */
  readonly duplicates: readonly DuplicateRpcCall[];
  /** Calls that repeated an earlier identical call: `Σ (count - 1)`. */
  readonly duplicateCalls: number;
  /** Failed calls (capped), with decoded reverts. */
  readonly failures: readonly RpcFailure[];
  /** The call log (capped by `maxRecordedCalls`; empty when not kept). */
  readonly calls: readonly RpcCallRecord[];
}

/** Gas and JSON-RPC profile of a test, an operation or a suite's setup. */
export interface AnvilProfile {
  /** Test or operation name. */
  readonly name: string;
  readonly durationMs: number;
  readonly gas: GasProfile;
  readonly rpc: RpcProfile;
}

/** A threshold that was exceeded. */
export interface DiagnosticsWarning {
  /** The {@link DiagnosticsThresholds} key, e.g. `gasPerTest`. */
  readonly threshold: string;
  readonly message: string;
  readonly limit: number;
  readonly actual: number;
}

/** Identifies the test run, for correlating artifacts (CI run, worker, process). */
export interface RunMetadata {
  /** `ANVIL_DIAGNOSTICS_RUN_ID`, the GitHub run id-attempt, or a local id. */
  readonly id: string;
  /** `github-actions` on GitHub, otherwise `local` (or `ci`). */
  readonly environment: "github-actions" | "ci" | "local";
  /** Link to the CI run, when known. */
  readonly url?: string;
  /** Commit, when known (`GITHUB_SHA`). */
  readonly commit?: string;
  /** Branch or ref, when known. */
  readonly ref?: string;
  /** Jest worker id, when running in a worker. */
  readonly worker?: string;
  readonly pid: number;
  readonly node: string;
}

/** The node a report was collected from. */
export interface NodeMetadata {
  readonly rpcUrl: string;
  readonly chainId: number;
  /** Container id (or process id of a local runtime). */
  readonly containerId: string;
  /** anvil command line. */
  readonly command: string;
  /** `web3_clientVersion`, when collected. */
  readonly clientVersion?: string;
  /** Block number when the report was collected. */
  readonly blockNumber?: number;
  readonly forking: boolean;
  readonly stepsTracing: boolean;
}

/** The test a report belongs to. */
export interface TestMetadata {
  /** Stable id: `<suite>/<test>` slug, also the artifacts folder. */
  readonly id: string;
  /** Full test name, e.g. `vault > rejects early withdrawals`. */
  readonly name: string;
  /** Test file, relative to the working directory, when known. */
  readonly file?: string;
  readonly status: TestStatus;
  /** Retry attempt (Jest `retryTimes`), from 1. */
  readonly attempt: number;
  /** Error of a failed test. */
  readonly error?: {
    readonly name: string;
    readonly message: string;
    readonly stack?: string;
  };
  /** ISO timestamps. */
  readonly startedAt: string;
  readonly endedAt: string;
  readonly durationMs: number;
}

/** Per-test report: gas, JSON-RPC volume, warnings and remediation hints. */
export interface AnvilTestReport extends AnvilProfile {
  readonly schemaVersion: typeof DIAGNOSTICS_SCHEMA_VERSION;
  readonly test: TestMetadata;
  readonly run: RunMetadata;
  readonly node: NodeMetadata;
  /** Exceeded thresholds. */
  readonly warnings: readonly DiagnosticsWarning[];
  /** What to look at or change to fix the failure, most specific first. */
  readonly hints: readonly string[];
  /** Folder with the failure artifacts, when written. */
  readonly artifactsDir?: string;
}

/** Per-test line of a suite report. */
export interface SuiteTestSummary {
  readonly id: string;
  readonly name: string;
  readonly status: TestStatus;
  readonly durationMs: number;
  readonly gas: number;
  readonly transactions: number;
  readonly revertedTransactions: number;
  readonly rpcCalls: number;
  readonly duplicateRpcCalls: number;
  readonly warnings: number;
  readonly artifactsDir?: string;
}

/** Suite (test file) aggregates over its tests, plus the calls outside tests. */
export interface AnvilSuiteReport {
  readonly schemaVersion: typeof DIAGNOSTICS_SCHEMA_VERSION;
  /** Suite name: the test file, relative to the working directory, when known. */
  readonly suite: string;
  readonly run: RunMetadata;
  readonly node: NodeMetadata;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly tests: {
    readonly total: number;
    readonly passed: number;
    readonly failed: number;
    readonly unknown: number;
  };
  readonly gas: {
    /** Gas of all tests' transactions. */
    readonly total: number;
    readonly averagePerTest: number;
    readonly maxPerTest: number;
    readonly transactions: number;
    readonly reverted: number;
    /** Expensive opcodes over all tests, most gas first. */
    readonly opcodes: readonly OpcodeGas[];
  };
  /** JSON-RPC volume of all tests (calls outside tests are in `outsideTests`). */
  readonly rpc: {
    readonly total: number;
    readonly errors: number;
    readonly averagePerTest: number;
    readonly maxPerTest: number;
    readonly duplicateCalls: number;
    readonly methods: readonly RpcMethodStats[];
  };
  /** Setup, hooks and other calls outside tests. */
  readonly outsideTests: AnvilProfile;
  readonly testReports: readonly SuiteTestSummary[];
  /** Test and suite threshold warnings. */
  readonly warnings: readonly DiagnosticsWarning[];
}
