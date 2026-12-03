import {
  encodeAbiParameters,
  encodeErrorResult,
  encodeFunctionData,
  type Hex,
  parseAbi,
} from "viem";
import { PANIC_CODES } from "../../../src";
import {
  AbiRegistry,
  messageOf,
  revertDataOf,
  rpcCodeOf,
} from "../../../src/diagnostics/decode";

const VAULT = parseAbi([
  "function deposit(uint256 amount)",
  "function setOwner(address owner, bool enabled)",
  "function tags(string[] names, (uint256 id, string label) info)",
  "error InsufficientAllowance(address spender, uint256 allowance, uint256 needed)",
  "event Deposited(uint256 amount)",
]);

const SPENDER = "0x1111111111111111111111111111111111111111";

describe("AbiRegistry", () => {
  const registry = new AbiRegistry([VAULT]);

  it("names functions by selector, falling back to the selector", () => {
    const data = encodeFunctionData({
      abi: VAULT,
      functionName: "deposit",
      args: [5n],
    });
    expect(registry.functionName(data)).toBe("deposit(uint256)"); // canonical signature
    expect(registry.functionName("0xdeadbeef00")).toBe("0xdeadbeef");
    expect(registry.functionName("0x1234")).toBeUndefined();
    expect(registry.functionName(undefined)).toBeUndefined();
    expect(registry.functionName("not hex" as Hex)).toBeUndefined();
  });

  it("decodes function arguments as strings", () => {
    expect(
      registry.functionArgs(
        encodeFunctionData({
          abi: VAULT,
          functionName: "setOwner",
          args: [SPENDER, true],
        }),
      ),
    ).toEqual([SPENDER, "true"]);
    expect(
      registry.functionArgs(
        encodeFunctionData({
          abi: VAULT,
          functionName: "tags",
          args: [["a", "b"], { id: 7n, label: "x" }],
        }),
      ),
    ).toEqual(["[a, b]", '{"id":"7","label":"x"}']);
    expect(registry.functionArgs("0xdeadbeef")).toBeUndefined();
    expect(registry.functionArgs(undefined)).toBeUndefined();
    // Known selector, undecodable arguments.
    expect(registry.functionArgs("0xb6b55f25")).toBeUndefined();
  });

  it("decodes custom errors with their arguments", () => {
    const data = encodeErrorResult({
      abi: VAULT,
      errorName: "InsufficientAllowance",
      args: [SPENDER, 0n, 1n],
    });
    expect(registry.decodeRevert(data)).toEqual({
      reason: `InsufficientAllowance(${SPENDER}, 0, 1)`,
      errorName: "InsufficientAllowance",
      args: [SPENDER, "0", "1"],
      data,
    });
  });

  it("decodes Error(string) and Panic(uint256) without an ABI", () => {
    const empty = new AbiRegistry();
    const error =
      `0x08c379a0${encodeAbiParameters([{ type: "string" }], ["nope"]).slice(2)}` as Hex;
    expect(empty.decodeRevert(error)).toEqual(
      expect.objectContaining({
        reason: "nope",
        errorName: "Error",
        args: ["nope"],
      }),
    );
    const panic = (code: bigint) =>
      `0x4e487b71${encodeAbiParameters([{ type: "uint256" }], [code]).slice(2)}` as Hex;
    expect(empty.decodeRevert(panic(0x11n))?.reason).toBe(
      "Panic(0x11): arithmetic overflow or underflow",
    );
    expect(empty.decodeRevert(panic(0x99n))?.reason).toBe(
      "Panic(0x99): unknown panic code",
    );
    expect(PANIC_CODES[0x32]).toBe("array index out of bounds");
  });

  it("explains unknown selectors and ignores empty data", () => {
    const empty = new AbiRegistry();
    expect(empty.decodeRevert("0xdb42144d0000")).toEqual({
      reason:
        "custom error 0xdb42144d (unknown: register the contract's ABI to decode it)",
      data: "0xdb42144d0000",
    });
    expect(empty.decodeRevert("0x12")).toEqual({
      reason: "revert data 0x12",
      data: "0x12",
    });
    expect(empty.decodeRevert("0x")).toBeUndefined();
    expect(empty.decodeRevert(undefined)).toBeUndefined();
  });

  it("learns ABIs later and skips malformed items", () => {
    const registry = new AbiRegistry();
    registry.register([
      {
        type: "function",
        name: "deposit",
        inputs: [{ type: "uint256", name: "x" }],
        outputs: [],
        stateMutability: "nonpayable",
      },
      { type: "function", name: "broken", inputs: [{ type: "not-a-type" }] },
      { type: "event", name: "Ignored", inputs: [] },
    ]);
    expect(registry.functionName("0xb6b55f25")).toBe("deposit(uint256)");
    expect(registry.decodeRevert("0x0c95cf27")?.errorName).toBeUndefined();
    registry.register(VAULT);
    expect(registry.functionName("0xb6b55f25")).toBe("deposit(uint256)");
  });
});

describe("error helpers", () => {
  it("finds revert data and codes anywhere in a cause chain", () => {
    const data = "0xdb42144d";
    expect(revertDataOf({ cause: { cause: { data } } })).toBe(data);
    expect(revertDataOf({ data: { data } })).toBe(data);
    expect(revertDataOf({ data: "0x" })).toBeUndefined();
    expect(revertDataOf({ data: { message: "x" } })).toBeUndefined();
    expect(revertDataOf(undefined)).toBeUndefined();
    expect(rpcCodeOf({ cause: { code: 3 } })).toBe(3);
    expect(rpcCodeOf({ code: "E" })).toBeUndefined();
  });

  it("makes one-line messages out of anything thrown", () => {
    expect(
      messageOf({ shortMessage: "Failed.\nmore", details: "nonce too low" }),
    ).toBe("Failed: nonce too low");
    expect(
      messageOf({ shortMessage: "nonce too low.", details: "nonce too low" }),
    ).toBe("nonce too low");
    expect(messageOf(new Error("first\nsecond"))).toBe("first");
    expect(messageOf("plain")).toBe("plain");
    expect(messageOf(42)).toBe("42");
    expect(messageOf({ reason: "x" })).toBe('{"reason":"x"}');
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(messageOf(circular)).toBe("[object Object]");
    expect(messageOf(null)).toBe("null");
  });
});
