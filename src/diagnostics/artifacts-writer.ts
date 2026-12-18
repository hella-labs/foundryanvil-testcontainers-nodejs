/**
 * Artifact folders and files: `<outputDir>/<suite>/<test>/…`, with names that
 * are unique, stable across runs and safe on every filesystem.
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { trimChars } from "../text";

/** @internal Filesystem-safe slug. */
export function slug(text: string, max = 80): string {
  const dashed = text
    .normalize("NFKD")
    .replace(/[^\w.-]+/g, "-")
    .replace(/-{2,}/g, "-");
  const cleaned = trimChars(trimChars(dashed, "-.").slice(0, max), "-.", "end");
  return cleaned || "unnamed";
}

function shortHash(text: string): string {
  return createHash("sha1").update(text).digest("hex").slice(0, 6);
}

/** @internal Suite name: the test file relative to `cwd`, with `/` separators. */
export function suiteName(
  file: string | undefined,
  cwd = process.cwd(),
): string {
  if (!file) return `suite-${process.pid}`;
  const relative = path.relative(cwd, file);
  const shown =
    relative.startsWith("..") || path.isAbsolute(relative)
      ? path.basename(file)
      : relative;
  return shown.split(path.sep).join("/");
}

/** @internal Folder name of a suite. */
export function suiteSlug(suite: string): string {
  return slug(suite.replace(/\//g, "__"), 120);
}

/** @internal Folder name of a test: readable, unique (hash of the full name), per attempt. */
export function testSlug(name: string, attempt = 1): string {
  const suffix = attempt > 1 ? `-attempt-${attempt}` : "";
  return `${slug(name, 60)}-${shortHash(name)}${suffix}`;
}

/**
 * @internal Node log lines about `hashes` (each with the lines anvil prints
 * after it: gas used, error, block) plus error and warning lines.
 */
export function relevantLogLines(
  log: string,
  hashes: readonly string[],
  max = 80,
): string[] {
  const wanted = hashes.map((hash) => hash.toLowerCase());
  const lines = log.split("\n");
  const picked = new Set<number>();
  lines.forEach((line, index) => {
    const lower = line.toLowerCase();
    if (wanted.some((hash) => lower.includes(hash))) {
      for (let next = index; next < Math.min(lines.length, index + 6); next++) {
        if (next > index && lines[next].trim() === "") break;
        picked.add(next);
      }
    } else if (/\b(error|warn(ing)?|panic(ked)?|revert(ed)?)\b/i.test(line)) {
      picked.add(index);
    }
  });
  return [...picked]
    .sort((a, b) => a - b)
    .slice(-max)
    .map((index) => lines[index]);
}

/** @internal Replaces `directory` with `files` (paths relative to it). */
export function writeFiles(
  directory: string,
  files: Readonly<Record<string, string | Buffer>>,
): void {
  fs.rmSync(directory, { recursive: true, force: true });
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(directory, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
}

const cleaned = new Set<string>();

/** @internal Removes a suite's artifacts of earlier runs, once per process. */
export function cleanOnce(directory: string): void {
  if (cleaned.has(directory)) return;
  cleaned.add(directory);
  fs.rmSync(directory, { recursive: true, force: true });
}

const suiteInstances = new Map<string, number>();

/** @internal 1 for the first diagnostics of a suite folder in this process, then 2, 3… */
export function suiteInstance(directory: string): number {
  const next = (suiteInstances.get(directory) ?? 0) + 1;
  suiteInstances.set(directory, next);
  return next;
}
