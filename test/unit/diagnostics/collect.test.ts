import {
  encodeErrorResult,
  encodeFunctionData,
  type Hex,
  parseAbi,
} from "viem";
import { DiagnosticsOptions } from "../../../src";
import {
  type CallFrame,
  type CollectContext,
  collectProfile,
  revertOf,
  summarizeRpc,
} from "../../../src/diagnostics/collect";
import { AbiRegistry } from "../../../src/diagnostics/decode";
import type {
  RawRequest,
  RawResponse,
  RawRpc,
} from "../../../src/diagnostics/raw-rpc";
import {
  ProfileScope,
  type RawReceipt,
  type RecorderOptions,
  RpcRecorder,
} from "../../../src/diagnostics/recorder";

const ABI = parseAbi([
  "function deposit(uint256 amount)",
  "error Underfunded(uint256 available, uint256 needed)",
]);
const OPTIONS: RecorderOptions = {
  rpc: true,
  transactions: true,
  recordParams: false,
  maxRecordedCalls: 10,
};
const hash = (n: number): Hex => `0x${n.toString(16).padStart(64, "0")}`;
const TO = "0x1111111111111111111111111111111111111111";
const DEPOSIT = encodeFunctionData({
  abi: ABI,
  functionName: "deposit",
  args: [1n],
});
const UNDERFUNDED = encodeErrorResult({
  abi: ABI,
  errorName: "Underfunded",
  args: [1n, 5n],
});

const receipt = (
  h: Hex,
  status: Hex,
  gasUsed: Hex,
  extra: Partial<RawReceipt> = {},
): RawReceipt => ({
  transactionHash: h,
  status,
  gasUsed,
  effectiveGasPrice: "0x2",
  blockNumber: "0x7",
  from: "0xf39f",
  to: TO,
  ...extra,
});

/** A raw RPC that answers from `answers` and records every batch. */
function fakeRpc(answers: (request: RawRequest) => RawResponse) {
  const batches: RawRequest[][] = [];
  const rpc: RawRpc = (requests) => {
    if (requests.length > 0) batches.push([...requests]);
    return Promise.resolve(requests.map(answers));
  };
  return { rpc, batches };
}

function context(
  rpc: RawRpc,
  recorder: RpcRecorder,
  options: DiagnosticsOptions = new DiagnosticsOptions(),
  stepsTracing = false,
): CollectContext {
  return {
    rpc,
    recorder,
    registry: new AbiRegistry([ABI]),
    configuration: options.build(undefined, {}),
    stepsTracing,
  };
}

function send(
  scope: ProfileScope,
  h: Hex,
  data: Hex = DEPOSIT,
  to: string | null = TO,
) {
  scope.add(
    {
      method: "eth_sendTransaction",
      params: [{ from: "0xf39f", to: to ?? undefined, data, gas: "0x30000" }],
      startedAt: 0,
      durationMs: 1,
      ok: true,
      result: h,
    },
    OPTIONS,
  );
}

describe("collectProfile", () => {
  it("uses cached receipts and fetches the rest in one batch", async () => {
    const recorder = new RpcRecorder(OPTIONS);
    const scope = recorder.beginTest("t");
    send(scope, hash(1));
    send(scope, hash(2), "0x", null); // a deployment
    send(scope, hash(3));
    send(scope, hash(1)); // same hash again: counted once
    recorder.cacheReceipt(receipt(hash(1), "0x1", "0x5208"));
    const { rpc, batches } = fakeRpc(
      (request) =>
        request.params?.[0] === hash(2)
          ? {
              result: receipt(hash(2), "0x1", "0x186a0", {
                to: null,
                contractAddress: "0xc0de",
              }),
            }
          : { result: null }, // hash(3) is still pending
    );
    const { profile } = await collectProfile(scope, context(rpc, recorder));
    expect(batches).toEqual([
      [
        { method: "eth_getTransactionReceipt", params: [hash(2)] },
        { method: "eth_getTransactionReceipt", params: [hash(3)] },
      ],
    ]);
    expect(profile.gas).toMatchObject({
      total: 21_000 + 100_000,
      totalFee: String(2 * 121_000),
      succeeded: 2,
      pending: 1,
      opcodeProfiling: "unavailable",
    });
    expect(profile.gas.transactions).toEqual([
      expect.objectContaining({
        hash: hash(1),
        function: "deposit(uint256)",
        gasUsed: 21_000,
        fee: "42000",
        blockNumber: 7,
        gasLimit: 0x30000,
      }),
      expect.objectContaining({
        hash: hash(2),
        function: "deploy",
        contractAddress: "0xc0de",
        to: null,
      }),
      {
        method: "eth_sendTransaction",
        hash: hash(3),
        from: "0xf39f",
        to: TO,
        function: "deposit(uint256)",
        gasLimit: 0x30000,
        status: "pending",
        gasUsed: 0,
      },
    ]);
    expect(recorder.cachedReceipt(hash(2))).toBeDefined(); // cached for the next collection
  });

  it("costs no request when nothing was sent", async () => {
    const recorder = new RpcRecorder(OPTIONS);
    const { rpc, batches } = fakeRpc(() => ({ result: null }));
    const { profile } = await collectProfile(
      recorder.beginTest("t"),
      context(rpc, recorder, new DiagnosticsOptions(), true),
    );
    expect(batches).toEqual([]);
    expect(profile.gas.opcodeProfiling).toBe("none");
    expect(profile.name).toBe("t");
  });

  it("decodes reverts from call traces, and explains rejected sends", async () => {
    const recorder = new RpcRecorder(OPTIONS);
    const scope = recorder.beginTest("t");
    send(scope, hash(1));
    send(scope, hash(2));
    scope.add(
      {
        method: "eth_sendTransaction",
        params: [{ to: TO, data: DEPOSIT }],
        startedAt: 0,
        durationMs: 1,
        ok: false,
        error: { message: "execution reverted", code: 3, data: UNDERFUNDED },
      },
      OPTIONS,
    );
    recorder.cacheReceipt(
      receipt(hash(1), "0x0", "0x6000", { effectiveGasPrice: undefined }),
    );
    recorder.cacheReceipt(
      receipt(hash(2), "0x0", "0x6000", { blockNumber: undefined }),
    );
    const { rpc, batches } = fakeRpc((request) =>
      request.params?.[0] === hash(1)
        ? { result: { error: "execution reverted", output: UNDERFUNDED } }
        : { error: { message: "trace failed" } },
    );
    const { profile, callTraces } = await collectProfile(
      scope,
      context(rpc, recorder),
    );
    expect(batches[0].map((r) => r.method)).toEqual([
      "debug_traceTransaction",
      "debug_traceTransaction",
    ]);
    expect(batches[0][0].params?.[1]).toEqual({
      tracer: "callTracer",
      tracerConfig: { withLog: true },
    });
    expect(callTraces.size).toBe(1);
    const [first, second, rejected] = profile.gas.transactions;
    expect(first).toMatchObject({
      status: "reverted",
      revert: { reason: "Underfunded(1, 5)" },
    });
    expect(first.fee).toBeUndefined();
    expect(second).toMatchObject({
      revert: { reason: "reverted (no call trace available)" },
    });
    expect(second.blockNumber).toBeUndefined();
    expect(rejected).toMatchObject({
      status: "rejected",
      gasUsed: 0,
      error: "execution reverted",
      revert: { reason: "Underfunded(1, 5)" },
    });
    expect(profile.gas).toMatchObject({
      reverted: 2,
      rejected: 1,
      total: 2 * 0x6000,
    });
  });

  it("leaves out the recipient of a rejected raw send it cannot parse", async () => {
    const recorder = new RpcRecorder(OPTIONS);
    const scope = recorder.beginTest("t");
    scope.add(
      {
        method: "eth_sendRawTransaction",
        params: ["0x01"], // unparsable: recipient unknown
        startedAt: 0,
        durationMs: 1,
        ok: false,
        error: { message: "rlp: expected input list", code: -32602 },
      },
      OPTIONS,
    );
    const { rpc } = fakeRpc(() => ({ result: null }));
    const { profile } = await collectProfile(scope, context(rpc, recorder));
    const [rejected] = profile.gas.transactions;
    expect(rejected).toEqual({
      method: "eth_sendRawTransaction",
      status: "rejected",
      gasUsed: 0,
      error: "rlp: expected input list",
    });
  });

  it("profiles opcodes with --steps-tracing, up to the limit, keeping reverted steps on request", async () => {
    const recorder = new RpcRecorder(OPTIONS);
    const scope = recorder.beginTest("t");
    for (const n of [1, 2, 3]) send(scope, hash(n));
    recorder.cacheReceipt(receipt(hash(1), "0x0", "0xc350"));
    recorder.cacheReceipt(receipt(hash(2), "0x1", "0xc350"));
    recorder.cacheReceipt(receipt(hash(3), "0x1", "0xc350"));
    const steps = [
      { op: "SLOAD", gas: 100_000, gasCost: 2_100, depth: 1 },
      { op: "SSTORE", gas: 97_900, gasCost: 20_000, depth: 1 },
      { op: "STOP", gas: 77_900, gasCost: 0, depth: 1 },
    ];
    const isCallTrace = (request: RawRequest) =>
      typeof request.params?.[1] === "object" &&
      request.params[1] !== null &&
      "tracer" in request.params[1];
    const { rpc, batches } = fakeRpc((request) => {
      if (isCallTrace(request))
        return { result: { error: "execution reverted" } };
      if (request.params?.[0] === hash(2))
        return { result: { structLogs: [] } }; // nothing to profile
      return { result: { structLogs: steps } };
    });
    const options = new DiagnosticsOptions().withGasProfiling({
      maxTracedTransactions: 2,
    });
    const collected = await collectProfile(
      scope,
      context(rpc, recorder, options, true),
      {
        keepStructLogs: true,
      },
    );
    const opcodeBatch = batches.find((batch) => !isCallTrace(batch[0]))!;
    expect(opcodeBatch.map((r) => r.params?.[0])).toEqual([hash(1), hash(2)]);
    expect(opcodeBatch[0].params?.[1]).toEqual({
      disableStack: true,
      disableStorage: true,
      enableMemory: false,
    });
    const { gas } = collected.profile;
    expect(gas.opcodeProfiling).toBe("collected");
    expect(gas.transactions[0].opcodes).toEqual({
      executionGas: 22_100,
      intrinsicGas: 50_000 - 22_100,
      steps: 3,
      opcodes: [
        { op: "SSTORE", count: 1, gas: 20_000, share: 0.905 },
        { op: "SLOAD", count: 1, gas: 2_100, share: 0.095 },
      ],
    });
    expect(gas.transactions[1].opcodes).toBeUndefined();
    expect(gas.opcodes.map((op) => op.op)).toEqual(["SSTORE", "SLOAD"]);
    expect([...collected.structLogs.keys()]).toEqual([hash(1)]); // reverted only
    expect(collected.opcodeTotals.get("SSTORE")).toEqual({
      count: 1,
      gas: 20_000,
    });
  });

  it("reports opcode profiling as off, and everything empty without gas profiling", async () => {
    const recorder = new RpcRecorder(OPTIONS);
    const scope = recorder.beginTest("t");
    send(scope, hash(1));
    recorder.cacheReceipt(receipt(hash(1), "0x1", "0x5208"));
    const { rpc } = fakeRpc(() => ({ result: null }));
    const off = await collectProfile(
      scope,
      context(
        rpc,
        recorder,
        new DiagnosticsOptions().withGasProfiling({ opcodes: false }),
        true,
      ),
    );
    expect(off.profile.gas.opcodeProfiling).toBe("off");
    const none = await collectProfile(
      scope,
      context(rpc, recorder, new DiagnosticsOptions().withGasProfiling(false)),
    );
    expect(none.profile.gas).toEqual({
      total: 0,
      totalFee: "0",
      succeeded: 0,
      reverted: 0,
      pending: 0,
      rejected: 0,
      transactions: [],
      opcodes: [],
      opcodeProfiling: "off",
    });
  });
});

describe("revertOf", () => {
  const registry = new AbiRegistry([ABI]);

  it("prefers the frame's own data, then a failed callee, then the error", () => {
    expect(revertOf(undefined, registry)).toBeUndefined();
    expect(
      revertOf({ output: UNDERFUNDED, error: "execution reverted" }, registry)
        ?.reason,
    ).toBe("Underfunded(1, 5)");
    const nested: CallFrame = {
      error: "execution reverted",
      output: "0x",
      calls: [
        { error: undefined },
        { error: "execution reverted", output: UNDERFUNDED },
      ],
    };
    expect(revertOf(nested, registry)?.reason).toBe("Underfunded(1, 5)");
    expect(
      revertOf({ error: "execution reverted", revertReason: "nope" }, registry),
    ).toEqual({ reason: "nope" });
    expect(revertOf({ error: "execution reverted" }, registry)?.reason).toMatch(
      /^execution reverted without data \(a require\(\) or revert\(\) without a message/,
    );
    expect(revertOf({ error: "out of gas" }, registry)).toEqual({
      reason: "out of gas",
    });
    expect(revertOf({}, registry)).toBeUndefined();
  });
});

describe("summarizeRpc", () => {
  it("sorts methods and duplicates by count and decodes failures", () => {
    const scope = new ProfileScope("t", "test");
    const add = (
      method: string,
      params: unknown[] = [],
      ok = true,
      error?: unknown,
    ) =>
      scope.add(
        { method, params, startedAt: 0, durationMs: 1.234, ok, error },
        OPTIONS,
      );
    add("eth_blockNumber");
    add("eth_blockNumber");
    add("eth_chainId");
    add("eth_call", [1], false, { message: "reverted", data: UNDERFUNDED });
    add("eth_call", [1], false, { message: "reverted", code: 3 });
    const rpc = summarizeRpc(scope, new AbiRegistry([ABI]));
    expect(
      rpc.methods.map((m) => [m.method, m.count, m.errors, m.totalMs]),
    ).toEqual([
      ["eth_blockNumber", 2, 0, 2.47],
      ["eth_call", 2, 2, 2.47],
      ["eth_chainId", 1, 0, 1.23],
    ]);
    expect(rpc.duplicates.map((d) => [d.method, d.count])).toEqual([
      ["eth_blockNumber", 2],
      ["eth_call", 2],
    ]);
    expect(rpc.duplicateCalls).toBe(2);
    expect(rpc.totalMs).toBeCloseTo(6.17, 10);
    expect(rpc.failures).toEqual([
      {
        method: "eth_call",
        message: "reverted",
        revert: expect.objectContaining({
          errorName: "Underfunded",
        }) as unknown,
      },
      { method: "eth_call", code: 3, message: "reverted" },
    ]);
  });
});
