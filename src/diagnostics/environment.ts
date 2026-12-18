/**
 * Where the tests run (CI run, worker, process) for correlating artifacts,
 * and the GitHub Actions outputs: annotations and the job summary.
 */
import * as fs from "node:fs";
import { DIAGNOSTICS_ENV } from "./diagnostics-options";
import type { AnvilSuiteReport, RunMetadata } from "./types";

const PROCESS_STARTED = new Date(Date.now() - process.uptime() * 1000);

const STATUS_ICONS = { failed: "❌", passed: "✅", unknown: "❔" } as const;

function runEnvironment(
  github: boolean,
  env: NodeJS.ProcessEnv,
): RunMetadata["environment"] {
  if (github) return "github-actions";
  return env.CI ? "ci" : "local";
}

/** @internal Run metadata from the environment. */
export function runMetadata(env: NodeJS.ProcessEnv = process.env): RunMetadata {
  const github = env.GITHUB_ACTIONS === "true";
  const attempt = env.GITHUB_RUN_ATTEMPT ?? "1";
  const id =
    env[DIAGNOSTICS_ENV.runId]?.trim() ||
    (github && env.GITHUB_RUN_ID
      ? `${env.GITHUB_RUN_ID}-${attempt}`
      : `local-${PROCESS_STARTED.toISOString().replace(/[:.]/g, "-")}`);
  const url =
    github &&
    env.GITHUB_SERVER_URL &&
    env.GITHUB_REPOSITORY &&
    env.GITHUB_RUN_ID
      ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}/attempts/${attempt}`
      : undefined;
  const worker = env.JEST_WORKER_ID ?? env.VITEST_POOL_ID;
  return {
    id,
    environment: runEnvironment(github, env),
    ...(url ? { url } : {}),
    ...(env.GITHUB_SHA ? { commit: env.GITHUB_SHA } : {}),
    ...(env.GITHUB_HEAD_REF || env.GITHUB_REF_NAME
      ? { ref: env.GITHUB_HEAD_REF || env.GITHUB_REF_NAME }
      : {}),
    ...(worker ? { worker } : {}),
    pid: process.pid,
    node: process.version,
  };
}

/** Workflow command data: `%`, CR and LF are escaped. */
function escapeData(value: string): string {
  return value.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}

/** Workflow command properties: also `:` and `,`. */
function escapeProperty(value: string): string {
  return escapeData(value).replace(/:/g, "%3A").replace(/,/g, "%2C");
}

/** @internal A GitHub Actions annotation (workflow command on stdout). */
export function annotation(
  level: "error" | "warning" | "notice",
  message: string,
  properties: { title?: string; file?: string } = {},
): string {
  // GitHub's order: file, then title.
  const props = (["file", "title"] as const)
    .filter((key) => properties[key])
    .map((key) => `${key}=${escapeProperty(properties[key]!)}`)
    .join(",");
  const head = props ? `${level} ${props}` : level;
  return `::${head}::${escapeData(message)}\n`;
}

/** @internal Markdown job summary of a suite. */
export function stepSummary(report: AnvilSuiteReport): string {
  const { tests, gas, rpc } = report;
  const icon = tests.failed > 0 ? "❌" : "✅";
  const cell = (value: string) =>
    value.replace(/\|/g, "\\|").replace(/\n/g, " ");
  const lines = [
    `### ${icon} Anvil diagnostics · \`${cell(report.suite)}\``,
    "",
    `${tests.passed} passed · ${tests.failed} failed · ${tests.unknown} unknown — ` +
      `gas **${gas.total.toLocaleString("en-US")}** (${gas.transactions} tx, ${gas.reverted} reverted) — ` +
      `JSON-RPC **${rpc.total.toLocaleString("en-US")}** calls (${rpc.duplicateCalls} duplicate)`,
    "",
    "| | Test | Gas | Tx | JSON-RPC | Artifacts |",
    "|---|---|---:|---:|---:|---|",
    ...report.testReports.map((test) => {
      const artifacts = test.artifactsDir
        ? `\`${cell(test.artifactsDir)}\``
        : "";
      return (
        `| ${STATUS_ICONS[test.status]} | ${cell(test.name)} | ` +
        `${test.gas.toLocaleString("en-US")} | ${test.transactions} | ${test.rpcCalls} | ` +
        `${artifacts} |`
      );
    }),
  ];
  if (report.warnings.length > 0) {
    lines.push("", ...report.warnings.map((w) => `- ⚠️ ${cell(w.message)}`));
  }
  return `${lines.join("\n")}\n\n`;
}

/** @internal Appends to `GITHUB_STEP_SUMMARY` when set; best effort. */
export function appendStepSummary(
  markdown: string,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const file = env.GITHUB_STEP_SUMMARY;
  if (!file) return;
  try {
    fs.appendFileSync(file, markdown);
  } catch {
    // The summary is a convenience; never fail tests over it.
  }
}
