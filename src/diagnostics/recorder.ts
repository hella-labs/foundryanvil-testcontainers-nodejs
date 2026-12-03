/**
 * Records every JSON-RPC call of a node's clients into **scopes**:
 *
 * - an explicit scope (`runTest()` / `measure()`), tracked with
 *   `AsyncLocalStorage`, so concurrent tests and operations never see each
 *   other's calls;
 * - otherwise the current test (between `beginTest()` and `endTest()`);
 * - otherwise the suite scope (setup, hooks, anything outside tests).
 *
 * An operation scope (`measure()`) also reports to the scope it runs in.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { performance } from "node:perf_hooks";
import { type Address, type Hex, isHex, parseTransaction } from "viem";
import { messageOf, revertDataOf, rpcCodeOf } from "./decode";
import type { RpcCallRecord } from "./types";

/** @internal A finished JSON-RPC call, as seen by the transport. */
export interface RpcEvent {
  readonly method: string;
  readonly params: unknown;
  /** `performance.now()` when it was sent. */
  readonly startedAt: number;
  readonly durationMs: number;
  readonly ok: boolean;
  readonly result?: unknown;
  readonly error?: unknown;
}

/** @internal A receipt as returned by the node (hex quantities). */
export interface RawReceipt {
  readonly transactionHash: Hex;
  readonly status: Hex;
  readonly gasUsed: Hex;
  readonly effectiveGasPrice?: Hex;
  readonly blockNumber?: Hex;
  readonly from?: Address;
  readonly to?: Address | null;
  readonly contractAddress?: Address | null;
}

/** @internal A transaction sent in a scope. */
export interface TrackedTransaction {
  readonly method: string;
  readonly hash?: Hex;
  readonly from?: Address;
  readonly to?: Address | null;
  readonly data?: Hex;
  readonly gasLimit?: number;
  /** Rejected sends: the node's error. */
  readonly error?: string;
  readonly code?: number;
  readonly revertData?: Hex;
}

/** @internal A failed call. */
export interface RecordedFailure {
  readonly method: string;
  readonly code?: number;
  readonly message: string;
  readonly revertData?: Hex;
}

/** Methods whose result is the hash of a sent transaction. */
const HASH_METHODS = new Set([
  "eth_sendTransaction",
  "wallet_sendTransaction",
  "eth_sendRawTransaction",
  "eth_sendUnsignedTransaction",
]);
/** Methods that send a transaction. */
const SEND_METHODS = new Set([
  ...HASH_METHODS,
  "eth_sendRawTransactionSync",
  "eth_sendTransactionSync",
]);
/** Successful calls after which cached receipts may be stale. */
const REWINDING_METHODS = new Set([
  "evm_revert",
  "anvil_revert",
  "anvil_reset",
  "hardhat_reset",
  "anvil_rollback",
  "anvil_reorg",
  "anvil_loadState",
]);

const MAX_FAILURES = 50;
const MAX_DUPLICATE_KEYS = 10_000;
const MAX_CACHED_RECEIPTS = 10_000;

/** @internal JSON with bigints as strings. */
export function safeJson(value: unknown, space?: number): string {
  try {
    // Fast path: JSON-RPC params are already hex-encoded (no replacer calls).
    return JSON.stringify(value, undefined, space) ?? "undefined";
  } catch {
    return (
      JSON.stringify(
        value,
        (_key, inner: unknown) =>
          typeof inner === "bigint" ? inner.toString() : inner,
        space,
      ) ?? "undefined"
    );
  }
}

function quantity(value: unknown): number | undefined {
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string" && isHex(value) && value.length > 2) {
    return Number(BigInt(value));
  }
  return undefined;
}

function requestFields(params: unknown): Omit<TrackedTransaction, "method"> {
  const [first] = Array.isArray(params) ? (params as unknown[]) : [];
  if (typeof first === "string" && isHex(first)) {
    // Raw transaction: recipient, data and gas are in the payload.
    try {
      const parsed = parseTransaction(first);
      return {
        to: parsed.to ?? null,
        data: parsed.data,
        gasLimit: quantity(parsed.gas),
      };
    } catch {
      return {};
    }
  }
  if (first && typeof first === "object") {
    const request = first as Record<string, unknown>;
    const data = (request.data ?? request.input) as Hex | undefined;
    return {
      from: request.from as Address | undefined,
      to: (request.to as Address | undefined) ?? null,
      data: typeof data === "string" ? data : undefined,
      gasLimit: quantity(request.gas),
    };
  }
  return {};
}

/** @internal Calls, transactions and failures of a test, operation or suite. */
export class ProfileScope {
  public startedAt = new Date();
  public startedAtMs = performance.now();
  public total = 0;
  public errors = 0;
  public totalMs = 0;
  public readonly methods = new Map<
    string,
    { count: number; errors: number; totalMs: number; maxMs: number }
  >();
  public readonly duplicates = new Map<
    string,
    { method: string; params: string; count: number }
  >();
  public readonly calls: RpcCallRecord[] = [];
  public readonly failures: RecordedFailure[] = [];
  public readonly transactions: TrackedTransaction[] = [];

  constructor(
    public readonly name: string,
    public readonly kind: "suite" | "test" | "operation",
    public readonly parent?: ProfileScope,
  ) {}

  /** Clears everything recorded so far (the scope keeps running). */
  public reset(): void {
    this.total = 0;
    this.errors = 0;
    this.totalMs = 0;
    this.methods.clear();
    this.duplicates.clear();
    this.calls.length = 0;
    this.failures.length = 0;
    this.transactions.length = 0;
    this.startedAtMs = performance.now();
    this.startedAt = new Date();
  }

  /** @internal */
  public add(event: RpcEvent, options: RecorderOptions): void {
    if (options.rpc) this.addCall(event, options);
    if (options.transactions) this.addTransaction(event);
  }

  private addCall(event: RpcEvent, options: RecorderOptions): void {
    const { method, durationMs, ok } = event;
    this.total += 1;
    this.totalMs += durationMs;
    const stats = this.methods.get(method) ?? {
      count: 0,
      errors: 0,
      totalMs: 0,
      maxMs: 0,
    };
    stats.count += 1;
    stats.totalMs += durationMs;
    stats.maxMs = Math.max(stats.maxMs, durationMs);
    if (!ok) {
      stats.errors += 1;
      this.errors += 1;
      if (this.failures.length < MAX_FAILURES) {
        this.failures.push({
          method,
          code: rpcCodeOf(event.error),
          message: messageOf(event.error),
          revertData: revertDataOf(event.error),
        });
      }
    }
    this.methods.set(method, stats);

    const params = safeJson(event.params ?? []);
    const key = `${method} ${params}`;
    const duplicate = this.duplicates.get(key);
    if (duplicate) duplicate.count += 1;
    else if (this.duplicates.size < MAX_DUPLICATE_KEYS) {
      this.duplicates.set(key, {
        method,
        params: params.length > 200 ? `${params.slice(0, 197)}...` : params,
        count: 1,
      });
    }

    if (this.calls.length < options.maxRecordedCalls) {
      this.calls.push({
        seq: this.total,
        method,
        atMs: Math.max(0, Math.round(event.startedAt - this.startedAtMs)),
        durationMs: Math.round(durationMs * 100) / 100,
        ok,
        ...(ok ? {} : { error: messageOf(event.error) }),
        ...(options.recordParams ? { params: event.params } : {}),
      });
    }
  }

  private addTransaction(event: RpcEvent): void {
    const { method, ok, result, params } = event;
    if (!SEND_METHODS.has(method)) return;
    if (ok) {
      const hash =
        typeof result === "string"
          ? result
          : (result as { transactionHash?: unknown } | null)?.transactionHash;
      if (typeof hash === "string" && isHex(hash)) {
        this.transactions.push({
          method,
          hash: hash,
          ...requestFields(params),
        });
      }
      return;
    }
    this.transactions.push({
      method,
      ...requestFields(params),
      error: messageOf(event.error),
      code: rpcCodeOf(event.error),
      revertData: revertDataOf(event.error),
    });
  }
}

/** @internal What the recorder keeps. */
export interface RecorderOptions {
  /** Count calls (JSON-RPC profiling). */
  readonly rpc: boolean;
  /** Track sent transactions (gas profiling). */
  readonly transactions: boolean;
  readonly recordParams: boolean;
  readonly maxRecordedCalls: number;
}

/** @internal Routes recorded calls to scopes; caches receipts. */
export class RpcRecorder {
  private readonly storage = new AsyncLocalStorage<ProfileScope>();
  private readonly receiptCache = new Map<Hex, RawReceipt>();
  public readonly suite: ProfileScope;
  private currentTest?: ProfileScope;

  constructor(
    private readonly options: RecorderOptions,
    suiteName = "outside tests",
  ) {
    this.suite = new ProfileScope(suiteName, "suite");
  }

  /** The sequential test scope, if a test is running. */
  public get current(): ProfileScope | undefined {
    return this.currentTest;
  }

  /** Where a call made now is recorded. */
  public activeScope(): ProfileScope {
    return this.storage.getStore() ?? this.currentTest ?? this.suite;
  }

  /** Starts the sequential test scope (replacing any open one). */
  public beginTest(name: string): ProfileScope {
    this.currentTest = new ProfileScope(name, "test");
    return this.currentTest;
  }

  /** Ends the sequential test scope and returns it. */
  public takeTest(): ProfileScope | undefined {
    const scope = this.currentTest;
    this.currentTest = undefined;
    return scope;
  }

  /** Runs `fn` with every call it makes recorded in `scope` (and its parents). */
  public run<T>(scope: ProfileScope, fn: () => T): T {
    return this.storage.run(scope, fn);
  }

  /** Records a finished call. Never throws: diagnostics must not break tests. */
  public record(event: RpcEvent): void {
    try {
      if (event.ok) this.observe(event);
      for (
        let scope: ProfileScope | undefined = this.activeScope();
        scope;
        scope = scope.parent
      ) {
        scope.add(event, this.options);
      }
    } catch {
      // best effort
    }
  }

  /** Receipt seen for `hash` since the chain last rewound. */
  public cachedReceipt(hash: Hex): RawReceipt | undefined {
    return this.receiptCache.get(hash.toLowerCase() as Hex);
  }

  /** Remembers a receipt (also used for receipts fetched by the diagnostics). */
  public cacheReceipt(receipt: RawReceipt): void {
    if (this.receiptCache.size >= MAX_CACHED_RECEIPTS)
      this.receiptCache.clear();
    this.receiptCache.set(
      receipt.transactionHash.toLowerCase() as Hex,
      receipt,
    );
  }

  private observe({ method, result }: RpcEvent): void {
    if (REWINDING_METHODS.has(method)) {
      this.receiptCache.clear();
      return;
    }
    if (
      (method === "eth_getTransactionReceipt" ||
        method === "eth_sendRawTransactionSync" ||
        method === "eth_sendTransactionSync") &&
      result &&
      typeof result === "object" &&
      typeof (result as RawReceipt).transactionHash === "string" &&
      typeof (result as RawReceipt).status === "string"
    ) {
      this.cacheReceipt(result as RawReceipt);
    }
  }
}
