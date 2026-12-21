/**
 * Keeps the lockfiles installable on every platform the gate runs on.
 *
 *   pnpm lockfiles:check                      fail when a native package (anvil, swc,
 *                                             rollup, …) lacks a macOS or Linux build
 *   pnpm lockfiles:restore [--from <ref>]     put platform builds that pnpm/npm pruned
 *                                             back from a git ref (default: HEAD)
 *   pnpm lockfiles:sync [--staged]            fail when a lockfile no longer matches its
 *                                             package.json (forgot `pnpm install` /
 *                                             `npm install`, or to stage the lockfile);
 *                                             --staged checks the git index and only
 *                                             when a manifest or lockfile is staged
 *                                             (the husky pre-commit hook)
 *
 * Why: pnpm and npm drop optional platform packages they cannot resolve. A
 * registry mirror that only carries Linux x64 builds therefore produces
 * lockfiles that install nothing native on macOS. After re-resolving a
 * lockfile on such a mirror, run `restore` (versions that did not change
 * get their original entries and integrity back), then `check`.
 *
 * Lockfiles: pnpm-lock.yaml, examples/package-lock.json, docs/package-lock.json.
 * `--root <dir>` points at another checkout (used by the tests).
 */
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  checkLockfile,
  npmSyncProblems,
  REQUIRED_PLATFORMS,
  restoreNpmLock,
  restorePnpmLock,
} from "./lib/lockfiles.mjs";
import { root as repositoryRoot } from "./lib/projects.mjs";

export const LOCKFILES = Object.freeze([
  { file: "pnpm-lock.yaml", kind: "pnpm" },
  { file: "examples/package-lock.json", kind: "npm" },
  { file: "docs/package-lock.json", kind: "npm" },
]);

// Files pnpm reads to decide whether pnpm-lock.yaml is up to date
// (specifiers, overrides, patches, settings).
const PNPM_INPUTS = Object.freeze([
  "package.json",
  "pnpm-workspace.yaml",
  ".npmrc",
]);

function option(argv, name) {
  const index = argv.indexOf(name);
  return index === -1 ? undefined : argv[index + 1];
}

function check(root) {
  const problems = LOCKFILES.flatMap(({ file, kind }) =>
    checkLockfile(kind, fs.readFileSync(path.join(root, file), "utf8")).map(
      (problem) => `${file}: ${problem}`,
    ),
  );
  if (problems.length > 0) {
    problems.forEach((problem) => console.error(`✖ ${problem}`));
    console.error(
      "✖ lockfiles must install native tools on macOS and Linux: " +
        "run `pnpm lockfiles:restore` (see scripts/lockfiles.mjs)",
    );
    return 1;
  }
  console.log(
    `✔ lockfiles cover ${REQUIRED_PLATFORMS.join(", ")} for every native package`,
  );
  return 0;
}

function restore(root, ref) {
  for (const { file, kind } of LOCKFILES) {
    const target = path.join(root, file);
    let reference;
    try {
      reference = execFileSync("git", ["show", `${ref}:./${file}`], {
        cwd: root,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {
      console.log(`– ${file}: not in ${ref}, skipped`);
      continue;
    }
    const current = fs.readFileSync(target, "utf8");
    const { lock, restored } =
      kind === "pnpm"
        ? restorePnpmLock(current, reference)
        : restoreNpmLock(current, reference);
    if (lock !== current) fs.writeFileSync(target, lock);
    console.log(
      restored.length > 0
        ? `✎ ${file}: restored ${restored.length} platform packages from ${ref}`
        : `✔ ${file}: nothing to restore`,
    );
  }
  return check(root);
}

function git(root, args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
  });
}

/** Reads a file from the git index (staged) or the working tree. */
function reader(root, staged) {
  return (file) => {
    try {
      return staged
        ? git(root, ["show", `:./${file}`])
        : fs.readFileSync(path.join(root, file), "utf8");
    } catch {
      return undefined;
    }
  };
}

/**
 * Asks pnpm itself (offline, lockfile only, nothing installed) whether
 * pnpm-lock.yaml satisfies package.json — the check `--frozen-lockfile`
 * runs in CI. The inputs are copied to a scratch directory so the staged
 * versions can be checked without touching the working tree.
 */
function pnpmSyncProblems(read) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lockfiles-sync-"));
  try {
    for (const file of [...PNPM_INPUTS, "pnpm-lock.yaml"]) {
      const text = read(file);
      if (text !== undefined) fs.writeFileSync(path.join(dir, file), text);
    }
    const result = spawnSync(
      "pnpm",
      [
        "install",
        "--frozen-lockfile",
        "--lockfile-only",
        "--ignore-scripts",
        "--offline",
        "--reporter=append-only",
      ],
      { cwd: dir, encoding: "utf8", env: { ...process.env, CI: "true" } },
    );
    if (result.error) return [`could not run pnpm: ${result.error.message}`];
    if (result.status === 0) return [];
    const output = `${result.stdout}\n${result.stderr}`
      .replaceAll(dir, "<root>")
      .split("\n")
      .map((line) => line.trimEnd())
      .filter((line) => line.trim() !== "" && !/^Note that in CI/.test(line))
      .filter((line) => !/no-frozen-lockfile/.test(line));
    return [output.join("\n         ")];
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function sync(root, staged) {
  const relevant = new Set(
    LOCKFILES.flatMap(({ file, kind }) => {
      const dir = path.posix.dirname(file);
      const inputs = kind === "pnpm" ? PNPM_INPUTS : ["package.json"];
      return [file, ...inputs.map((input) => path.posix.join(dir, input))];
    }),
  );
  if (staged) {
    const changed = git(root, ["diff", "--cached", "--name-only", "-z"])
      .split("\0")
      .filter((file) => relevant.has(file));
    if (changed.length === 0) return 0;
  }
  const read = reader(root, staged);
  const problems = [];
  for (const { file, kind } of LOCKFILES) {
    const manifest = path.posix.join(path.posix.dirname(file), "package.json");
    const lock = read(file);
    if (lock === undefined) continue;
    const found =
      kind === "pnpm"
        ? pnpmSyncProblems(read)
        : npmSyncProblems(read(manifest) ?? "{}", lock);
    problems.push(...found.map((problem) => `${file}: ${problem}`));
    problems.push(
      ...checkLockfile(kind, lock).map((problem) => `${file}: ${problem}`),
    );
  }
  if (problems.length === 0) {
    console.log("✔ lockfiles match their package.json");
    return 0;
  }
  problems.forEach((problem) => console.error(`✖ ${problem}`));
  const unstaged = staged
    ? git(root, ["diff", "--name-only", "-z"])
        .split("\0")
        .filter((file) => relevant.has(file))
    : [];
  console.error(
    unstaged.length > 0
      ? `✖ unstaged changes in ${unstaged.join(", ")}: stage them ` +
          `(git add ${unstaged.join(" ")}) if they hold the fix`
      : "✖ run `pnpm install` (root) or `npm install` (examples/, docs/), " +
          "then `pnpm lockfiles:restore` and stage the lockfile",
  );
  return 1;
}

export function main(argv = process.argv.slice(2)) {
  const [task] = argv;
  const root = path.resolve(option(argv, "--root") ?? repositoryRoot);
  if (task === "check") return check(root);
  if (task === "sync") return sync(root, argv.includes("--staged"));
  if (task === "restore")
    return restore(root, option(argv, "--from") ?? "HEAD");
  console.error(
    "Usage: lockfiles.mjs check | restore [--from <git-ref>] | sync [--staged] [--root <dir>]",
  );
  return 1;
}

process.exitCode = main();
