/**
 * Plain-text rendering of profiles, test reports and suite reports: the
 * `summary.txt` of failure artifacts, `suite-report.txt` and the console.
 */
import type {
  AnvilProfile,
  AnvilSuiteReport,
  AnvilTestReport,
  GasProfile,
  OpcodeGas,
  RpcMethodStats,
  RpcProfile,
  TransactionGas,
} from "./types";
import { trimChars } from "../text";

const n = (value: number) => value.toLocaleString("en-US");

const STATUS_MARKS = { failed: "✖", passed: "✔", unknown: "?" } as const;
const STATUS_LABELS = {
  failed: "✖ FAILED",
  passed: "✔ passed",
  unknown: "? unknown",
} as const;

function pad(cells: readonly string[][]): string[] {
  const widths = cells[0].map((_, column) =>
    Math.max(...cells.map((row) => row[column].length)),
  );
  return cells.map((row) =>
    row
      .map((cell, column) => cell.padEnd(widths[column]))
      .join("  ")
      .trimEnd(),
  );
}

function indent(lines: readonly string[], by = "  "): string[] {
  return lines.map((line) => `${by}${line}`);
}

function shortHex(value: string | undefined | null): string {
  if (!value) return "–";
  return value.length > 14 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value;
}

/** Wei as ETH with up to 9 decimals. */
function ether(wei: string): string {
  const value = BigInt(wei);
  const whole = value / 10n ** 18n;
  const fraction = (value % 10n ** 18n)
    .toString()
    .padStart(18, "0")
    .slice(0, 9);
  return `${whole}.${trimChars(fraction, "0", "end") || "0"} ETH`;
}

function opcodeLine(opcodes: readonly OpcodeGas[], limit = 8): string {
  return opcodes
    .slice(0, limit)
    .map(
      (op) =>
        `${op.op} ${n(op.gas)} (${Math.round(op.share * 100)}%, ×${n(op.count)})`,
    )
    .join(" · ");
}

function revertCell(tx: TransactionGas): string {
  if (tx.revert) return `→ ${tx.revert.reason}`;
  return tx.error ? `→ ${tx.error}` : "";
}

function transactionRows(transactions: readonly TransactionGas[]): string[] {
  const rows = transactions.map((tx, index) => [
    String(index + 1),
    tx.status,
    n(tx.gasUsed),
    tx.function ?? "–",
    shortHex(tx.contractAddress ?? tx.to),
    shortHex(tx.hash),
    revertCell(tx),
  ]);
  return pad([["#", "status", "gas", "function", "to", "hash", ""], ...rows]);
}

/** @internal Gas section. */
export function formatGas(gas: GasProfile): string[] {
  const lines = [
    `Gas: ${n(gas.total)} in ${gas.transactions.length} transaction(s) ` +
      `(${gas.succeeded} ok, ${gas.reverted} reverted, ${gas.pending} pending, ${gas.rejected} rejected)` +
      (gas.totalFee !== "0" ? ` · fees ${ether(gas.totalFee)}` : ""),
  ];
  if (gas.transactions.length > 0) {
    lines.push(...indent(transactionRows(gas.transactions)));
  }
  for (const tx of gas.transactions) {
    if (tx.opcodes && tx.opcodes.opcodes.length > 0) {
      lines.push(
        `  #${gas.transactions.indexOf(tx) + 1} opcodes: ${opcodeLine(tx.opcodes.opcodes, 5)}; ` +
          `execution ${n(tx.opcodes.executionGas)}, intrinsic ${n(tx.opcodes.intrinsicGas)}`,
      );
    }
  }
  if (gas.opcodeProfiling === "collected" && gas.opcodes.length > 0) {
    lines.push(`  Expensive opcodes: ${opcodeLine(gas.opcodes)}`);
  } else if (gas.opcodeProfiling === "unavailable") {
    lines.push(
      "  Opcode breakdown unavailable: start anvil with evm.withStepsTracing().",
    );
  }
  return lines;
}

function methodRows(
  methods: readonly RpcMethodStats[],
  limit: number,
): string[] {
  const rows = methods
    .slice(0, limit)
    .map((m) => [
      m.method,
      `×${n(m.count)}`,
      m.errors > 0 ? `${m.errors} failed` : "",
      `${m.totalMs} ms`,
      `max ${m.maxMs} ms`,
    ]);
  return rows.length > 0 ? pad(rows) : [];
}

/** @internal JSON-RPC section. */
export function formatRpc(rpc: RpcProfile, methodLimit = 12): string[] {
  const lines = [
    `JSON-RPC: ${n(rpc.total)} call(s)` +
      (rpc.errors > 0 ? ` (${rpc.errors} failed)` : "") +
      ` in ${rpc.totalMs} ms · ${rpc.duplicateCalls} duplicate(s)`,
    ...indent(methodRows(rpc.methods, methodLimit)),
  ];
  if (rpc.methods.length > methodLimit) {
    lines.push(`  … ${rpc.methods.length - methodLimit} more method(s)`);
  }
  for (const duplicate of rpc.duplicates.slice(0, 5)) {
    lines.push(
      `  repeated ×${duplicate.count}: ${duplicate.method} ${duplicate.params}`,
    );
  }
  for (const failure of rpc.failures.slice(0, 5)) {
    const detail = failure.revert
      ? `reverted with ${failure.revert.reason}`
      : failure.message;
    lines.push(`  failed: ${failure.method}: ${detail}`);
  }
  return lines;
}

function formatProfile(profile: AnvilProfile): string {
  return [
    `Profile of ${profile.name} (${n(profile.durationMs)} ms)`,
    ...formatGas(profile.gas),
    ...formatRpc(profile.rpc),
  ].join("\n");
}

function formatTest(report: AnvilTestReport): string {
  const { test, node, run } = report;
  const status = STATUS_LABELS[test.status];
  const runParts = [
    run.id,
    ...(run.worker ? [`worker ${run.worker}`] : []),
    `pid ${run.pid}`,
    ...(run.url ? [run.url] : []),
  ];
  const lines = [
    `Anvil diagnostics · ${status} · ${test.name}`,
    ...indent(
      pad([
        ["id", test.id],
        ["file", test.file ?? "–"],
        [
          "duration",
          `${n(test.durationMs)} ms · attempt ${test.attempt} · ${test.startedAt}`,
        ],
        ["run", runParts.join(" · ")],
        [
          "node",
          `${node.rpcUrl} · chain ${node.chainId}` +
            (node.clientVersion ? ` · ${node.clientVersion}` : "") +
            (node.blockNumber !== undefined
              ? ` · block ${node.blockNumber}`
              : ""),
        ],
        ...(report.artifactsDir ? [["artifacts", report.artifactsDir]] : []),
        ...(test.error
          ? [
              [
                "error",
                `${test.error.name}: ${test.error.message.split("\n")[0]}`,
              ],
            ]
          : []),
      ]),
    ),
  ];
  if (report.hints.length > 0) {
    lines.push("", "What to check:");
    report.hints.forEach((hint, index) =>
      lines.push(`  ${index + 1}. ${hint}`),
    );
  }
  lines.push("", ...formatGas(report.gas), "", ...formatRpc(report.rpc));
  if (report.warnings.length > 0) {
    lines.push(
      "",
      "Warnings:",
      ...report.warnings.map((w) => `  ⚠ ${w.message}`),
    );
  }
  return lines.join("\n");
}

function formatSuite(report: AnvilSuiteReport): string {
  const { tests, gas, rpc } = report;
  const rows = report.testReports.map((t) => [
    STATUS_MARKS[t.status],
    t.name,
    n(t.gas),
    t.revertedTransactions > 0
      ? `${t.transactions} (${t.revertedTransactions} reverted)`
      : String(t.transactions),
    n(t.rpcCalls),
    n(t.duplicateRpcCalls),
    `${n(t.durationMs)} ms`,
    t.warnings > 0 ? `⚠ ${t.warnings}` : "",
  ]);
  const lines = [
    `Anvil diagnostics · suite ${report.suite}`,
    `  ${tests.total} test(s): ${tests.passed} passed, ${tests.failed} failed, ${tests.unknown} unknown · run ${report.run.id}`,
    `  gas: ${n(gas.total)} total · ${n(gas.averagePerTest)} avg/test · ${n(gas.maxPerTest)} max · ${gas.transactions} tx (${gas.reverted} reverted)`,
    `  JSON-RPC: ${n(rpc.total)} calls · ${n(rpc.averagePerTest)} avg/test · ${n(rpc.maxPerTest)} max · ${rpc.errors} failed · ${rpc.duplicateCalls} duplicate(s)`,
  ];
  if (gas.opcodes.length > 0)
    lines.push(`  opcodes: ${opcodeLine(gas.opcodes)}`);
  if (rows.length > 0) {
    lines.push(
      "",
      ...indent(
        pad([["", "test", "gas", "tx", "rpc", "dup", "time", ""], ...rows]),
      ),
    );
  }
  lines.push(
    "",
    "JSON-RPC by method (tests):",
    ...indent(methodRows(rpc.methods, 20)),
  );
  const outside = report.outsideTests;
  lines.push(
    "",
    `Outside tests (setup, hooks): ${n(outside.gas.total)} gas in ${outside.gas.transactions.length} tx · ${n(outside.rpc.total)} JSON-RPC calls`,
  );
  const failed = report.testReports.filter((t) => t.artifactsDir);
  if (failed.length > 0) {
    lines.push(
      "",
      "Artifacts:",
      ...failed.map((t) => `  ${t.name}: ${t.artifactsDir}`),
    );
  }
  if (report.warnings.length > 0) {
    lines.push(
      "",
      "Warnings:",
      ...report.warnings.map((w) => `  ⚠ ${w.message}`),
    );
  }
  return lines.join("\n");
}

/**
 * Plain-text rendering of a profile (`measure()`), a test report or a suite
 * report, as written to `summary.txt` / `suite-report.txt`.
 */
export function formatReport(
  report: AnvilProfile | AnvilTestReport | AnvilSuiteReport,
): string {
  if ("testReports" in report) return formatSuite(report);
  if ("test" in report) return formatTest(report);
  return formatProfile(report);
}
