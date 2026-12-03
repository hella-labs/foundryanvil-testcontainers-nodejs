/**
 * Opcode-level gas from geth-style `structLogs` (`debug_traceTransaction`
 * with anvil's `--steps-tracing`).
 *
 * A step's `gasCost` is misleading for calls and creates: it includes the gas
 * forwarded to the callee. The cost of such a step is therefore derived from
 * the gas left before it and after the callee returned, minus what the
 * callee's own steps used, so every unit of gas is counted once.
 */
import type { OpcodeGas, OpcodeGasProfile } from "./types";

/** A step of a geth-style struct log. */
export interface StructLog {
  readonly op: string;
  /** Gas left before the step. */
  readonly gas: number;
  /** Gas the step reported. */
  readonly gasCost: number;
  /** Call depth, from 1. */
  readonly depth: number;
  readonly error?: unknown;
}

/**
 * Opcodes always listed when they ran: storage, calls, creates, logs,
 * hashing, external code and balance reads, transient storage.
 */
export const EXPENSIVE_OPCODES: readonly string[] = Object.freeze([
  "SSTORE",
  "SLOAD",
  "TSTORE",
  "TLOAD",
  "CALL",
  "CALLCODE",
  "DELEGATECALL",
  "STATICCALL",
  "CREATE",
  "CREATE2",
  "SELFDESTRUCT",
  "LOG0",
  "LOG1",
  "LOG2",
  "LOG3",
  "LOG4",
  "KECCAK256",
  "SHA3",
  "EXTCODESIZE",
  "EXTCODECOPY",
  "EXTCODEHASH",
  "BALANCE",
  "EXP",
]);
const EXPENSIVE = new Set(EXPENSIVE_OPCODES);

/** Per-opcode totals. */
export type OpcodeTotals = Map<string, { count: number; gas: number }>;

/** Gas a step cost itself (see the module comment). */
function stepCosts(steps: readonly StructLog[]): number[] {
  const costs = steps.map((step) => Math.max(0, step.gasCost));
  const open: number[] = []; // indexes of call/create steps whose callee runs
  const close = (callIndex: number, returnIndex: number) => {
    const call = steps[callIndex];
    const back = steps[returnIndex];
    if (back.depth !== call.depth) return; // frame ended abnormally: keep gasCost
    const first = steps[callIndex + 1];
    const last = steps[returnIndex - 1];
    const left = last.error ? 0 : Math.max(0, last.gas - last.gasCost);
    const calleeUsed = first.gas - left;
    const total = call.gas - back.gas;
    costs[callIndex] = Math.max(0, total - calleeUsed);
  };
  for (let index = 0; index < steps.length; index++) {
    const step = steps[index];
    while (
      open.length > 0 &&
      step.depth <= steps[open[open.length - 1]].depth
    ) {
      close(open.pop()!, index);
    }
    const next = steps[index + 1];
    if (!next) continue;
    if (next.depth > step.depth) open.push(index);
    else if (next.depth === step.depth)
      costs[index] = Math.max(0, step.gas - next.gas);
  }
  return costs;
}

/** Adds the steps' gas per opcode to `totals`; returns the execution gas. */
export function addOpcodeGas(
  steps: readonly StructLog[],
  totals: OpcodeTotals,
): number {
  const costs = stepCosts(steps);
  let execution = 0;
  steps.forEach((step, index) => {
    const entry = totals.get(step.op) ?? { count: 0, gas: 0 };
    entry.count += 1;
    entry.gas += costs[index];
    totals.set(step.op, entry);
    execution += costs[index];
  });
  return execution;
}

/** The expensive opcodes plus any using at least `minShare` of `executionGas`. */
export function topOpcodes(
  totals: OpcodeTotals,
  executionGas: number,
  minShare: number,
): OpcodeGas[] {
  return [...totals.entries()]
    .map(([op, { count, gas }]) => ({
      op,
      count,
      gas,
      share:
        executionGas > 0
          ? Math.round((gas / executionGas) * 10_000) / 10_000
          : 0,
    }))
    .filter(
      ({ op, gas, share }) =>
        gas > 0 && (EXPENSIVE.has(op) || share >= minShare),
    )
    .sort((a, b) => b.gas - a.gas || a.op.localeCompare(b.op));
}

/** Opcode gas of one transaction. */
export function profileOpcodes(
  steps: readonly StructLog[],
  gasUsed: number,
  minShare: number,
): { profile: OpcodeGasProfile; totals: OpcodeTotals } {
  const totals: OpcodeTotals = new Map();
  const executionGas = addOpcodeGas(steps, totals);
  return {
    totals,
    profile: {
      executionGas,
      intrinsicGas: Math.max(0, gasUsed - executionGas),
      steps: steps.length,
      opcodes: topOpcodes(totals, executionGas, minShare),
    },
  };
}

/** Merges per-transaction totals. */
export function mergeOpcodeTotals(
  target: OpcodeTotals,
  source: OpcodeTotals,
): void {
  for (const [op, { count, gas }] of source) {
    const entry = target.get(op) ?? { count: 0, gas: 0 };
    entry.count += count;
    entry.gas += gas;
    target.set(op, entry);
  }
}
