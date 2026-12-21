/**
 * End-to-end tests of the docs site: builds it (`docusaurus build`), then
 * checks the built pages (test/e2e).
 *
 *   npm run test:e2e                 build + test
 *   npm run test:e2e -- --no-build   test an existing build
 *
 * The examples that back the samples run from the repository root:
 * `pnpm docs:e2e [--no-docker]` runs them first.
 */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { DOCS_ROOT } from "../plugins/snippets/project.mts";

const require = createRequire(import.meta.url);

/** Runs `node <args>` in the docs project with extra `env`; returns the exit code. */
export function node(
  args: readonly string[],
  env: Readonly<Record<string, string>> = {},
): number {
  const result = spawnSync(process.execPath, args, {
    cwd: DOCS_ROOT,
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
  return result.status ?? 1;
}

/**
 * The test build skips Docusaurus' persistent webpack cache: samples link to
 * their lines in examples/, files webpack doesn't track, so a cached page
 * keeps stale line numbers when only an example file changed. CI never has
 * the cache; this makes local runs check exactly what CI builds.
 */
export const BUILD_ENV: Readonly<Record<string, string>> = Object.freeze({
  DOCUSAURUS_NO_PERSISTENT_CACHE: "true",
});

/** Builds the site unless `--no-build`, then runs the e2e tests. */
export function main(
  argv: readonly string[] = process.argv.slice(2),
  run: (
    args: readonly string[],
    env?: Readonly<Record<string, string>>,
  ) => number = node,
): number {
  if (!argv.includes("--no-build")) {
    const docusaurus = require.resolve("@docusaurus/core/bin/docusaurus.mjs");
    const status = run([docusaurus, "build"], BUILD_ENV);
    if (status !== 0) return status;
  }
  // Node's test runner expands the glob itself (POSIX separators everywhere).
  return run(["--test", "--test-reporter=spec", "test/e2e/**/*.test.mts"]);
}

// Run only as the entry point, not when a test imports main() (import.meta.main
// is still experimental on Node 22).
if (
  process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
) {
  process.exitCode = main();
}
