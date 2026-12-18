/**
 * Turns a scope's recorded calls and transactions into an {@link AnvilProfile}:
 * receipts (cached ones first, the rest in one batch), call traces of reverted
 * transactions (for the revert reason) and opcode traces when anvil runs
 * with `--steps-tracing`.
 */
import { performance } from "node:perf_hooks";
import type { Hex } from "viem";
import type { AbiRegistry } from "./decode";
import type { DiagnosticsConfiguration } from "./diagnostics-options";
import {
  mergeOpcodeTotals,
  type OpcodeTotals,
  profileOpcodes,
  type StructLog,
  topOpcodes,
} from "./opcodes";
import type { RawRpc } from "./raw-rpc";
import type {
  ProfileScope,
  RawReceipt,
  RpcRecorder,
  TrackedTransaction,
} from "./recorder";
import type {
  AnvilProfile,
  GasProfile,
  OpcodeProfilingStatus,
  RevertInfo,
  RpcProfile,
  TransactionGas,
} from "./types";

/** @internal A frame of geth's `callTracer`. */
export interface CallFrame {
  readonly type?: string;
  readonly from?: string;
  readonly to?: string;
  readonly input?: Hex;
  readonly output?: Hex;
  readonly error?: string;
  readonly revertReason?: string;
  readonly gasUsed?: Hex;
  readonly calls?: readonly CallFrame[];
}

/** @internal What collecting needs. */
export interface CollectContext {
  readonly rpc: RawRpc;
  readonly recorder: RpcRecorder;
  readonly registry: AbiRegistry;
  readonly configuration: DiagnosticsConfiguration;
  /** anvil runs with `--steps-tracing`. */
  readonly stepsTracing: boolean;
}

/** @internal A profile plus the traces fetched for it (reused by artifacts). */
export interface CollectedProfile {
  readonly profile: AnvilProfile;
  readonly callTraces: Map<Hex, CallFrame>;
  /** Opcode steps of reverted transactions (when `keepStructLogs`). */
  readonly structLogs: Map<Hex, readonly StructLog[]>;
  readonly opcodeTotals: OpcodeTotals;
}

const OPCODE_TRACE_OPTIONS = {
  disableStack: true,
  disableStorage: true,
  enableMemory: false,
};

function num(hex: Hex | undefined | null): number | undefined {
  return typeof hex === "string" && hex.length > 2
    ? Number(BigInt(hex))
    : undefined;
}

/** @internal The deepest failing frame's revert data, or its error. */
export function revertOf(
  frame: CallFrame | undefined,
  registry: AbiRegistry,
): RevertInfo | undefined {
  if (!frame) return undefined;
  const decoded = registry.decodeRevert(frame.output);
  if (decoded) return decoded;
  const failedChild = frame.calls?.find((call) => call.error);
  const inner = failedChild ? revertOf(failedChild, registry) : undefined;
  if (inner) return inner;
  if (frame.revertReason) return { reason: frame.revertReason };
  if (
    frame.error === "execution reverted" &&
    (!frame.output || frame.output === "0x")
  ) {
    return {
      reason:
        "execution reverted without data (a require() or revert() without a message, or a failed low-level call)",
    };
  }
  return frame.error ? { reason: frame.error } : undefined;
}

/** @internal JSON-RPC profile of a scope. */
export function summarizeRpc(
  scope: ProfileScope,
  registry: AbiRegistry,
): RpcProfile {
  const round = (ms: number) => Math.round(ms * 100) / 100;
  const duplicates = [...scope.duplicates.values()]
    .filter((entry) => entry.count > 1)
    .sort((a, b) => b.count - a.count || a.method.localeCompare(b.method));
  return {
    total: scope.total,
    errors: scope.errors,
    totalMs: round(scope.totalMs),
    methods: [...scope.methods.entries()]
      .map(([method, stats]) => ({
        method,
        count: stats.count,
        errors: stats.errors,
        totalMs: round(stats.totalMs),
        maxMs: round(stats.maxMs),
      }))
      .sort((a, b) => b.count - a.count || a.method.localeCompare(b.method)),
    duplicates: duplicates.map(({ method, params, count }) => ({
      method,
      params,
      count,
    })),
    duplicateCalls: duplicates.reduce((sum, entry) => sum + entry.count - 1, 0),
    failures: scope.failures.map(({ method, code, message, revertData }) => {
      const revert = registry.decodeRevert(revertData);
      return {
        method,
        ...(code === undefined ? {} : { code }),
        message,
        ...(revert ? { revert } : {}),
      };
    }),
    calls: [...scope.calls],
  };
}

/** @internal Fetches call traces (`callTracer`, with logs) of `hashes`. */
export async function fetchCallTraces(
  rpc: RawRpc,
  hashes: readonly Hex[],
  into: Map<Hex, CallFrame> = new Map(),
): Promise<Map<Hex, CallFrame>> {
  const missing = hashes.filter((hash) => !into.has(hash));
  const answers = await rpc(
    missing.map((hash) => ({
      method: "debug_traceTransaction",
      params: [hash, { tracer: "callTracer", tracerConfig: { withLog: true } }],
    })),
  );
  answers.forEach(({ result }, index) => {
    if (result && typeof result === "object") {
      into.set(missing[index], result);
    }
  });
  return into;
}

/** @internal Fetches opcode steps of `hashes` (needs `--steps-tracing`). */
export async function fetchStructLogs(
  rpc: RawRpc,
  hashes: readonly Hex[],
): Promise<Map<Hex, readonly StructLog[]>> {
  const answers = await rpc(
    hashes.map((hash) => ({
      method: "debug_traceTransaction",
      params: [hash, OPCODE_TRACE_OPTIONS],
    })),
  );
  const logs = new Map<Hex, readonly StructLog[]>();
  answers.forEach(({ result }, index) => {
    const steps = (result as { structLogs?: StructLog[] } | undefined)
      ?.structLogs;
    if (Array.isArray(steps) && steps.length > 0)
      logs.set(hashes[index], steps);
  });
  return logs;
}

function emptyGas(status: OpcodeProfilingStatus): GasProfile {
  return {
    total: 0,
    totalFee: "0",
    succeeded: 0,
    reverted: 0,
    pending: 0,
    rejected: 0,
    transactions: [],
    opcodes: [],
    opcodeProfiling: status,
  };
}

type OpcodeProfile = ReturnType<typeof profileOpcodes>["profile"];

/** Each hash once, in the order sent; rejected sends (no hash) all kept. */
function uniqueTransactions(
  transactions: readonly TrackedTransaction[],
): TrackedTransaction[] {
  const seen = new Set<string>();
  return transactions.filter((tx) => {
    if (!tx.hash) return true;
    const key = tx.hash.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Receipts of the mined transactions: cached ones, then one batch for the rest. */
async function fetchReceipts(
  tracked: readonly TrackedTransaction[],
  recorder: CollectContext["recorder"],
  rpc: CollectContext["rpc"],
): Promise<Map<Hex, RawReceipt>> {
  const receipts = new Map<Hex, RawReceipt>();
  const missing: Hex[] = [];
  for (const { hash } of tracked) {
    if (!hash) continue;
    const cached = recorder.cachedReceipt(hash);
    if (cached) receipts.set(hash, cached);
    else missing.push(hash);
  }
  const answers = await rpc(
    missing.map((hash) => ({
      method: "eth_getTransactionReceipt",
      params: [hash],
    })),
  );
  answers.forEach(({ result }, index) => {
    const receipt = result as RawReceipt | null | undefined;
    if (receipt && typeof receipt.status === "string") {
      receipts.set(missing[index], receipt);
      recorder.cacheReceipt(receipt);
    }
  });
  return receipts;
}

function opcodeProfilingStatus(
  gasSettings: { readonly opcodes: unknown },
  stepsTracing: boolean | undefined,
  minedCount: number,
): OpcodeProfilingStatus {
  if (gasSettings.opcodes === false) return "off";
  if (!stepsTracing) return "unavailable";
  return minedCount === 0 ? "none" : "collected";
}

/** @internal Collects the gas and JSON-RPC profile of `scope`. */
export async function collectProfile(
  scope: ProfileScope,
  context: CollectContext,
  options: { keepStructLogs?: boolean } = {},
): Promise<CollectedProfile> {
  const { configuration, registry, recorder, rpc } = context;
  const callTraces = new Map<Hex, CallFrame>();
  const structLogs = new Map<Hex, readonly StructLog[]>();
  const opcodeTotals: OpcodeTotals = new Map();
  const durationMs = Math.round(performance.now() - scope.startedAtMs);
  const rpcProfile = summarizeRpc(scope, registry);

  const gasSettings = configuration.gas;
  if (gasSettings === false) {
    return {
      profile: {
        name: scope.name,
        durationMs,
        gas: emptyGas("off"),
        rpc: rpcProfile,
      },
      callTraces,
      structLogs,
      opcodeTotals,
    };
  }

  const tracked = uniqueTransactions(scope.transactions);
  const receipts = await fetchReceipts(tracked, recorder, rpc);

  const reverted = [...receipts.entries()]
    .filter(([, receipt]) => receipt.status === "0x0")
    .map(([hash]) => hash);
  if (reverted.length > 0) await fetchCallTraces(rpc, reverted, callTraces);

  const perTransaction = new Map<Hex, OpcodeProfile>();
  const status = opcodeProfilingStatus(
    gasSettings,
    context.stepsTracing,
    receipts.size,
  );
  if (status === "collected") {
    const traced = [...receipts.keys()].slice(
      0,
      gasSettings.maxTracedTransactions,
    );
    const logs = await fetchStructLogs(rpc, traced);
    for (const [hash, steps] of logs) {
      const gasUsed = num(receipts.get(hash)?.gasUsed) ?? 0;
      const { profile, totals } = profileOpcodes(
        steps,
        gasUsed,
        gasSettings.minOpcodeShare,
      );
      perTransaction.set(hash, profile);
      mergeOpcodeTotals(opcodeTotals, totals);
      if (options.keepStructLogs && receipts.get(hash)?.status === "0x0") {
        structLogs.set(hash, steps);
      }
    }
  }

  const transactions: TransactionGas[] = tracked.map((tx) =>
    describeTransaction(tx, tx.hash ? receipts.get(tx.hash) : undefined, {
      registry,
      callTraces,
      opcodes: tx.hash ? perTransaction.get(tx.hash) : undefined,
    }),
  );
  const executionGas = [...opcodeTotals.values()].reduce(
    (sum, { gas }) => sum + gas,
    0,
  );
  const gas: GasProfile = {
    total: transactions.reduce((sum, tx) => sum + tx.gasUsed, 0),
    totalFee: transactions
      .reduce((sum, tx) => sum + BigInt(tx.fee ?? "0"), 0n)
      .toString(),
    succeeded: transactions.filter((tx) => tx.status === "success").length,
    reverted: transactions.filter((tx) => tx.status === "reverted").length,
    pending: transactions.filter((tx) => tx.status === "pending").length,
    rejected: transactions.filter((tx) => tx.status === "rejected").length,
    transactions,
    opcodes: topOpcodes(opcodeTotals, executionGas, gasSettings.minOpcodeShare),
    opcodeProfiling: status,
  };
  return {
    profile: { name: scope.name, durationMs, gas, rpc: rpcProfile },
    callTraces,
    structLogs,
    opcodeTotals,
  };
}

/** What is known of a transaction whatever its status. */
function transactionBase(
  tx: TrackedTransaction,
  receipt: RawReceipt | undefined,
  registry: AbiRegistry,
) {
  // A recipient rules a deployment out; without one, the receipt decides.
  const deploy =
    tx.to === null ||
    (tx.to === undefined && Boolean(receipt?.contractAddress));
  const from = receipt?.from ?? tx.from;
  const to = receipt ? (receipt.to ?? null) : tx.to;
  const fn = deploy ? "deploy" : registry.functionName(tx.data);
  return {
    method: tx.method,
    ...(tx.hash ? { hash: tx.hash } : {}),
    ...(from ? { from } : {}),
    ...(tx.to !== undefined || receipt ? { to } : {}),
    ...(deploy && receipt?.contractAddress
      ? { contractAddress: receipt.contractAddress }
      : {}),
    ...(deploy || tx.data ? { function: fn } : {}),
    ...(tx.gasLimit === undefined ? {} : { gasLimit: tx.gasLimit }),
  };
}

function describeTransaction(
  tx: TrackedTransaction,
  receipt: RawReceipt | undefined,
  context: {
    registry: AbiRegistry;
    callTraces: Map<Hex, CallFrame>;
    opcodes?: NonNullable<TransactionGas["opcodes"]>;
  },
): TransactionGas {
  const { registry } = context;
  const base = transactionBase(tx, receipt, registry);
  if (!tx.hash) {
    const revert = registry.decodeRevert(tx.revertData);
    return {
      ...base,
      status: "rejected",
      gasUsed: 0,
      ...(tx.error ? { error: tx.error } : {}),
      ...(revert ? { revert } : {}),
    };
  }
  if (!receipt) return { ...base, status: "pending", gasUsed: 0 };
  const gasUsed = num(receipt.gasUsed) ?? 0;
  const price = receipt.effectiveGasPrice
    ? BigInt(receipt.effectiveGasPrice)
    : undefined;
  const reverted = receipt.status === "0x0";
  const revert = reverted
    ? (revertOf(context.callTraces.get(tx.hash), registry) ?? {
        reason: "reverted (no call trace available)",
      })
    : undefined;
  return {
    ...base,
    status: reverted ? "reverted" : "success",
    gasUsed,
    ...(price === undefined
      ? {}
      : {
          effectiveGasPrice: price.toString(),
          fee: (price * BigInt(gasUsed)).toString(),
        }),
    ...(num(receipt.blockNumber) === undefined
      ? {}
      : { blockNumber: num(receipt.blockNumber) }),
    ...(revert ? { revert } : {}),
    ...(context.opcodes ? { opcodes: context.opcodes } : {}),
  };
}
