import {
  type AnvilProfile,
  type AnvilSuiteReport,
  type AnvilTestReport,
  DIAGNOSTICS_SCHEMA_VERSION,
  formatReport,
} from "../../../src";

const HASH = `0x${"ab".repeat(32)}` as const;

const PROFILE: AnvilProfile = {
  name: "deposit",
  durationMs: 1234,
  gas: {
    total: 66_000,
    totalFee: "1500000000000000",
    succeeded: 1,
    reverted: 1,
    pending: 0,
    rejected: 1,
    transactions: [
      {
        method: "eth_sendTransaction",
        hash: HASH,
        status: "success",
        to: "0x1111111111111111111111111111111111111111",
        function: "deposit(uint256)",
        gasUsed: 45_000,
        opcodes: {
          executionGas: 24_000,
          intrinsicGas: 21_000,
          steps: 10,
          opcodes: [{ op: "SSTORE", count: 1, gas: 20_000, share: 0.8333 }],
        },
      },
      {
        method: "eth_sendTransaction",
        hash: HASH,
        status: "reverted",
        contractAddress: "0xc0de",
        gasUsed: 21_000,
        revert: { reason: "Nope()" },
        opcodes: {
          executionGas: 0,
          intrinsicGas: 21_000,
          steps: 0,
          opcodes: [],
        },
      },
      {
        method: "eth_sendTransaction",
        status: "rejected",
        gasUsed: 0,
        to: null,
        error: "insufficient funds",
      },
    ],
    opcodes: [{ op: "SSTORE", count: 1, gas: 20_000, share: 0.8333 }],
    opcodeProfiling: "collected",
  },
  rpc: {
    total: 30,
    errors: 1,
    totalMs: 12.5,
    methods: Array.from({ length: 14 }, (_, i) => ({
      method: `m_${i}`,
      count: 14 - i,
      errors: i === 0 ? 1 : 0,
      totalMs: 1,
      maxMs: 1,
    })),
    duplicates: [{ method: "eth_getBalance", params: '["0x1"]', count: 3 }],
    duplicateCalls: 2,
    failures: [
      { method: "eth_call", message: "reverted", revert: { reason: "Nope()" } },
      { method: "eth_getLogs", message: "range too large" },
    ],
    calls: [],
  },
};

const TEST: AnvilTestReport = {
  ...PROFILE,
  schemaVersion: DIAGNOSTICS_SCHEMA_VERSION,
  test: {
    id: "suite/deposit-abc123",
    name: "deposit",
    file: "test/vault.test.ts",
    status: "failed",
    attempt: 2,
    error: { name: "Error", message: "boom\nstack" },
    startedAt: "2026-01-01T00:00:00.000Z",
    endedAt: "2026-01-01T00:00:01.234Z",
    durationMs: 1234,
  },
  run: {
    id: "run-1",
    environment: "github-actions",
    url: "https://ci/run/1",
    worker: "3",
    pid: 10,
    node: "v22",
  },
  node: {
    rpcUrl: "http://127.0.0.1:8545",
    chainId: 31337,
    containerId: "c",
    command: "anvil",
    clientVersion: "anvil/v1.6.0",
    blockNumber: 9,
    forking: false,
    stepsTracing: true,
  },
  warnings: [
    {
      threshold: "gasPerTest",
      limit: 1,
      actual: 2,
      message: "deposit: gas 2 > gasPerTest 1",
    },
  ],
  hints: ["first hint", "second hint"],
  artifactsDir: "anvil-diagnostics/suite/deposit-abc123",
};

describe("formatReport", () => {
  it("renders an operation profile", () => {
    const text = formatReport(PROFILE);
    expect(text).toContain("Profile of deposit (1,234 ms)");
    expect(text).toContain(
      "Gas: 66,000 in 3 transaction(s) (1 ok, 1 reverted, 0 pending, 1 rejected) · fees 0.0015 ETH",
    );
    expect(text).toMatch(
      /1 +success +45,000 +deposit\(uint256\) +0x111111…1111 +0xababab…abab/,
    );
    expect(text).toMatch(
      /2 +reverted +21,000 +– +0xc0de +0xababab…abab +→ Nope\(\)/,
    );
    expect(text).toMatch(/3 +rejected +0 +– +– +– +→ insufficient funds/);
    expect(text).toContain(
      "#1 opcodes: SSTORE 20,000 (83%, ×1); execution 24,000, intrinsic 21,000",
    );
    expect(text).toContain("Expensive opcodes: SSTORE 20,000 (83%, ×1)");
    expect(text).toContain(
      "JSON-RPC: 30 call(s) (1 failed) in 12.5 ms · 2 duplicate(s)",
    );
    expect(text).toMatch(/m_0 +×14 +1 failed +1 ms +max 1 ms/);
    expect(text).toContain("… 2 more method(s)");
    expect(text).toContain('repeated ×3: eth_getBalance ["0x1"]');
    expect(text).toContain("failed: eth_call: reverted with Nope()");
    expect(text).toContain("failed: eth_getLogs: range too large");
  });

  it("renders a test report with metadata, hints and warnings", () => {
    const text = formatReport(TEST);
    expect(text.split("\n")[0]).toBe("Anvil diagnostics · ✖ FAILED · deposit");
    expect(text).toMatch(
      /duration +1,234 ms · attempt 2 · 2026-01-01T00:00:00\.000Z/,
    );
    expect(text).toMatch(
      /run +run-1 · worker 3 · pid 10 · https:\/\/ci\/run\/1/,
    );
    expect(text).toMatch(
      /node +http:\/\/127\.0\.0\.1:8545 · chain 31337 · anvil\/v1\.6\.0 · block 9/,
    );
    expect(text).toMatch(/artifacts +anvil-diagnostics\/suite\/deposit-abc123/);
    expect(text).toMatch(/error +Error: boom$/m);
    expect(text).toContain("What to check:\n  1. first hint\n  2. second hint");
    expect(text).toContain("Warnings:\n  ⚠ deposit: gas 2 > gasPerTest 1");
  });

  it("renders passed and unknown tests without optional fields", () => {
    const passed: AnvilTestReport = {
      ...TEST,
      test: {
        ...TEST.test,
        status: "passed",
        file: undefined,
        error: undefined,
      },
      run: { id: "local", environment: "local", pid: 1, node: "v22" },
      node: { ...TEST.node, clientVersion: undefined, blockNumber: undefined },
      gas: {
        ...TEST.gas,
        transactions: [],
        totalFee: "0",
        opcodes: [],
        opcodeProfiling: "unavailable",
      },
      warnings: [],
      hints: [],
      artifactsDir: undefined,
    };
    const text = formatReport(passed);
    expect(text.split("\n")[0]).toBe("Anvil diagnostics · ✔ passed · deposit");
    expect(text).toMatch(/file +–/);
    expect(text).not.toMatch(/What to check|Warnings:|artifacts|error /);
    expect(text).toContain(
      "Opcode breakdown unavailable: start anvil with evm.withStepsTracing().",
    );
    expect(text).not.toContain("fees");
    expect(
      formatReport({ ...passed, test: { ...passed.test, status: "unknown" } }),
    ).toMatch(/^Anvil diagnostics · \? unknown · deposit/);
  });

  it("renders a suite report", () => {
    const suite: AnvilSuiteReport = {
      schemaVersion: DIAGNOSTICS_SCHEMA_VERSION,
      suite: "test/vault.test.ts",
      run: TEST.run,
      node: TEST.node,
      startedAt: "a",
      endedAt: "b",
      tests: { total: 3, passed: 1, failed: 1, unknown: 1 },
      gas: {
        total: 90_000,
        averagePerTest: 30_000,
        maxPerTest: 60_000,
        transactions: 4,
        reverted: 1,
        opcodes: [{ op: "SSTORE", count: 2, gas: 40_000, share: 0.6 }],
      },
      rpc: {
        total: 50,
        errors: 1,
        averagePerTest: 17,
        maxPerTest: 30,
        duplicateCalls: 4,
        methods: PROFILE.rpc.methods.slice(0, 2),
      },
      outsideTests: { ...PROFILE, name: "outside tests" },
      testReports: [
        {
          id: "a",
          name: "first",
          status: "passed",
          durationMs: 5,
          gas: 30_000,
          transactions: 1,
          revertedTransactions: 0,
          rpcCalls: 10,
          duplicateRpcCalls: 0,
          warnings: 0,
        },
        {
          id: "b",
          name: "second",
          status: "failed",
          durationMs: 6,
          gas: 60_000,
          transactions: 3,
          revertedTransactions: 1,
          rpcCalls: 30,
          duplicateRpcCalls: 4,
          warnings: 2,
          artifactsDir: "dir/b",
        },
        {
          id: "c",
          name: "third",
          status: "unknown",
          durationMs: 7,
          gas: 0,
          transactions: 0,
          revertedTransactions: 0,
          rpcCalls: 10,
          duplicateRpcCalls: 0,
          warnings: 0,
        },
      ],
      warnings: [
        {
          threshold: "gasPerSuite",
          limit: 1,
          actual: 2,
          message: "suite over budget",
        },
      ],
    };
    const text = formatReport(suite);
    expect(text).toContain("Anvil diagnostics · suite test/vault.test.ts");
    expect(text).toContain(
      "3 test(s): 1 passed, 1 failed, 1 unknown · run run-1",
    );
    expect(text).toContain(
      "gas: 90,000 total · 30,000 avg/test · 60,000 max · 4 tx (1 reverted)",
    );
    expect(text).toContain(
      "JSON-RPC: 50 calls · 17 avg/test · 30 max · 1 failed · 4 duplicate(s)",
    );
    expect(text).toContain("opcodes: SSTORE 40,000 (60%, ×2)");
    expect(text).toMatch(
      /✖ +second +60,000 +3 \(1 reverted\) +30 +4 +6 ms +⚠ 2/,
    );
    expect(text).toMatch(/\? +third/);
    expect(text).toContain(
      "Outside tests (setup, hooks): 66,000 gas in 3 tx · 30 JSON-RPC calls",
    );
    expect(text).toContain("Artifacts:\n  second: dir/b");
    expect(text).toContain("Warnings:\n  ⚠ suite over budget");
    const empty = formatReport({
      ...suite,
      testReports: [],
      warnings: [],
      gas: { ...suite.gas, opcodes: [] },
      rpc: { ...suite.rpc, methods: [] },
    });
    expect(empty).not.toMatch(/Artifacts:|Warnings:|opcodes:/);
  });
});
