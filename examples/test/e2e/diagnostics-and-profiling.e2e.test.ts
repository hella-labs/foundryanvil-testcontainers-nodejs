/**
 * Workflow: knowing why a test failed and what it cost — failure artifacts
 * with decoded reverts and remediation hints, per-test gas (down to opcodes)
 * and JSON-RPC profiles, isolation of concurrent tests, budgets and reports.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import {
  AnvilContainer,
  AnvilOptions,
  AnvilTransactionRevertedError,
  formatReport,
  type StartedAnvilContainer,
  useAnvil,
} from "@hellaweb3/foundryanvil-testcontainers-nodejs";
import { type Address, parseEther } from "viem";
import {
  balanceOf,
  deployToken,
  deployVault,
  exampleToken,
  mint,
  priceConsumer,
  timeLockVault,
} from "../../src";
import { captureStderr } from "../support/console";

let token: Address;
let vault: Address;
let alice: Address;
let bob: Address;

// #region diagnostics-node
const anvil = useAnvil(
  new AnvilContainer(
    new AnvilOptions().evm.withStepsTracing(), // opcode-level gas
  )
    .withTestClient((client) => client.withAccount(0))
    .withDiagnostics(
      (diagnostics) =>
        diagnostics
          .withVerbosity("standard") // "minimal" | "standard" | "debug"
          .withAbis(exampleToken.abi, timeLockVault.abi) // decode reverts, name functions
          .withThresholds({ gasPerTest: 1_000_000, rpcCallsPerTest: 200 }) // warn above
          .withReports("json", "text"), // suite report when the file finishes
    ),
  {
    setup: async (node) => {
      [, alice, bob] = await node.addresses();
      token = await deployToken(node.testClient);
      vault = await deployVault(node.testClient, token, 0n);
      await mint(node.testClient, token, alice, parseEther("10"));
      await mint(node.testClient, token, bob, parseEther("10"));
    },
  },
);
// #endregion diagnostics-node

// Two examples below fail on purpose; their console reports are captured.
afterEach(() => jest.restoreAllMocks());

/** `account` approves the vault and deposits `amount`. */
async function approveAndDeposit(account: Address, amount: bigint) {
  const client = anvil.testClientFor(account);
  await anvil.confirm(
    client.writeContract({
      address: token,
      abi: exampleToken.abi,
      functionName: "approve",
      args: [vault, amount],
    }),
  );
  return anvil.confirm(
    client.writeContract({
      address: vault,
      abi: timeLockVault.abi,
      functionName: "deposit",
      args: [amount],
    }),
  );
}

describe("diagnostics and profiling", () => {
  it("profiles the gas of every test, down to opcodes", async () => {
    const receipt = await approveAndDeposit(alice, parseEther("1"));
    // #region gas-profile
    const { gas } = await anvil.diagnostics.currentProfile();
    expect(gas.transactions.map((tx) => [tx.function, tx.status])).toEqual([
      ["approve(address,uint256)", "success"],
      ["deposit(uint256)", "success"],
    ]);
    const [approve, deposit] = gas.transactions;
    expect(gas.total).toBe(approve.gasUsed + deposit.gasUsed);
    expect(deposit.gasUsed).toBe(Number(receipt.gasUsed));

    // With --steps-tracing: where the deposit's gas went.
    const expensive = deposit.opcodes!.opcodes.map((op) => op.op);
    expect(expensive).toEqual(
      expect.arrayContaining(["SSTORE", "SLOAD", "CALL", "LOG3"]),
    );
    expect(deposit.opcodes!.executionGas + deposit.opcodes!.intrinsicGas).toBe(
      deposit.gasUsed,
    );
    // #endregion gas-profile
  });

  it("measures a single operation against a gas budget", async () => {
    // #region measure
    const { result: receipt, profile } = await anvil.diagnostics.measure(
      "approve and deposit",
      () => approveAndDeposit(bob, parseEther("2")),
    );
    expect(receipt.status).toBe("success");
    expect(profile.gas.transactions).toHaveLength(2);
    expect(profile.gas.total).toBeLessThan(200_000); // the operation's budget
    const calls = (method: string) =>
      profile.rpc.methods.find((m) => m.method === method)?.count ?? 0;
    expect(calls("eth_sendTransaction")).toBe(2);
    expect(calls("eth_getTransactionReceipt")).toBeGreaterThanOrEqual(2); // confirm() may poll
    // #endregion measure
  });

  it("counts JSON-RPC calls per method and spots repeated calls", async () => {
    // #region rpc-profile
    for (const account of [alice, alice, bob]) {
      await balanceOf(anvil.testClient, token, account);
    }
    const { rpc } = await anvil.diagnostics.currentProfile();
    expect(rpc.total).toBe(3);
    expect(rpc.methods).toEqual([
      expect.objectContaining({ method: "eth_call", count: 3, errors: 0 }),
    ]);
    // alice's balance was read twice with the same params:
    expect(rpc.duplicates).toEqual([
      expect.objectContaining({ method: "eth_call", count: 2 }),
    ]);
    expect(rpc.duplicateCalls).toBe(1);
    // #endregion rpc-profile
  });

  it("includes failed transactions with their decoded reasons", async () => {
    // #region failed-transactions
    // bob deposits without approving: mined, but reverted.
    const hash = await anvil.testClientFor(bob).writeContract({
      address: vault,
      abi: timeLockVault.abi,
      functionName: "deposit",
      args: [1n],
    });
    await anvil.confirm(hash, { throwOnRevert: false });

    const { gas } = await anvil.diagnostics.currentProfile();
    expect(gas.reverted).toBe(1);
    expect(gas.transactions[0]).toEqual(
      expect.objectContaining({
        hash,
        status: "reverted",
        function: "deposit(uint256)",
        revert: expect.objectContaining({
          errorName: "InsufficientAllowance",
          reason: `InsufficientAllowance(${vault}, 0, 1)`,
        }) as unknown,
      }),
    );
    expect(gas.total).toBeGreaterThan(0); // reverted transactions cost gas too
    // #endregion failed-transactions
  });

  it("writes failure artifacts with remediation hints", async () => {
    const stderr = captureStderr(); // this example fails on purpose
    // #region failure-artifacts
    // useAnvil() does this for every failing test; runTest() runs one inline.
    await expect(
      anvil.diagnostics.runTest("bob deposits without approval", async () => {
        const hash = await anvil.testClientFor(bob).writeContract({
          address: vault,
          abi: timeLockVault.abi,
          functionName: "deposit",
          args: [1n],
        });
        await anvil.confirm(hash); // throws: reverted
      }),
    ).rejects.toBeInstanceOf(AnvilTransactionRevertedError);

    const report = anvil.diagnostics.reports.at(-1)!;
    expect(report.test.status).toBe("failed");
    expect(report.hints[0]).toMatch(
      /^deposit\(uint256\) 0x[0-9a-f]{8}… on 0x[0-9a-fA-F]{40} reverted: InsufficientAllowance\(/,
    );
    const files = fs.readdirSync(report.artifactsDir!);
    expect(files).toEqual(
      expect.arrayContaining([
        "summary.txt", // start here: what failed, hints, gas, JSON-RPC
        "report.json", // everything, machine-readable
        "anvil.log", // the node's log
        "txpool.json", // pending and queued transactions
        "receipts.json",
        "traces", // call trace per transaction
        "node.json", // command line, anvil_nodeInfo, anvil_metadata
      ]),
    );
    const summary = fs.readFileSync(
      path.join(report.artifactsDir!, "summary.txt"),
      "utf8",
    );
    expect(summary).toContain("✖ FAILED · bob deposits without approval");
    expect(summary).toContain("What to check:");
    // #endregion failure-artifacts
    // What the console showed (useAnvil() prints the same for failing tests):
    expect(stderr.text()).toContain(
      `[anvil-diagnostics] ✖ bob deposits without approval — artifacts: ${path.join(report.artifactsDir!, "summary.txt")}`,
    );
  });

  it("keeps concurrent tests apart", async () => {
    // #region concurrent-tests
    // Each runTest() scope records only its own calls, even when they overlap.
    await Promise.all(
      [alice, bob].map((account) =>
        anvil.diagnostics.runTest(`deposit as ${account}`, () =>
          approveAndDeposit(account, 1n),
        ),
      ),
    );
    const [first, second] = anvil.diagnostics.reports.slice(-2);
    expect(first.gas.transactions).toHaveLength(2);
    expect(second.gas.transactions).toHaveLength(2);
    const senders = [first, second].map((report) =>
      report.gas.transactions.map((tx) => tx.from),
    );
    expect(new Set(senders[0]).size).toBe(1); // one account each
    expect(senders[0][0]).not.toBe(senders[1][0]);
    // #endregion concurrent-tests
  });

  describe("with fixtures built in beforeEach", () => {
    // #region reset-in-hooks
    beforeEach(async () => {
      await mint(anvil.testClient, token, alice, 1n); // fixture work…
      anvil.diagnostics.reset(); // …that doesn't count towards the test
    });

    it("profiles only the test body", async () => {
      await balanceOf(anvil.testClient, token, alice);
      const profile = await anvil.diagnostics.currentProfile();
      expect(profile.gas.transactions).toEqual([]); // no mint
      expect(profile.rpc.total).toBe(1);
    });
    // #endregion reset-in-hooks
  });

  it("captures artifacts on demand and decodes with more ABIs", async () => {
    // #region capture-now
    anvil.diagnostics.registerAbi(priceConsumer.abi); // e.g. a contract deployed later
    try {
      await anvil.confirm(
        anvil.testClientFor(bob).writeContract({
          address: vault,
          abi: timeLockVault.abi,
          functionName: "withdraw",
        }),
      );
    } catch (error) {
      // Keep the evidence before cleaning up, then carry on.
      const report = await anvil.diagnostics.captureArtifacts({
        name: "withdraw before depositing",
        error,
      });
      expect(report.gas.transactions[0].revert?.errorName).toBe(
        "NothingToWithdraw",
      );
      expect(fs.existsSync(report.artifactsDir!)).toBe(true);
    }
    // #endregion capture-now
  });

  it("reports the suite so far", async () => {
    // #region suite-report
    const suite = await anvil.diagnostics.suiteReport();
    expect(suite.suite).toBe("test/e2e/diagnostics-and-profiling.e2e.test.ts");
    expect(suite.tests.total).toBe(anvil.diagnostics.reports.length);
    expect(suite.gas.total).toBeGreaterThan(0);
    expect(suite.rpc.methods[0].count).toBeGreaterThan(0); // busiest method
    expect(suite.outsideTests.gas.transactions).toHaveLength(4); // setup
    expect(formatReport(suite)).toContain("Anvil diagnostics · suite");

    // finishSuite() (useAnvil's afterAll) writes the configured exports;
    // exportReports() writes them on demand.
    const [json, text] = await anvil.diagnostics.exportReports([
      "json",
      "text",
    ]);
    expect(path.basename(json)).toBe("suite-report.json");
    expect(fs.readFileSync(text, "utf8")).toContain("JSON-RPC by method");
    // #endregion suite-report
  });

  it("exposes its settings", () => {
    // #region settings
    expect(anvil.diagnostics.enabled).toBe(true); // ANVIL_DIAGNOSTICS=off disables
    expect(anvil.diagnostics.suite).toBe(
      "test/e2e/diagnostics-and-profiling.e2e.test.ts", // names the artifacts folder
    );
    expect(anvil.diagnostics.configuration).toMatchObject({
      verbosity: "standard",
      artifacts: "on-failure",
      reports: ["json", "text"],
    });
    // #endregion settings
  });
});

describe("without useAnvil()", () => {
  let node: StartedAnvilContainer;

  // #region manual-lifecycle
  beforeAll(async () => {
    node = await new AnvilContainer()
      .withDiagnostics((diagnostics) =>
        diagnostics.withThresholds({ gasPerTest: 30_000 }, "fail"),
      )
      .start();
    node.diagnostics.beginSuite(); // names the suite, clears its old artifacts
  }, 120_000);

  beforeEach(() => node.diagnostics.beginTest());
  // Profiles the test, checks budgets, writes artifacts when it failed.
  afterEach(() => node.diagnostics.endTest());

  afterAll(async () => {
    await node?.diagnostics.finishSuite(); // exports and GitHub summary
    await node?.stop();
  });
  // #endregion manual-lifecycle

  it("stays within its gas budget", async () => {
    const [from, to] = await node.addresses();
    await node.sendEthTransaction(from, to, "1"); // 21 000 gas
  });

  it("fails a test over its gas budget", async () => {
    const stderr = captureStderr(); // this example fails on purpose
    // #region budgets
    const [from, to] = await node.addresses();
    await node.sendEthTransaction(from, to, "1");
    await node.sendEthTransaction(from, to, "1"); // 42 000 > gasPerTest 30 000

    // In afterEach, endTest() throws this and fails the test:
    await expect(
      node.diagnostics.endTest({ status: "passed" }),
    ).rejects.toThrow(/Budget exceeded: .*gas 42,000 > gasPerTest 30,000/);
    const report = node.diagnostics.reports.at(-1)!;
    expect(report.warnings.map((warning) => warning.threshold)).toEqual([
      "gasPerTest",
    ]);
    // #endregion budgets
    expect(stderr.text()).toContain(
      "[anvil-diagnostics] ⚠ without useAnvil() fails a test over its gas budget: gas 42,000 > gasPerTest 30,000",
    );
    node.diagnostics.beginTest(); // (afterEach ends this one)
  });
});
