import type {
  AnvilProfile,
  GasProfile,
  RpcProfile,
  TransactionGas,
} from "../../../src";
import { AnvilTestClientError } from "../../../src";
import { remediationHints } from "../../../src/diagnostics/hints";

const HASH = `0x${"ab".repeat(32)}` as const;
const TO = "0x1111111111111111111111111111111111111111" as const;

function gas(
  transactions: TransactionGas[] = [],
  extra: Partial<GasProfile> = {},
): GasProfile {
  return {
    total: transactions.reduce((sum, tx) => sum + tx.gasUsed, 0),
    totalFee: "0",
    succeeded: 0,
    reverted: 0,
    pending: transactions.filter((tx) => tx.status === "pending").length,
    rejected: 0,
    transactions,
    opcodes: [],
    opcodeProfiling: "collected",
    ...extra,
  };
}

function rpc(extra: Partial<RpcProfile> = {}): RpcProfile {
  return {
    total: 0,
    errors: 0,
    totalMs: 0,
    methods: [],
    duplicates: [],
    duplicateCalls: 0,
    failures: [],
    calls: [],
    ...extra,
  };
}

const profile = (
  g: GasProfile = gas(),
  r: RpcProfile = rpc(),
): AnvilProfile => ({
  name: "t",
  durationMs: 1,
  gas: g,
  rpc: r,
});

const tx = (extra: Partial<TransactionGas>): TransactionGas => ({
  method: "eth_sendTransaction",
  status: "success",
  gasUsed: 21_000,
  hash: HASH,
  to: TO,
  function: "deposit(uint256)",
  ...extra,
});

describe("remediationHints", () => {
  it("names reverted transactions with their decoded reason and trace file", () => {
    const hints = remediationHints({
      profile: profile(
        gas([
          tx({
            status: "reverted",
            revert: {
              reason: "InsufficientAllowance(0x1, 0, 1)",
              errorName: "InsufficientAllowance",
            },
          }),
        ]),
      ),
      traceFiles: true,
    });
    expect(hints).toEqual([
      `deposit(uint256) 0xabababab… on ${TO} reverted: InsufficientAllowance(0x1, 0, 1).`,
      "Check the preconditions behind InsufficientAllowance (allowances, balances, roles, time locks) in the steps before this transaction.",
      `The failing call frame is in traces/${HASH}.call.json (look for "error" and "output").`,
    ]);
  });

  it("explains panics, out-of-gas and reverts without a reason", () => {
    const hints = remediationHints({
      profile: profile(
        gas([
          tx({
            status: "reverted",
            revert: {
              reason: "Panic(0x11): arithmetic overflow or underflow",
              errorName: "Panic",
            },
          }),
          tx({
            status: "reverted",
            gasUsed: 50_000,
            gasLimit: 50_000,
            revert: { reason: "out of gas" },
          }),
          tx({
            status: "reverted",
            function: undefined,
            to: undefined,
            contractAddress: "0xc0de",
            hash: undefined,
          }),
          tx({
            status: "reverted",
            hash: `0x${"cd".repeat(32)}`,
            gasUsed: 30_000,
            revert: { reason: "EvmError: out of gas" },
          }),
        ]),
      ),
    }).join("\n");
    expect(hints).toMatch(/A Panic is a failed invariant/);
    expect(hints).toMatch(/It ran out of gas \(used 50000 of 50000\)/);
    // No gas limit known: only the gas used.
    expect(hints).toMatch(/It ran out of gas \(used 30000\)/);
    expect(hints).toMatch(/transaction on 0xc0de reverted: no reason\./);
    expect(hints).not.toMatch(/traces\//);
  });

  it("explains rejected sends with the node's error", () => {
    const hints = remediationHints({
      profile: profile(
        gas([
          tx({
            status: "rejected",
            hash: undefined,
            gasUsed: 0,
            from: "0xf39f",
            error: "insufficient funds for gas * price + value",
          }),
          tx({
            status: "rejected",
            hash: undefined,
            gasUsed: 0,
            to: undefined,
            function: undefined,
            revert: { reason: "Nope()" },
          }),
          tx({ status: "rejected", hash: undefined, gasUsed: 0 }),
        ]),
      ),
    });
    expect(hints[0]).toBe(
      `deposit(uint256) on ${TO} from 0xf39f was rejected by the node: insufficient funds for gas * price + value.`,
    );
    expect(hints[1]).toMatch(/^The sender cannot pay value \+ gas: fund it/);
    expect(hints).toContain("transaction was rejected by the node: Nope().");
    expect(hints).toContain(
      `deposit(uint256) on ${TO} was rejected by the node: unknown error.`,
    );
  });

  it("lists a hint once when several findings lead to it", () => {
    const hints = remediationHints({
      profile: profile(
        gas([
          tx({
            status: "rejected",
            hash: undefined,
            error: "insufficient funds for gas * price + value",
          }),
        ]),
      ),
      error: new Error("insufficient funds for gas * price + value"),
    });
    const funds = hints.filter((hint) => /insufficient funds/i.test(hint));
    expect(new Set(hints).size).toBe(hints.length);
    expect(funds.length).toBeGreaterThan(0);
  });

  it("flags reverting reads and estimates once per reason", () => {
    const revert = { reason: "Underfunded(1, 5)" };
    const hints = remediationHints({
      profile: profile(
        gas(),
        rpc({
          errors: 3,
          failures: [
            { method: "eth_estimateGas", message: "reverted", revert },
            { method: "eth_getLogs", message: "bad range", revert },
            { method: "eth_call", message: "reverted", revert },
          ],
        }),
      ),
    });
    expect(hints).toEqual([
      "eth_estimateGas reverted with Underfunded(1, 5): the call would revert on chain. Check its preconditions, or reproduce it with simulateContract() for the decoded error.",
      "eth_call reverted with Underfunded(1, 5): the call would revert on chain. Check its preconditions, or reproduce it with simulateContract() for the decoded error.",
    ]);
  });

  it("points at pending transactions, from the pool or the profile", () => {
    expect(
      remediationHints({
        profile: profile(),
        pool: { pending: 2, queued: 0 },
      })[0],
    ).toMatch(
      /^2 transaction\(s\) still pending in the pool \(see txpool\.json\): automine is off/,
    );
    expect(
      remediationHints({
        profile: profile(gas([tx({ status: "pending", gasUsed: 0 })])),
      })[0],
    ).toMatch(/^1 transaction\(s\) still pending: automine is off/);
  });

  it("maps library error codes and node messages to fixes", () => {
    const stopped = new AnvilTestClientError("CONTAINER_STOPPED", "stopped");
    expect(remediationHints({ profile: profile(), error: stopped })[0]).toMatch(
      /^The node was stopped while the test still used it/,
    );
    const cases: [unknown, RegExp][] = [
      [new Error("nonce too low"), /^Nonce mismatch/],
      [new Error("No Signer available"), /^anvil cannot sign for this sender/],
      [
        new Error("max fee per gas less than block base fee"),
        /^The fee is below/,
      ],
      [new Error("intrinsic gas too low"), /^Not enough gas/],
      [
        new Error("transaction gas exceeds block gas limit"),
        /^The transaction's gas exceeds the block gas limit/,
      ],
      [
        new Error('Timed out while waiting for transaction with hash "0x1"'),
        /^No block included the transaction/,
      ],
      [
        new Error('The method "foo_bar" does not exist / is not available.'),
        /^The node does not support this JSON-RPC method/,
      ],
      [new Error("fetch failed"), /^The node stopped answering/],
      [
        Object.assign(new Error("x"), { name: "ChainMismatchError" }),
        /^Chain id mismatch/,
      ],
      [{ shortMessage: "nonce too high" }, /^Nonce mismatch/],
      [
        { code: "NOT_STARTED" },
        /^The useAnvil\(\) handle was used before beforeAll/,
      ],
    ];
    for (const [error, hint] of cases) {
      expect(remediationHints({ profile: profile(), error })[0]).toMatch(hint);
    }
    // Also from failed calls.
    expect(
      remediationHints({
        profile: profile(
          gas(),
          rpc({
            errors: 1,
            failures: [{ method: "foo", code: -32601, message: "x" }],
          }),
        ),
      })[0],
    ).toMatch(/does not support this JSON-RPC method/);
  });

  it("explains exceeded budgets with the top consumers", () => {
    const hints = remediationHints({
      profile: profile(
        gas(
          [
            tx({ gasUsed: 90_000 }),
            tx({ gasUsed: 10_000, function: "approve(address,uint256)" }),
          ],
          {
            opcodes: [{ op: "SSTORE", count: 4, gas: 60_000, share: 0.75 }],
          },
        ),
        rpc({
          duplicates: [{ method: "eth_getBalance", params: "[]", count: 9 }],
        }),
      ),
      warnings: [
        {
          threshold: "gasPerTest",
          limit: 1,
          actual: 2,
          message: "t: gas 2 > gasPerTest 1",
        },
        {
          threshold: "duplicateRpcCallsPerTest",
          limit: 1,
          actual: 8,
          message: "t: duplicates",
        },
      ],
    });
    expect(hints).toEqual([
      "Budget exceeded: t: gas 2 > gasPerTest 1.",
      "Budget exceeded: t: duplicates.",
      `Most gas: deposit(uint256) 0xabababab… on ${TO} used 90000.`,
      "Most expensive opcode: SSTORE (4×, 60000 gas, 75% of execution).",
      "Most repeated call: eth_getBalance ×9 with the same params: cache the result, use multicall / withBatch(), or withCacheTime().",
    ]);
    expect(
      remediationHints({
        profile: profile(),
        warnings: [
          { threshold: "gasPerTest", limit: 1, actual: 2, message: "m" },
          {
            threshold: "duplicateRpcCallsPerTest",
            limit: 1,
            actual: 2,
            message: "d",
          },
        ],
      }),
    ).toEqual(["Budget exceeded: m.", "Budget exceeded: d."]);
  });

  it("suggests --steps-tracing, ABIs and logs when they would help", () => {
    const hints = remediationHints({
      profile: profile(
        gas(
          [
            tx({
              status: "reverted",
              revert: {
                reason:
                  "custom error 0xdb42144d (unknown: register the contract's ABI to decode it)",
              },
            }),
          ],
          {
            opcodeProfiling: "unavailable",
          },
        ),
      ),
      quietLogs: true,
    });
    expect(hints.slice(-3)).toEqual([
      "For a per-opcode gas breakdown, start anvil with evm.withStepsTracing() (opcode steps for debug_traceTransaction).",
      "Register the contracts' ABIs to decode custom errors and name functions: withDiagnostics((d) => d.withAbis(abi)), anvil.diagnostics.registerAbi(abi) or anvil.contractAbi().",
      "anvil ran with --quiet, so anvil.log is empty: remove logs.quiet() to capture the node's log in failure artifacts.",
    ]);
  });

  it("says when the failure is in the test's own expectations", () => {
    expect(
      remediationHints({
        profile: profile(),
        error: new Error("expect(received).toBe(expected)"),
      }),
    ).toEqual([
      "No transaction reverted and no JSON-RPC call failed: the failure is in the test's own expectations. Compare them with the receipts and the call log in report.json.",
    ]);
    expect(remediationHints({ profile: profile() })).toEqual([]);
    expect(
      remediationHints({ profile: profile(), error: "thrown string" }),
    ).toHaveLength(1);
  });
});
