/**
 * Names functions and decodes reverts with the ABIs the diagnostics know
 * (`withAbis()`, `registerAbi()`, `contractAbi()`); `Error(string)` and
 * `Panic(uint256)` decode without any ABI.
 */
import {
  type Abi,
  type AbiFunction,
  decodeErrorResult,
  decodeFunctionData,
  type Hex,
  isHex,
  toFunctionSelector,
} from "viem";
import { formatAbiItem } from "viem/utils";

type AbiError = Extract<Abi[number], { type: "error" }>;
import type { RevertInfo } from "./types";

/** Solidity panic codes (`Panic(uint256)`) and what they mean. */
export const PANIC_CODES: Readonly<Record<number, string>> = Object.freeze({
  0x00: "generic compiler panic",
  0x01: "assert() failed",
  0x11: "arithmetic overflow or underflow",
  0x12: "division or modulo by zero",
  0x21: "invalid enum value",
  0x22: "corrupt storage byte array",
  0x31: "pop() on an empty array",
  0x32: "array index out of bounds",
  0x41: "out of memory (too large allocation)",
  0x51: "call to an uninitialised internal function",
});

function stringify(value: unknown): string {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return `[${value.map(stringify).join(", ")}]`;
  if (value && typeof value === "object") {
    return JSON.stringify(value, (_key, inner: unknown) =>
      typeof inner === "bigint" ? inner.toString() : inner,
    );
  }
  return String(value);
}

/** @internal Function and error signatures by selector. */
export class AbiRegistry {
  private readonly functions = new Map<string, AbiFunction>();
  private readonly errors = new Map<string, AbiError>();

  constructor(abis: readonly Abi[] = []) {
    for (const abi of abis) this.register(abi);
  }

  /** Adds the functions and errors of `abi` (later ABIs don't override). */
  public register(abi: Abi | readonly unknown[]): void {
    for (const item of abi as Abi) {
      if (item.type !== "function" && item.type !== "error") continue;
      let selector: string;
      try {
        selector = toFunctionSelector(formatAbiItem(item));
      } catch {
        continue; // malformed item: ignore rather than break diagnostics
      }
      const map = item.type === "function" ? this.functions : this.errors;
      if (!map.has(selector)) map.set(selector, item as never);
    }
  }

  /** `deposit(uint256)` for known selectors, else the selector; `undefined` without calldata. */
  public functionName(data: Hex | undefined): string | undefined {
    if (!data || !isHex(data) || data.length < 10) return undefined;
    const selector = data.slice(0, 10).toLowerCase();
    const item = this.functions.get(selector);
    return item ? formatAbiItem(item).replace(/^function /, "") : selector;
  }

  /** Decoded function arguments, when the selector is known and the data decodes. */
  public functionArgs(data: Hex | undefined): readonly string[] | undefined {
    const selector = data?.slice(0, 10).toLowerCase();
    const item = selector ? this.functions.get(selector) : undefined;
    if (!item || !data) return undefined;
    try {
      const { args } = decodeFunctionData({ abi: [item], data });
      return (args ?? []).map(stringify);
    } catch {
      return undefined;
    }
  }

  /** Decodes revert data; `undefined` for empty data. */
  public decodeRevert(data: Hex | undefined): RevertInfo | undefined {
    if (!data || !isHex(data) || data === "0x") return undefined;
    const selector = data.slice(0, 10).toLowerCase();
    const known = this.errors.get(selector);
    try {
      const decoded = decodeErrorResult({ abi: known ? [known] : [], data });
      const args = (decoded.args ?? []).map(stringify);
      if (decoded.errorName === "Panic") {
        const code = Number(decoded.args?.[0] ?? -1);
        const meaning = PANIC_CODES[code] ?? "unknown panic code";
        return {
          reason: `Panic(0x${code.toString(16).padStart(2, "0")}): ${meaning}`,
          errorName: "Panic",
          args,
          data,
        };
      }
      if (decoded.errorName === "Error") {
        return { reason: args[0] ?? "", errorName: "Error", args, data };
      }
      return {
        reason: `${decoded.errorName}(${args.join(", ")})`,
        errorName: decoded.errorName,
        args,
        data,
      };
    } catch {
      return {
        reason:
          data.length >= 10
            ? `custom error ${selector} (unknown: register the contract's ABI to decode it)`
            : `revert data ${data}`,
        data,
      };
    }
  }
}

/** @internal Revert data (`0x…`) somewhere in an RPC error's `data` / `cause` chain. */
export function revertDataOf(error: unknown): Hex | undefined {
  for (
    let current: unknown = error, depth = 0;
    current && depth < 10;
    current = (current as { cause?: unknown }).cause, depth++
  ) {
    const data = (current as { data?: unknown }).data;
    if (typeof data === "string" && isHex(data) && data.length > 2) return data;
    if (data && typeof data === "object") {
      const nested = (data as { data?: unknown }).data;
      if (typeof nested === "string" && isHex(nested) && nested.length > 2) {
        return nested;
      }
    }
  }
  return undefined;
}

/** @internal JSON-RPC error code somewhere in an error's `cause` chain. */
export function rpcCodeOf(error: unknown): number | undefined {
  for (
    let current: unknown = error, depth = 0;
    current && depth < 10;
    current = (current as { cause?: unknown }).cause, depth++
  ) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "number") return code;
  }
  return undefined;
}

/** @internal One-line message of any thrown value. */
export function messageOf(error: unknown): string {
  const { shortMessage, details, message } = (error ?? {}) as {
    shortMessage?: string;
    details?: string;
    message?: string;
  };
  const short = shortMessage?.split("\n")[0].replace(/\.$/, "");
  if (short && details && !short.includes(details))
    return `${short}: ${details}`;
  if (short) return short;
  if (typeof message === "string") return message.split("\n")[0];
  return typeof error === "string" ? error : safeString(error);
}

function safeString(value: unknown): string {
  if (value === null || typeof value !== "object") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return Object.prototype.toString.call(value);
  }
}
