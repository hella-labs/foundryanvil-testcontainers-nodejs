import { type Hex, serializeTransaction } from "viem";
import {
  ProfileScope,
  type RawReceipt,
  type RecorderOptions,
  type RpcEvent,
  RpcRecorder,
  safeJson,
} from "../../../src/diagnostics/recorder";

const ALL: RecorderOptions = {
  rpc: true,
  transactions: true,
  recordParams: false,
  maxRecordedCalls: 100,
};
const HASH_A: Hex = `0x${"aa".repeat(32)}`;
const HASH_B: Hex = `0x${"bb".repeat(32)}`;
const TO = "0x1111111111111111111111111111111111111111";

function event(method: string, extra: Partial<RpcEvent> = {}): RpcEvent {
  return {
    method,
    params: [],
    startedAt: performance.now(),
    durationMs: 2,
    ok: true,
    ...extra,
  };
}

const receipt = (hash: Hex, status: Hex = "0x1"): RawReceipt => ({
  transactionHash: hash,
  status,
  gasUsed: "0x5208",
});

describe("RpcRecorder", () => {
  it("records outside tests in the suite scope, then in the current test", () => {
    const recorder = new RpcRecorder(ALL);
    recorder.record(event("eth_accounts"));
    const test = recorder.beginTest("first");
    recorder.record(event("eth_blockNumber"));
    expect(recorder.current).toBe(test);
    expect(recorder.takeTest()).toBe(test);
    expect(recorder.takeTest()).toBeUndefined();
    recorder.record(event("evm_revert"));
    expect([...recorder.suite.methods.keys()]).toEqual([
      "eth_accounts",
      "evm_revert",
    ]);
    expect([...test.methods.keys()]).toEqual(["eth_blockNumber"]);
  });

  it("isolates concurrent scopes and reports operations to their parent", async () => {
    const recorder = new RpcRecorder(ALL);
    const sequential = recorder.beginTest("sequential");
    const a = new ProfileScope("a", "test");
    const b = new ProfileScope("b", "test");
    const delay = () => new Promise((resolve) => setTimeout(resolve, 1));
    const work = async (name: string) => {
      for (let i = 0; i < 3; i++) {
        await delay();
        recorder.record(event(name));
      }
    };
    await Promise.all([
      recorder.run(a, () => work("eth_a")),
      recorder.run(b, () => work("eth_b")),
    ]);
    expect([...a.methods.entries()]).toEqual([
      ["eth_a", expect.objectContaining({ count: 3 })],
    ]);
    expect([...b.methods.entries()]).toEqual([
      ["eth_b", expect.objectContaining({ count: 3 })],
    ]);
    expect(sequential.total).toBe(0);

    const operation = new ProfileScope("op", "operation", a);
    recorder.run(operation, () => recorder.record(event("eth_call")));
    expect(operation.total).toBe(1);
    expect(a.total).toBe(4); // also reported to the parent
    expect(b.total).toBe(3);
  });

  it("counts methods, errors, time and identical calls", () => {
    const scope = new ProfileScope("t", "test");
    const failure = Object.assign(new Error("reverted"), {
      code: 3,
      data: "0xdeadbeef",
    });
    scope.add(
      event("eth_getBalance", { params: [TO, "latest"], durationMs: 1 }),
      ALL,
    );
    scope.add(
      event("eth_getBalance", { params: [TO, "latest"], durationMs: 5 }),
      ALL,
    );
    scope.add(
      event("eth_getBalance", { params: [TO, 1n], durationMs: 1 }),
      ALL,
    );
    scope.add(event("eth_call", { ok: false, error: failure }), ALL);
    expect(scope.total).toBe(4);
    expect(scope.errors).toBe(1);
    expect(scope.totalMs).toBe(9);
    expect(scope.methods.get("eth_getBalance")).toEqual({
      count: 3,
      errors: 0,
      totalMs: 7,
      maxMs: 5,
    });
    expect(scope.failures).toEqual([
      {
        method: "eth_call",
        code: 3,
        message: "reverted",
        revertData: "0xdeadbeef",
      },
    ]);
    expect([...scope.duplicates.values()].find((d) => d.count > 1)).toEqual({
      method: "eth_getBalance",
      params: `["${TO}","latest"]`,
      count: 2,
    });
    expect(scope.calls.map((c) => [c.seq, c.method, c.ok])).toEqual([
      [1, "eth_getBalance", true],
      [2, "eth_getBalance", true],
      [3, "eth_getBalance", true],
      [4, "eth_call", false],
    ]);
    expect(scope.calls[3].error).toBe("reverted");
    expect(scope.calls[0].params).toBeUndefined();
  });

  it("caps the call log, failures and distinct duplicates; truncates long params", () => {
    const scope = new ProfileScope("t", "test");
    const options = { ...ALL, maxRecordedCalls: 2, recordParams: true };
    for (let i = 0; i < 60; i++) {
      scope.add(
        event("eth_call", { params: [i], ok: false, error: new Error("x") }),
        options,
      );
    }
    scope.add(event("eth_call", { params: ["z".repeat(300)] }), options);
    expect(scope.total).toBe(61);
    expect(scope.calls).toHaveLength(2);
    expect(scope.calls[0].params).toEqual([0]);
    expect(scope.failures).toHaveLength(50);
    const long = [...scope.duplicates.values()].at(-1)!;
    expect(long.params).toHaveLength(200);
    expect(long.params.endsWith("...")).toBe(true);
  });

  it("tracks sent transactions from every send method", () => {
    const scope = new ProfileScope("t", "test");
    const raw = serializeTransaction({
      chainId: 31337,
      to: TO,
      data: "0xb6b55f25",
      gas: 50_000n,
      maxFeePerGas: 1n,
    });
    scope.add(
      event("eth_sendTransaction", {
        params: [{ from: "0xf39f", to: TO, data: "0x1234", gas: "0x5208" }],
        result: HASH_A,
      }),
      ALL,
    );
    scope.add(
      event("eth_sendRawTransaction", { params: [raw], result: HASH_B }),
      ALL,
    );
    scope.add(
      event("eth_sendRawTransactionSync", {
        params: [raw],
        result: receipt(HASH_A),
      }),
      ALL,
    );
    scope.add(
      event("eth_sendUnsignedTransaction", {
        params: [{ input: "0xab" }],
        result: HASH_B,
      }),
      ALL,
    );
    scope.add(
      event("eth_sendRawTransaction", { params: ["0xzz"], result: HASH_A }),
      ALL,
    );
    scope.add(
      event("eth_sendRawTransaction", { params: ["0x01"], result: HASH_A }),
      ALL,
    ); // unparsable
    scope.add(
      event("eth_sendTransaction", {
        params: [{ from: "0xf39f" }],
        result: 42,
      }),
      ALL,
    ); // no hash
    scope.add(
      event("eth_sendTransaction", { params: "nope", result: HASH_A }),
      ALL,
    );
    scope.add(
      event("eth_sendTransaction", {
        params: [{ from: "0xf39f", to: TO }],
        ok: false,
        error: Object.assign(new Error("insufficient funds"), { code: -32003 }),
      }),
      ALL,
    );
    scope.add(event("eth_call", { result: "0x" }), ALL); // not a send
    expect(scope.transactions).toEqual([
      {
        method: "eth_sendTransaction",
        hash: HASH_A,
        from: "0xf39f",
        to: TO,
        data: "0x1234",
        gasLimit: 21_000,
      },
      {
        method: "eth_sendRawTransaction",
        hash: HASH_B,
        to: TO,
        data: "0xb6b55f25",
        gasLimit: 50_000,
      },
      {
        method: "eth_sendRawTransactionSync",
        hash: HASH_A,
        to: TO,
        data: "0xb6b55f25",
        gasLimit: 50_000,
      },
      {
        method: "eth_sendUnsignedTransaction",
        hash: HASH_B,
        from: undefined,
        to: null,
        data: "0xab",
        gasLimit: undefined,
      },
      { method: "eth_sendRawTransaction", hash: HASH_A },
      { method: "eth_sendRawTransaction", hash: HASH_A },
      { method: "eth_sendTransaction", hash: HASH_A },
      {
        method: "eth_sendTransaction",
        from: "0xf39f",
        to: TO,
        data: undefined,
        gasLimit: undefined,
        error: "insufficient funds",
        code: -32003,
        revertData: undefined,
      },
    ]);
  });

  it("keeps only what is enabled", () => {
    const scope = new ProfileScope("t", "test");
    scope.add(event("eth_sendTransaction", { result: HASH_A }), {
      ...ALL,
      rpc: false,
    });
    expect(scope.total).toBe(0);
    expect(scope.transactions).toHaveLength(1);
    scope.add(event("eth_sendTransaction", { result: HASH_B }), {
      ...ALL,
      transactions: false,
    });
    expect(scope.total).toBe(1);
    expect(scope.transactions).toHaveLength(1);
  });

  it("caches receipts until the chain rewinds", () => {
    const recorder = new RpcRecorder(ALL);
    recorder.record(
      event("eth_getTransactionReceipt", { result: receipt(HASH_A) }),
    );
    recorder.record(
      event("eth_sendRawTransactionSync", { result: receipt(HASH_B, "0x0") }),
    );
    recorder.record(event("eth_getTransactionReceipt", { result: null }));
    recorder.record(
      event("eth_getTransactionReceipt", {
        result: { transactionHash: HASH_A },
      }),
    );
    expect(recorder.cachedReceipt(HASH_A)).toEqual(receipt(HASH_A));
    expect(
      recorder.cachedReceipt(HASH_B.toUpperCase().replace("0X", "0x") as Hex)
        ?.status,
    ).toBe("0x0");
    recorder.record(event("evm_revert", { ok: false, error: new Error("x") }));
    expect(recorder.cachedReceipt(HASH_A)).toBeDefined(); // failed calls don't rewind
    recorder.record(event("evm_revert", { result: true }));
    expect(recorder.cachedReceipt(HASH_A)).toBeUndefined();
  });

  it("bounds the receipt cache", () => {
    const recorder = new RpcRecorder(ALL);
    for (let i = 0; i <= 10_000; i++) {
      recorder.cacheReceipt(receipt(`0x${i.toString(16).padStart(64, "0")}`));
    }
    expect(recorder.cachedReceipt(`0x${"0".repeat(64)}`)).toBeUndefined();
    expect(
      recorder.cachedReceipt(`0x${(10_000).toString(16).padStart(64, "0")}`),
    ).toBeDefined();
  });

  it("resets a scope and never throws while recording", () => {
    const recorder = new RpcRecorder(ALL);
    const scope = recorder.beginTest("t");
    recorder.record(event("eth_sendTransaction", { result: HASH_A }));
    scope.reset();
    expect([
      scope.total,
      scope.transactions.length,
      scope.calls.length,
    ]).toEqual([0, 0, 0]);
    const circular: unknown[] = [];
    circular.push(circular);
    expect(() =>
      recorder.record(event("eth_call", { params: circular })),
    ).not.toThrow();
  });

  it("serialises bigints as strings", () => {
    expect(safeJson({ a: 1n, b: [2n] })).toBe('{"a":"1","b":["2"]}');
    expect(safeJson(undefined)).toBe("undefined");
    expect(safeJson({ a: 1 }, 2)).toBe('{\n  "a": 1\n}');
  });
});
