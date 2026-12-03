import * as fs from "node:fs";
import * as path from "node:path";
import { EXPENSIVE_OPCODES } from "../../../src";
import {
  addOpcodeGas,
  mergeOpcodeTotals,
  type OpcodeTotals,
  profileOpcodes,
  type StructLog,
  topOpcodes,
} from "../../../src/diagnostics/opcodes";

/** A real trace (anvil --steps-tracing): vault.deposit() → token.transferFrom(). */
const VAULT_DEPOSIT = JSON.parse(
  fs.readFileSync(
    path.resolve(
      __dirname,
      "../../fixtures/diagnostics/vault-deposit.trace.json",
    ),
    "utf8",
  ),
) as { gas: number; structLogs: StructLog[] };

const step = (
  op: string,
  gas: number,
  gasCost: number,
  depth = 1,
  error?: string,
): StructLog => ({
  op,
  gas,
  gasCost,
  depth,
  ...(error ? { error } : {}),
});

describe("opcode gas", () => {
  it("counts every unit of a real nested call exactly once", () => {
    const { gas, structLogs } = VAULT_DEPOSIT;
    const { profile, totals } = profileOpcodes(structLogs, gas, 0.05);
    // No gas left at the end: execution is all the gas the first step had.
    expect(profile.executionGas).toBe(structLogs[0].gas);
    expect(profile.intrinsicGas).toBe(21_264); // 21 000 + calldata
    expect(profile.executionGas + profile.intrinsicGas).toBe(gas);
    expect(profile.steps).toBe(697);
    // The CALL costs the cold account access, not the 83 179 it forwarded.
    expect(totals.get("CALL")).toEqual({ count: 1, gas: 2_600 });
    const names = profile.opcodes.map((op) => op.op);
    expect(names).toEqual(
      expect.arrayContaining(["SSTORE", "SLOAD", "CALL", "LOG3"]),
    );
    expect(names[0]).toBe("SSTORE");
    const shares = profile.opcodes.reduce((sum, op) => sum + op.share, 0);
    expect(shares).toBeLessThanOrEqual(1.0001);
  });

  it("handles calls without callee steps, failed callees and unfinished frames", () => {
    const totals: OpcodeTotals = new Map();
    const execution = addOpcodeGas(
      [
        step("PUSH1", 1_000, 3),
        // Call to an account without code: no callee steps.
        step("CALL", 997, 900, 1),
        step("POP", 197, 2),
        // Callee that fails with an exceptional halt: it uses all its gas.
        step("STATICCALL", 195, 150, 1),
        step("INVALID", 100, 100, 2, "invalid opcode"),
        step("ISZERO", 40, 3),
        // A frame that ends the trace while still open.
        step("DELEGATECALL", 37, 30, 1),
        step("STOP", 20, 0, 2),
      ],
      totals,
    );
    expect(totals.get("CALL")).toEqual({ count: 1, gas: 800 }); // 997 - 197
    // 195 - 40 left, minus the callee's 100 (all of its gas).
    expect(totals.get("STATICCALL")).toEqual({ count: 1, gas: 55 });
    expect(totals.get("DELEGATECALL")).toEqual({ count: 1, gas: 30 }); // never returned: gasCost
    expect(totals.get("INVALID")).toEqual({ count: 1, gas: 100 });
    expect(execution).toBe(3 + 800 + 2 + 55 + 100 + 3 + 30 + 0);
  });

  it("keeps the reported cost when a callee returns to a shallower frame", () => {
    const totals: OpcodeTotals = new Map();
    addOpcodeGas(
      [step("CALL", 100, 90, 2), step("STOP", 80, 0, 3), step("POP", 10, 2, 1)],
      totals,
    );
    expect(totals.get("CALL")).toEqual({ count: 1, gas: 90 });
  });

  it("lists expensive opcodes plus any above the share, most gas first", () => {
    const totals: OpcodeTotals = new Map([
      ["SSTORE", { count: 1, gas: 20_000 }],
      ["PUSH1", { count: 500, gas: 1_500 }],
      ["LOG1", { count: 1, gas: 750 }],
      ["ADD", { count: 2, gas: 6 }],
      ["BALANCE", { count: 1, gas: 0 }],
    ]);
    expect(topOpcodes(totals, 22_256, 0.05)).toEqual([
      { op: "SSTORE", count: 1, gas: 20_000, share: 0.8986 },
      { op: "PUSH1", count: 500, gas: 1_500, share: 0.0674 },
      { op: "LOG1", count: 1, gas: 750, share: 0.0337 },
    ]);
    expect(topOpcodes(totals, 0, 0.05).map((op) => op.share)).toEqual([0, 0]);
    expect(EXPENSIVE_OPCODES).toEqual(
      expect.arrayContaining(["SSTORE", "CALL", "KECCAK256"]),
    );
    expect(Object.isFrozen(EXPENSIVE_OPCODES)).toBe(true);
  });

  it("merges per-transaction totals and never reports negative intrinsic gas", () => {
    const target: OpcodeTotals = new Map([["SLOAD", { count: 1, gas: 2_100 }]]);
    mergeOpcodeTotals(
      target,
      new Map([
        ["SLOAD", { count: 2, gas: 200 }],
        ["SSTORE", { count: 1, gas: 2_900 }],
      ]),
    );
    expect(Object.fromEntries(target)).toEqual({
      SLOAD: { count: 3, gas: 2_300 },
      SSTORE: { count: 1, gas: 2_900 },
    });
    expect(
      profileOpcodes([step("STOP", 10, 5)], 1, 0).profile.intrinsicGas,
    ).toBe(0);
  });
});
