import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { parseAbi } from "viem";
import {
  AnvilDiagnostics,
  AnvilOptions,
  AnvilTestReport,
  DiagnosticsOptions,
  StartedAnvilContainer,
} from "../../../src";
import { testWarnings } from "../../../src/diagnostics/anvil-diagnostics";
import { FakeStartedTestContainer } from "../../helpers/fake-started-container";
import { MockRpcServer } from "../../helpers/mock-rpc-server";
import { byCodePoint } from "../../../src/text";

const HASH = `0x${"11".repeat(32)}`;
const RECEIVER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const ABI = parseAbi(["function deposit(uint256 amount)"]);

function readJson<T>(...parts: string[]): T {
  return JSON.parse(fs.readFileSync(path.join(...parts), "utf8")) as T;
}

const afterAllCleanups: (() => void)[] = [];
afterEach(() => afterAllCleanups.splice(0).forEach((cleanup) => cleanup()));

describe("AnvilDiagnostics", () => {
  let rpc: MockRpcServer;
  let fake: FakeStartedTestContainer;
  let tmp: string;
  let stderr: jest.SpyInstance;
  let stdout: jest.SpyInstance;

  const written = () =>
    stderr.mock.calls.map(([text]) => String(text)).join("");
  const annotations = () =>
    stdout.mock.calls
      .map(([text]) => String(text))
      .filter((t) => t.startsWith("::"))
      .join("");

  function node(
    configure: (d: DiagnosticsOptions) => DiagnosticsOptions = (d) => d,
    options: AnvilOptions = new AnvilOptions(),
    env: NodeJS.ProcessEnv = {},
  ): StartedAnvilContainer {
    const configuration = options.build();
    return new StartedAnvilContainer(fake, {
      rpcUrl: rpc.url,
      chainId: 31337,
      configuration,
      artifactsDir: path.resolve("test/artifacts"),
      diagnostics: configure(new DiagnosticsOptions().withOutputDir(tmp)).build(
        configuration,
        env,
      ),
    });
  }

  const send = (anvil: StartedAnvilContainer) =>
    anvil.testClient.sendTransaction({
      account: rpc.accounts[0],
      to: RECEIVER,
      value: 1n,
      data: "0xb6b55f250000000000000000000000000000000000000000000000000000000000000001",
    } as never);

  beforeEach(async () => {
    rpc = await new MockRpcServer().start();
    fake = new FakeStartedTestContainer("127.0.0.1", { 8545: rpc.port });
    fake.logOutput = `eth_sendTransaction\n    Transaction: ${HASH}\n    Gas used: 21000\n`;
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "anvil-diagnostics-"));
    stderr = jest.spyOn(process.stderr, "write").mockImplementation(() => true);
    stdout = jest.spyOn(process.stdout, "write").mockImplementation(() => true);
  });

  afterEach(async () => {
    stderr.mockRestore();
    stdout.mockRestore();
    await rpc.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("is on by default, with defaults when the container gave no settings", () => {
    const anvil = new StartedAnvilContainer(fake, {
      rpcUrl: rpc.url,
      chainId: 31337,
      configuration: new AnvilOptions().build(),
      artifactsDir: tmp,
    });
    expect(anvil.diagnostics).toBeInstanceOf(AnvilDiagnostics);
    expect(anvil.diagnostics.enabled).toBe(true);
    expect(anvil.diagnostics.configuration.verbosity).toBe("standard");
    expect(anvil.diagnostics.suite).toBe(
      "test/unit/diagnostics/anvil-diagnostics.test.ts",
    );
  });

  it("profiles a passing test without writing anything or extra round trips", async () => {
    const anvil = node();
    anvil.diagnostics.beginSuite();
    anvil.diagnostics.beginTest("sends");
    await anvil.confirm(send(anvil));
    await anvil.getBalance(RECEIVER);
    await anvil.testClient.getChainId(); // answered locally: not a call
    rpc.calls.length = 0;
    const report = (await anvil.diagnostics.endTest({
      name: "sends",
      status: "passed",
    }))!;
    expect(rpc.calls).toEqual([]); // the receipt was cached from confirm()
    expect(report.test).toMatchObject({
      name: "sends",
      status: "passed",
      attempt: 1,
    });
    expect(report.test.id).toMatch(
      /^test__unit__diagnostics__anvil-diagnostics\.test\.ts\/sends-[0-9a-f]{6}$/,
    );
    expect(report.gas).toMatchObject({
      total: 21_000,
      succeeded: 1,
      opcodeProfiling: "unavailable",
    });
    expect(report.rpc.methods.map((m) => [m.method, m.count])).toEqual([
      ["eth_getBalance", 1],
      ["eth_getTransactionReceipt", 1],
      ["eth_sendTransaction", 1],
    ]);
    expect(report.artifactsDir).toBeUndefined();
    expect(report.node).toMatchObject({
      rpcUrl: rpc.url,
      chainId: 31337,
      containerId: "fake-container-id",
      command: "anvil --host 0.0.0.0",
    });
    expect(anvil.diagnostics.reports).toEqual([report]);
    expect(fs.readdirSync(tmp)).toEqual([]);
    expect(written()).toBe("");
    // No test running: nothing to end.
    expect(await anvil.diagnostics.endTest()).toBeUndefined();
  });

  it("writes a failing test's artifacts and announces them", async () => {
    const anvil = node();
    anvil.diagnostics.registerAbi(ABI);
    anvil.diagnostics.beginTest();
    rpc.receiptStatus = "0x0";
    await anvil.confirm(send(anvil), { throwOnRevert: false });
    const error = new Error("expected success");
    const report = (await anvil.diagnostics.endTest({
      name: "reverts",
      error,
    }))!;

    expect(report.test.status).toBe("failed"); // an error means failed
    expect(report.test.error).toMatchObject({
      name: "Error",
      message: "expected success",
    });
    expect(report.gas.transactions[0]).toMatchObject({
      status: "reverted",
      function: "deposit(uint256)",
      revert: {
        reason: expect.stringMatching(
          /^execution reverted without data/,
        ) as unknown,
      },
    });
    expect(report.node.clientVersion).toBe("anvil/v1.6.0");
    expect(report.node.blockNumber).toBe(1);
    const dir = report.artifactsDir!;
    expect(path.isAbsolute(dir)).toBe(true); // outside the working directory: absolute
    expect(
      fs.readdirSync(dir, { recursive: true }).map(String).sort(byCodePoint),
    ).toEqual(
      [
        "anvil.log",
        "node.json",
        "receipts.json",
        "report.json",
        "summary.txt",
        "traces",
        path.join("traces", `${HASH}.call.json`),
        "txpool.json",
      ].sort(byCodePoint),
    );
    const summary = fs.readFileSync(path.join(dir, "summary.txt"), "utf8");
    expect(summary).toContain("✖ FAILED · reverts");
    expect(summary).toContain(
      `Node log about this test's transactions (full log: anvil.log):\n      Transaction: ${HASH}`,
    );
    expect(summary).toContain(
      "receipts.json receipts of the test's transactions",
    );
    expect(
      JSON.parse(fs.readFileSync(path.join(dir, "txpool.json"), "utf8")),
    ).toEqual({
      status: { pending: "0x0", queued: "0x0" },
      content: { pending: {}, queued: {} },
    });
    expect(
      readJson<Record<string, { status: string }>>(dir, "receipts.json")[HASH]
        .status,
    ).toBe("0x0");
    expect(fs.readFileSync(path.join(dir, "anvil.log"), "utf8")).toBe(
      fake.logOutput,
    );
    expect(
      JSON.parse(fs.readFileSync(path.join(dir, "report.json"), "utf8")),
    ).toEqual(JSON.parse(JSON.stringify(report)));
    expect(written()).toContain(
      `[anvil-diagnostics] ✖ reverts — artifacts: ${path.join(dir, "summary.txt")}`,
    );
    expect(written()).toMatch(
      /1\. deposit\(uint256\) 0x11111111… on 0x7099.* reverted/,
    );
    expect(annotations()).toBe(""); // not on GitHub
  });

  it("captures less with minimal and more with debug verbosity", async () => {
    const minimal = node((d) => d.withVerbosity("minimal"));
    minimal.diagnostics.beginTest();
    await minimal.confirm(send(minimal));
    const small = (await minimal.diagnostics.endTest({
      name: "minimal",
      status: "failed",
    }))!;
    const smallFiles = fs.readdirSync(small.artifactsDir!).sort(byCodePoint);
    expect(smallFiles).not.toContain("traces"); // a successful transaction: no trace
    expect(
      JSON.parse(
        fs.readFileSync(path.join(small.artifactsDir!, "txpool.json"), "utf8"),
      ),
    ).toEqual({
      status: { pending: "0x0", queued: "0x0" },
    });

    rpc.overrides.set("debug_traceTransaction", (params) =>
      (params[1] as { tracer?: string }).tracer
        ? { type: "CALL", error: "execution reverted", output: "0x" }
        : {
            structLogs: [
              { op: "SSTORE", gas: 50_000, gasCost: 20_000, depth: 1 },
              { op: "REVERT", gas: 30_000, gasCost: 0, depth: 1 },
            ],
          },
    );
    rpc.receiptStatus = "0x0";
    const debug = node(
      (d) => d.withVerbosity("debug"),
      new AnvilOptions().evm.withStepsTracing(),
    );
    debug.diagnostics.beginTest();
    await debug.confirm(send(debug), { throwOnRevert: false });
    const big = (await debug.diagnostics.endTest({
      name: "debug",
      status: "failed",
    }))!;
    const files = fs
      .readdirSync(big.artifactsDir!, { recursive: true })
      .map(String);
    expect(files).toEqual(
      expect.arrayContaining([
        "state.json",
        path.join("traces", `${HASH}.opcodes.json`),
      ]),
    );
    expect(
      fs.readFileSync(path.join(big.artifactsDir!, "state.json"), "utf8"),
    ).toBe('{"block":{"number":"0x1"},"accounts":{}}');
    expect(
      readJson<{ inspect: unknown }>(big.artifactsDir!, "txpool.json").inspect,
    ).toEqual({
      pending: {},
      queued: {},
    });
    expect(big.gas.opcodeProfiling).toBe("collected");
    expect(big.rpc.calls[0].params).toBeDefined(); // debug records params
    const summary = fs.readFileSync(
      path.join(big.artifactsDir!, "summary.txt"),
      "utf8",
    );
    expect(summary).toContain("anvil.log     the node's log (all lines)");
    expect(summary).toContain(
      "and opcode steps (*.opcodes.json) of reverted transactions",
    );
    expect(summary).toContain(
      "state.json    chain state: `anvil --load-state state.json` to reproduce",
    );
  });

  it("reads the outcome from Vitest and Mocha hook contexts", async () => {
    const anvil = node((d) => d.withArtifacts("never"));
    anvil.diagnostics.beginTest();
    const vitest = await anvil.diagnostics.endTest({
      task: { name: "v", result: { state: "fail", errors: [new Error("x")] } },
    });
    expect(vitest?.test).toMatchObject({ name: "v", status: "failed" });
    expect(vitest?.artifactsDir).toBeUndefined(); // never
    anvil.diagnostics.beginTest();
    const mocha = await anvil.diagnostics.endTest({
      currentTest: { title: "m", state: "passed" },
    });
    expect(mocha?.test).toMatchObject({ name: "m", status: "passed" });
    anvil.diagnostics.beginTest("fallback name");
    const detected = await anvil.diagnostics.endTest();
    expect(detected?.test.name).toBe(expect.getState().currentTestName); // Jest
  });

  it("warns about exceeded thresholds, on the console and GitHub", async () => {
    const anvil = node((d) =>
      d
        .withConsole("summary")
        .withGithubActions("on")
        .withThresholds({
          gasPerTest: 20_000,
          gasPerTransaction: 20_000,
          rpcCallsPerTest: 1,
          duplicateRpcCallsPerTest: 0,
          rpcCallsPerMethod: { eth_getBalance: 1, eth_call: 5 },
        }),
    );
    anvil.diagnostics.beginTest();
    await anvil.confirm(send(anvil));
    await anvil.getBalance(RECEIVER);
    await anvil.getBalance(RECEIVER);
    const report = (await anvil.diagnostics.endTest({
      name: "heavy",
      status: "passed",
    }))!;
    expect(report.warnings.map((w) => w.threshold)).toEqual([
      "gasPerTest",
      "gasPerTransaction",
      "rpcCallsPerTest",
      "duplicateRpcCallsPerTest",
      "rpcCallsPerMethod.eth_getBalance",
    ]);
    expect(report.warnings[0].message).toBe(
      "heavy: gas 21,000 > gasPerTest 20,000",
    );
    expect(report.warnings[1].message).toBe(
      `heavy: 0xb6b55f25 ${HASH} used gas 21,000 > gasPerTransaction 20,000`,
    );
    expect(report.test.status).toBe("passed"); // warn only
    expect(report.hints).toContain(
      "Budget exceeded: heavy: gas 21,000 > gasPerTest 20,000.",
    );
    expect(written()).toContain(
      "[anvil-diagnostics] ⚠ heavy: gas 21,000 > gasPerTest 20,000\n",
    );
    expect(written()).toContain(
      "[anvil-diagnostics] ✔ heavy: gas 21,000 in 1 tx · 4 JSON-RPC calls (1 duplicate)\n",
    );
    expect(annotations()).toContain(
      "::warning file=test/unit/diagnostics/anvil-diagnostics.test.ts,title=Anvil budget%3A gasPerTest::heavy: gas 21,000 > gasPerTest 20,000\n",
    );
  });

  it("fails a test over budget with THRESHOLD_EXCEEDED, after writing its artifacts", async () => {
    const anvil = node((d) =>
      d.withGithubActions("on").withThresholds({ gasPerTest: 1 }, "fail"),
    );
    anvil.diagnostics.beginTest();
    await anvil.confirm(send(anvil));
    await expect(
      anvil.diagnostics.endTest({ name: "over", status: "passed" }),
    ).rejects.toMatchObject({
      name: "AnvilTestClientError",
      code: "THRESHOLD_EXCEEDED",
      message: "Budget exceeded: over: gas 21,000 > gasPerTest 1",
    });
    const [report] = anvil.diagnostics.reports;
    expect(report.test.status).toBe("failed");
    expect(report.test.error?.message).toMatch(/^Budget exceeded/);
    expect(fs.existsSync(path.join(report.artifactsDir!, "summary.txt"))).toBe(
      true,
    );
    expect(annotations()).toContain(
      "::error file=test/unit/diagnostics/anvil-diagnostics.test.ts,title=Anvil diagnostics%3A over::Artifacts: ",
    );
  });

  it("never fails a test because the diagnostics broke", async () => {
    rpc.overrides.set("eth_getTransactionReceipt", () => ({
      transactionHash: HASH,
      status: "0x1",
      gasUsed: "0xnot-hex",
    }));
    const anvil = node();
    anvil.diagnostics.beginTest();
    await send(anvil);
    await expect(
      anvil.diagnostics.endTest({ status: "passed" }),
    ).resolves.toBeUndefined();
    expect(written()).toMatch(
      /^\[anvil-diagnostics\] collecting the test's diagnostics failed; the test result is unaffected: /,
    );
    // runTest too, both ways.
    await expect(
      anvil.diagnostics.runTest("ok", () => send(anvil)),
    ).resolves.toBe(HASH);
    await expect(
      anvil.diagnostics.runTest("fails", async () => {
        await send(anvil);
        throw new Error("test error");
      }),
    ).rejects.toThrow("test error");
    expect(anvil.diagnostics.reports).toEqual([]);
  });

  it("isolates runTest() scopes and measures operations", async () => {
    const anvil = node();
    anvil.diagnostics.beginTest("outer");
    let counter = 0;
    rpc.overrides.set(
      "eth_sendTransaction",
      () => `0x${(++counter).toString(16).padStart(64, "0")}`,
    );
    const [a, b] = await Promise.all([
      anvil.diagnostics.runTest("a", async () => {
        await send(anvil);
        return "A";
      }),
      anvil.diagnostics.runTest("b", async () => {
        await anvil.getBalance(RECEIVER);
        const { result, profile } = await anvil.diagnostics.measure(
          "inner",
          () => send(anvil),
        );
        expect(profile.gas.transactions.map((t) => t.hash)).toEqual([result]);
        return "B";
      }),
    ]);
    expect([a, b]).toEqual(["A", "B"]);
    const [first, second] = anvil.diagnostics.reports;
    expect(first.test.name).toBe("a");
    expect(first.rpc.methods.map((m) => m.method)).toEqual([
      "eth_sendTransaction",
    ]);
    expect(second.rpc.methods.map((m) => m.method).sort(byCodePoint)).toEqual([
      "eth_getBalance",
      "eth_sendTransaction", // the measured operation counts for its test too
    ]);
    expect(first.gas.transactions[0].hash).not.toBe(
      second.gas.transactions[0].hash,
    );
    expect((await anvil.diagnostics.currentProfile()).rpc.total).toBe(0); // the outer test saw nothing
    await anvil.getBalance(RECEIVER);
    expect((await anvil.diagnostics.currentProfile()).rpc.total).toBe(1);
    anvil.diagnostics.reset();
    expect((await anvil.diagnostics.currentProfile()).rpc.total).toBe(0);
    await expect(
      anvil.diagnostics.runTest("failing", () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(anvil.diagnostics.reports.at(-1)).toMatchObject({
      test: { name: "failing", status: "failed", error: { message: "boom" } },
    });
    expect(fs.existsSync(anvil.diagnostics.reports.at(-1)!.artifactsDir!)).toBe(
      true,
    );
  });

  it("captures artifacts on demand, e.g. for a failed setup", async () => {
    const anvil = node();
    await send(anvil); // outside any test
    const report = await anvil.diagnostics.captureArtifacts({
      name: "setup",
      status: "failed",
      error: "string error",
    });
    expect(report.test).toMatchObject({
      name: "setup",
      status: "failed",
      error: { name: "Error", message: "string error" },
    });
    expect(report.gas.transactions).toHaveLength(1);
    expect(fs.existsSync(path.join(report.artifactsDir!, "summary.txt"))).toBe(
      true,
    );
    const unnamed = await anvil.diagnostics.captureArtifacts();
    expect(unnamed.test).toMatchObject({
      name: "outside tests",
      status: "unknown",
    });
    expect(anvil.diagnostics.reports).toEqual([]); // not a finished test
  });

  it("survives unreadable logs, a failed state dump and an unwritable folder", async () => {
    fake.getLogSnapshot = () => {
      throw new Error("docker went away");
    };
    rpc.failNext.set("anvil_dumpState", { code: -32602, message: "too big" });
    const anvil = node((d) => d.withStateDump());
    const report = await anvil.diagnostics.captureArtifacts({
      name: "x",
      status: "failed",
    });
    const dir = report.artifactsDir!;
    expect(fs.readFileSync(path.join(dir, "anvil.log"), "utf8")).toBe(
      "(could not read the node's log: docker went away)",
    );
    expect(fs.readFileSync(path.join(dir, "summary.txt"), "utf8")).toContain(
      "(state dump failed: too big)",
    );

    rpc.overrides.set("anvil_dumpState", () => "0x1f8b00"); // truncated gzip
    expect(
      fs.readFileSync(
        path.join(
          (await anvil.diagnostics.captureArtifacts({ name: "y" }))
            .artifactsDir!,
          "summary.txt",
        ),
        "utf8",
      ),
    ).toContain("(state dump failed:");

    const file = path.join(tmp, "a-file");
    fs.writeFileSync(file, "");
    const blocked = node((d) => d.withOutputDir(path.join(file, "sub")));
    const unwritten = await blocked.diagnostics.captureArtifacts({ name: "z" });
    expect(unwritten.artifactsDir).toBeUndefined();
    expect(written()).toMatch(
      /\[anvil-diagnostics\] could not write artifacts to .*a-file/,
    );
  });

  it("records the node's errors when it cannot answer, with quiet logs and a folder under the working directory", async () => {
    for (const method of [
      "txpool_status",
      "anvil_nodeInfo",
      "anvil_metadata",
      "eth_blockNumber",
      "web3_clientVersion",
      "txpool_content",
      "txpool_inspect",
    ]) {
      rpc.failNext.set(method, { code: -32601, message: `${method} down` });
    }
    rpc.overrides.set("anvil_dumpState", () => null); // no state, no error
    const local = fs.mkdtempSync(path.join(process.cwd(), ".diagnostics-"));
    afterAllCleanups.push(() =>
      fs.rmSync(local, { recursive: true, force: true }),
    );
    const options = new AnvilOptions();
    options.logs.quiet();
    const anvil = node(
      (d) => d.withVerbosity("debug").withStateDump().withOutputDir(local),
      options,
    );

    const report = await anvil.diagnostics.captureArtifacts({ name: "down" });
    const dir = report.artifactsDir!;
    expect(path.isAbsolute(dir)).toBe(false); // shown relative to the cwd
    expect(report.node.blockNumber).toBeUndefined();
    expect(readJson(dir, "txpool.json")).toEqual({
      status: { code: -32601, message: "txpool_status down" },
      content: { code: -32601, message: "txpool_content down" },
      inspect: { code: -32601, message: "txpool_inspect down" },
    });
    expect(readJson(dir, "node.json")).toMatchObject({
      nodeInfo: { message: "anvil_nodeInfo down" },
      metadata: { message: "anvil_metadata down" },
    });
    const summary = fs.readFileSync(path.join(dir, "summary.txt"), "utf8");
    expect(summary).toContain("(state dump failed: no state)");
    expect(summary).toContain("– empty: anvil ran with --quiet");

    // A pool status without counts reads as an empty pool.
    rpc.overrides.set("txpool_status", () => ({}));
    rpc.overrides.set("txpool_content", () => ({ pending: {}, queued: {} }));
    const again = await anvil.diagnostics.captureArtifacts({ name: "empty" });
    expect(readJson(again.artifactsDir!, "txpool.json")).toMatchObject({
      status: {},
    });
  });

  it("aggregates, exports and finishes the suite", async () => {
    const summaryFile = path.join(tmp, "summary.md");
    process.env.GITHUB_STEP_SUMMARY = summaryFile;
    afterAllCleanups.push(() => delete process.env.GITHUB_STEP_SUMMARY);
    const anvil = node((d) =>
      d
        .withReports("json", "text")
        .withConsole("summary")
        .withGithubActions("on")
        .withThresholds({ gasPerSuite: 1, rpcCallsPerSuite: 1 }),
    );
    anvil.diagnostics.beginSuite(path.resolve("test/unit/suite.test.ts"));
    await send(anvil); // setup
    anvil.diagnostics.beginTest();
    await anvil.confirm(send(anvil));
    await anvil.diagnostics.endTest({ name: "one", status: "passed" });
    anvil.diagnostics.beginTest();
    await anvil.getBalance(RECEIVER);
    await anvil.diagnostics.endTest({ name: "two", status: "failed" });
    anvil.diagnostics.beginTest();
    await anvil.diagnostics.endTest({ name: "three", status: "unknown" });

    const suite = (await anvil.diagnostics.finishSuite())!;
    expect(suite.suite).toBe("test/unit/suite.test.ts");
    expect(suite.tests).toEqual({ total: 3, passed: 1, failed: 1, unknown: 1 });
    expect(suite.gas).toMatchObject({
      total: 21_000,
      averagePerTest: 7_000,
      maxPerTest: 21_000,
      transactions: 1,
      reverted: 0,
    });
    expect(suite.rpc).toMatchObject({
      total: 3,
      averagePerTest: 1,
      maxPerTest: 2,
      errors: 0,
    });
    expect(suite.rpc.methods.map((m) => [m.method, m.count])).toEqual([
      ["eth_getBalance", 1],
      ["eth_getTransactionReceipt", 1],
      ["eth_sendTransaction", 1],
    ]);
    expect(suite.outsideTests.gas.transactions).toHaveLength(1);
    expect(
      suite.testReports.map((t) => [t.name, t.status, Boolean(t.artifactsDir)]),
    ).toEqual([
      ["one", "passed", false],
      ["two", "failed", true],
      ["three", "unknown", false],
    ]);
    expect(suite.warnings.map((w) => w.threshold)).toEqual([
      "gasPerSuite",
      "rpcCallsPerSuite",
    ]);
    const suiteDir = path.join(tmp, "test__unit__suite.test.ts");
    expect(fs.readdirSync(suiteDir).sort(byCodePoint)).toEqual(
      expect.arrayContaining(["suite-report.json", "suite-report.txt"]),
    );
    expect(
      readJson<{ tests: { total: number } }>(suiteDir, "suite-report.json")
        .tests.total,
    ).toBe(3);
    expect(fs.readFileSync(summaryFile, "utf8")).toContain(
      "Anvil diagnostics · `test/unit/suite.test.ts`",
    );
    expect(written()).toContain(
      "[anvil-diagnostics] suite test/unit/suite.test.ts: 1/3 passed · gas 21,000 · 3 JSON-RPC calls\n",
    );
    expect(written()).toContain(
      "⚠ suite test/unit/suite.test.ts: gas 21,000 > gasPerSuite 1",
    );

    // Explicit exports, and a second node of the same suite gets its own file name.
    const other = node((d) => d.withConsole("silent"));
    other.diagnostics.beginSuite(path.resolve("test/unit/suite.test.ts"));
    const [json] = await other.diagnostics.exportReports(["json"]);
    expect(path.basename(json)).toBe("suite-report-2.json");
    const defaults = await node().diagnostics.exportReports(
      undefined,
      path.join(tmp, "explicit"),
    );
    expect(defaults.map((file) => path.basename(file))).toEqual([
      "suite-report.json",
      "suite-report.txt",
    ]);
    fs.writeFileSync(path.join(tmp, "blocker"), "");
    expect(
      await node().diagnostics.exportReports(
        ["text"],
        path.join(tmp, "blocker"),
      ),
    ).toEqual([]);
    expect(written()).toMatch(/could not write .*blocker/);
  });

  it("fails the suite over budget with THRESHOLD_EXCEEDED", async () => {
    const anvil = node((d) =>
      d.withThresholds({ rpcCallsPerSuite: 0 }, "fail"),
    );
    anvil.diagnostics.beginTest();
    await anvil.getBalance(RECEIVER);
    await anvil.diagnostics
      .endTest({ name: "t", status: "passed" })
      .catch(() => undefined);
    await expect(anvil.diagnostics.finishSuite()).rejects.toMatchObject({
      code: "THRESHOLD_EXCEEDED",
      message: expect.stringMatching(
        /^Suite budget exceeded: suite .*: JSON-RPC calls 1 > rpcCallsPerSuite 0$/,
      ) as unknown,
    });
    // Collection problems are reported, not thrown.
    const broken = node();
    rpc.overrides.set("eth_getTransactionReceipt", () => ({
      transactionHash: HASH,
      status: "0x1",
      gasUsed: "0xzz",
    }));
    await send(broken);
    await expect(broken.diagnostics.finishSuite()).resolves.toBeUndefined();
    expect(written()).toMatch(/finishing the suite's diagnostics failed/);
  });

  it("aggregates opcode gas over the suite's tests", async () => {
    rpc.overrides.set("debug_traceTransaction", () => ({
      structLogs: [
        { op: "SSTORE", gas: 50_000, gasCost: 20_000, depth: 1 },
        { op: "STOP", gas: 30_000, gasCost: 0, depth: 1 },
      ],
    }));
    const anvil = node((d) => d, new AnvilOptions().evm.withStepsTracing());
    for (const name of ["a", "b"]) {
      anvil.diagnostics.beginTest();
      await anvil.confirm(send(anvil));
      await anvil.diagnostics.endTest({ name, status: "passed" });
    }
    const suite = await anvil.diagnostics.suiteReport();
    expect(suite.gas.opcodes).toEqual([
      { op: "SSTORE", count: 2, gas: 40_000, share: 1 },
    ]);
  });

  it("keeps the test's own error when a failing runTest() is also over a failing budget", async () => {
    const anvil = node((d) => d.withThresholds({ rpcCallsPerTest: 0 }, "fail"));
    await expect(
      anvil.diagnostics.runTest("both", async () => {
        await anvil.getBalance(RECEIVER);
        throw new Error("assertion");
      }),
    ).rejects.toThrow("assertion");
    expect(anvil.diagnostics.reports[0].test.error?.message).toBe("assertion");
  });

  it("does nothing when disabled", async () => {
    const anvil = node((d) => d.disable());
    expect(anvil.diagnostics.enabled).toBe(false);
    anvil.diagnostics.beginSuite("x");
    anvil.diagnostics.beginTest();
    await send(anvil);
    expect(
      await anvil.diagnostics.endTest({ status: "failed" }),
    ).toBeUndefined();
    expect(await anvil.diagnostics.runTest("t", () => 7)).toBe(7);
    const { result, profile } = await anvil.diagnostics.measure("m", () =>
      send(anvil),
    );
    expect(result).toBe(HASH);
    expect(profile.rpc.total).toBe(0);
    expect(await anvil.diagnostics.finishSuite()).toBeUndefined();
    expect(fs.readdirSync(tmp)).toEqual([]);
  });

  it("works with minimal custom runtimes (startRuntime() promises only getHost / getMappedPort)", async () => {
    const minimal = {
      getHost: () => "127.0.0.1",
      getMappedPort: () => rpc.port,
      getLogSnapshot: () => "custom runtime log",
    } as unknown as FakeStartedTestContainer;
    const anvil = new StartedAnvilContainer(minimal, {
      rpcUrl: rpc.url,
      chainId: 31337,
      configuration: new AnvilOptions().build(),
      artifactsDir: tmp,
      diagnostics: new DiagnosticsOptions()
        .withOutputDir(tmp)
        .build(undefined, {}),
    });
    const report = await anvil.diagnostics.captureArtifacts({
      name: "custom",
      status: "failed",
    });
    expect(report.node.containerId).toBe("unknown");
    expect(
      fs.readFileSync(path.join(report.artifactsDir!, "anvil.log"), "utf8"),
    ).toBe("custom runtime log");
  });

  it("names functions with ABIs from contractAbi()", async () => {
    const artifacts = fs.mkdtempSync(path.join(tmp, "abis-"));
    fs.writeFileSync(
      path.join(artifacts, "Vault.json"),
      JSON.stringify({ abi: ABI }),
    );
    const anvil = new StartedAnvilContainer(fake, {
      rpcUrl: rpc.url,
      chainId: 31337,
      configuration: new AnvilOptions().build(),
      artifactsDir: artifacts,
      diagnostics: new DiagnosticsOptions()
        .withOutputDir(tmp)
        .build(undefined, {}),
    });
    anvil.contractAbi("Vault.json");
    anvil.diagnostics.beginTest();
    await send(anvil);
    const report = (await anvil.diagnostics.endTest({
      status: "passed",
    })) as AnvilTestReport;
    expect(report.gas.transactions[0].function).toBe("deposit(uint256)");
  });
});

describe("testWarnings", () => {
  it("checks nothing without thresholds", () => {
    expect(
      testWarnings(
        {
          name: "t",
          durationMs: 0,
          gas: {
            total: 1,
            totalFee: "0",
            succeeded: 0,
            reverted: 0,
            pending: 0,
            rejected: 0,
            transactions: [{ method: "m", status: "rejected", gasUsed: 5 }],
            opcodes: [],
            opcodeProfiling: "off",
          },
          rpc: {
            total: 1,
            errors: 0,
            totalMs: 0,
            methods: [],
            duplicates: [],
            duplicateCalls: 0,
            failures: [],
            calls: [],
          },
        },
        { gasPerTransaction: 1, rpcCallsPerMethod: { eth_call: 0 } },
      ).map((w) => w.message),
    ).toEqual(["t: transaction used gas 5 > gasPerTransaction 1"]);
  });
});
