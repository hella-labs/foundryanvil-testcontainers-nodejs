/**
 * Remediation hints: turns what the diagnostics saw (reverts, rejected
 * sends, failed calls, stuck transactions, the test's error, exceeded
 * budgets) into concrete next steps, most specific first.
 */
import type { AnvilTestClientErrorCode } from "../errors";
import { messageOf } from "./decode";
import type { AnvilProfile, DiagnosticsWarning, TransactionGas } from "./types";

/** @internal What the hints are derived from. */
export interface HintInput {
  readonly profile: AnvilProfile;
  readonly error?: unknown;
  readonly warnings?: readonly DiagnosticsWarning[];
  /** Pending / queued transactions in the pool when the test ended. */
  readonly pool?: { readonly pending: number; readonly queued: number };
  /** anvil runs with `--quiet`: no node log. */
  readonly quietLogs?: boolean;
  /** Trace files were written into the artifacts. */
  readonly traceFiles?: boolean;
}

const CODE_HINTS: Partial<Record<AnvilTestClientErrorCode, string>> = {
  CONTAINER_STOPPED:
    "The node was stopped while the test still used it: await every promise (sends, confirm(), watchers) and do not use the node after stop() / afterAll.",
  SNAPSHOT_NOT_FOUND:
    'A snapshot was reverted twice or discarded by reset() / loadState(): use checkpoint() to restore repeatedly, and isolation: "none" (or a separate file) for tests that reset the node.',
  NOT_STARTED:
    "The useAnvil() handle was used before beforeAll started the node: use it inside tests and hooks, not at describe or module level.",
  TEST_HOOKS_UNAVAILABLE:
    "useAnvil() found no test hooks: call it in a test file (Jest, Vitest with globals, Mocha) or pass { hooks }.",
  ACCOUNT_UNAVAILABLE:
    "The default account could not be resolved: check withAccount() / withLocalAccount() against account.withAccounts() and the mnemonic.",
  CHEAT_FAILED:
    "A cheats step failed (see the error's cause); the steps before it already ran and were not undone.",
  CHEATS_ALREADY_RUN:
    "A cheats chain was extended after it ran: start a new chain with anvil.cheats.",
  THRESHOLD_EXCEEDED:
    "A gas or JSON-RPC budget was exceeded (see the warnings): optimise the flagged transactions or calls, or raise the threshold in withThresholds().",
};

const MESSAGE_HINTS: readonly [RegExp, string][] = [
  [
    /nonce too (low|high)|invalid nonce|nonce.*(mismatch|gap)/i,
    'Nonce mismatch: another client or a pending transaction used the nonce. Let the node assign nonces, fetch them with blockTag "pending", or clear the pool with cheats.dropAllTransactions().',
  ],
  [
    /insufficient funds|insufficient balance/i,
    "The sender cannot pay value + gas: fund it with anvil.setBalanceEther(address, amount) or cheats.setBalanceEther() in setup.",
  ],
  [
    /no signer available|unknown account|not unlocked|sender not (found|authori[sz]ed)/i,
    "anvil cannot sign for this sender: impersonate it (anvil.impersonate(address) / withImpersonation()), use a dev account, or sign locally with withLocalAccount().",
  ],
  [
    /max fee per gas less than block base fee|fee cap .* less than|underpriced/i,
    "The fee is below the block's base fee: omit fee fields to let viem estimate them, or lower it with setNextBlockBaseFeePerGas().",
  ],
  [
    /exceeds block gas limit/i,
    "The transaction's gas exceeds the block gas limit: lower its gas or raise the limit with evm.withGasLimit() / setBlockGasLimit().",
  ],
  [
    /intrinsic gas too low|out of gas|gas required exceeds/i,
    "Not enough gas: omit `gas` to let the node estimate it, raise it, or look for unbounded loops.",
  ],
  [
    /timed out while waiting for transaction|waitfortransactionreceipttimeout|transaction receipt.*timed out/i,
    "No block included the transaction: automine is off or interval mining is slow. Mine with anvil.mine() or use anvil.confirm(hash), which mines when automine is off.",
  ],
  [
    /method .*(not found|does not exist|not (be )?supported)|-32601/i,
    "The node does not support this JSON-RPC method: check the anvil version (node.clientVersion) and the flags it needs (e.g. --steps-tracing for opcode traces).",
  ],
  [
    /econnrefused|fetch failed|socket hang up|node unreachable|econnreset/i,
    "The node stopped answering: check anvil.log for a crash, and that the test did not stop it.",
  ],
  [
    /ChainMismatchError|does not match the target chain|chain ?id mismatch|invalid chain ?id/i,
    "Chain id mismatch: clients created before setChainId() keep the old id; use the container's testClient or create clients from anvil.chain.",
  ],
];

function short(hash: string | undefined): string {
  return hash ? `${hash.slice(0, 10)}…` : "";
}

function describe(tx: TransactionGas): string {
  const target = tx.function ?? "transaction";
  const where = tx.contractAddress ?? tx.to;
  return `${target}${tx.hash ? ` ${short(tx.hash)}` : ""}${where ? ` on ${where}` : ""}`;
}

function revertHints(tx: TransactionGas, traceFiles: boolean): string[] {
  const reason = tx.revert?.reason ?? "no reason";
  const hints = [`${describe(tx)} reverted: ${reason}.`];
  if (
    /out of gas/i.test(reason) ||
    (tx.gasLimit !== undefined && tx.gasUsed >= tx.gasLimit)
  ) {
    hints.push(
      `It ran out of gas (used ${tx.gasUsed}${tx.gasLimit === undefined ? "" : ` of ${tx.gasLimit}`}): omit or raise its gas limit, or look for unbounded loops.`,
    );
  } else if (tx.revert?.errorName === "Panic") {
    hints.push(
      "A Panic is a failed invariant (overflow, division by zero, bad index, assert): check the arguments and the state the call ran against.",
    );
  } else if (tx.revert?.errorName) {
    hints.push(
      `Check the preconditions behind ${tx.revert.errorName} (allowances, balances, roles, time locks) in the steps before this transaction.`,
    );
  }
  if (tx.hash && traceFiles) {
    hints.push(
      `The failing call frame is in traces/${tx.hash}.call.json (look for "error" and "output").`,
    );
  }
  return hints;
}

/** @internal Hints for a test, most specific first. */
export function remediationHints(input: HintInput): string[] {
  const { profile } = input;
  const hints: string[] = [];
  const add = (hint: string) => {
    if (!hints.includes(hint)) hints.push(hint);
  };

  const transactions = profile.gas.transactions;
  for (const tx of transactions
    .filter((t) => t.status === "reverted")
    .slice(0, 5)) {
    revertHints(tx, input.traceFiles ?? false).forEach(add);
  }
  for (const tx of transactions
    .filter((t) => t.status === "rejected")
    .slice(0, 5)) {
    add(
      `${describe(tx)}${tx.from ? ` from ${tx.from}` : ""} was rejected by the node: ${tx.revert?.reason ?? tx.error ?? "unknown error"}.`,
    );
    for (const [pattern, hint] of MESSAGE_HINTS) {
      if (pattern.test(tx.error ?? "")) add(hint);
    }
  }
  for (const failure of profile.rpc.failures
    .filter(
      (f) =>
        f.revert &&
        ["eth_call", "eth_estimateGas", "eth_simulateV1"].includes(f.method),
    )
    .slice(0, 3)) {
    add(
      `${failure.method} reverted with ${failure.revert!.reason}: the call would revert on chain. Check its preconditions, or reproduce it with simulateContract() for the decoded error.`,
    );
  }

  const pending =
    input.pool?.pending ??
    transactions.filter((t) => t.status === "pending").length;
  if (pending > 0) {
    add(
      `${pending} transaction(s) still pending${input.pool ? " in the pool (see txpool.json)" : ""}: automine is off, or they cannot be mined (nonce gap, fee too low). Mine with anvil.mine() or wait with anvil.confirm(hash).`,
    );
  }

  const error = input.error as { code?: unknown; name?: unknown } | undefined;
  const code = typeof error?.code === "string" ? error.code : undefined;
  if (code && code in CODE_HINTS)
    add(CODE_HINTS[code as AnvilTestClientErrorCode]!);
  const messages = [
    error instanceof Error
      ? `${error.name} ${error.message}`
      : input.error === undefined
        ? ""
        : messageOf(input.error),
    ...profile.rpc.failures.map((f) => `${f.code ?? ""} ${f.message}`),
  ].join("\n");
  for (const [pattern, hint] of MESSAGE_HINTS) {
    if (pattern.test(messages)) add(hint);
  }

  for (const warning of input.warnings ?? []) {
    add(`Budget exceeded: ${warning.message}.`);
  }
  if ((input.warnings ?? []).some((w) => w.threshold.startsWith("gas"))) {
    const top = [...transactions].sort((a, b) => b.gasUsed - a.gasUsed)[0];
    if (top) add(`Most gas: ${describe(top)} used ${top.gasUsed}.`);
    const op = profile.gas.opcodes[0];
    if (op) {
      add(
        `Most expensive opcode: ${op.op} (${op.count}×, ${op.gas} gas, ${Math.round(op.share * 100)}% of execution).`,
      );
    }
  }
  if ((input.warnings ?? []).some((w) => w.threshold.startsWith("duplicate"))) {
    const top = profile.rpc.duplicates[0];
    if (top) {
      add(
        `Most repeated call: ${top.method} ×${top.count} with the same params: cache the result, use multicall / withBatch(), or withCacheTime().`,
      );
    }
  }

  const interesting =
    transactions.some((t) => t.status === "reverted") ||
    (input.warnings ?? []).some((w) => w.threshold.startsWith("gas"));
  if (interesting && profile.gas.opcodeProfiling === "unavailable") {
    add(
      "For a per-opcode gas breakdown, start anvil with evm.withStepsTracing() (opcode steps for debug_traceTransaction).",
    );
  }
  const undecoded = [
    ...transactions.map((t) => t.revert?.reason ?? ""),
    ...profile.rpc.failures.map((f) => f.revert?.reason ?? ""),
  ].some((reason) => reason.includes("register the contract's ABI"));
  if (undecoded) {
    add(
      "Register the contracts' ABIs to decode custom errors and name functions: withDiagnostics((d) => d.withAbis(abi)), anvil.diagnostics.registerAbi(abi) or anvil.contractAbi().",
    );
  }
  if (input.quietLogs) {
    add(
      "anvil ran with --quiet, so anvil.log is empty: remove logs.quiet() to capture the node's log in failure artifacts.",
    );
  }
  if (
    hints.length === 0 &&
    input.error !== undefined &&
    profile.rpc.errors === 0
  ) {
    add(
      "No transaction reverted and no JSON-RPC call failed: the failure is in the test's own expectations. Compare them with the receipts and the call log in report.json.",
    );
  }
  return hints;
}
