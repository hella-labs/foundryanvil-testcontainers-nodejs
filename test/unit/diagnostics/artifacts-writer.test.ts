import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  cleanOnce,
  relevantLogLines,
  slug,
  suiteInstance,
  suiteName,
  suiteSlug,
  testSlug,
  writeFiles,
} from "../../../src/diagnostics/artifacts-writer";
import { byCodePoint } from "../../../src/text";

describe("artifact names", () => {
  it("makes filesystem-safe, readable slugs", () => {
    expect(slug("vault > rejects: early/withdrawals (2)")).toBe(
      "vault-rejects-early-withdrawals-2",
    );
    expect(slug("..hidden..")).toBe("hidden");
    expect(slug("///")).toBe("unnamed");
    expect(slug("a".repeat(100), 10)).toBe("aaaaaaaaaa");
    expect(slug("abc-def", 4)).toBe("abc"); // no trailing separator after truncation
    expect(slug("Déjà vu")).toBe("De-ja-vu");
  });

  it("names suites after their file and tests uniquely per attempt", () => {
    const cwd = path.resolve("/project");
    expect(suiteName(path.join(cwd, "test", "a.test.ts"), cwd)).toBe(
      "test/a.test.ts",
    );
    expect(suiteName("/elsewhere/b.test.ts", cwd)).toBe("b.test.ts");
    expect(suiteName(undefined)).toBe(`suite-${process.pid}`);
    expect(suiteSlug("test/e2e/a.test.ts")).toBe("test__e2e__a.test.ts");
    const name = "vault ".repeat(20);
    expect(testSlug(name)).toMatch(/^(vault-){10}[0-9a-f]{6}$/); // 60 chars, no trailing "-"
    expect(testSlug(name)).toBe(testSlug(name)); // stable
    expect(testSlug(`${name}x`)).not.toBe(testSlug(name)); // unique despite truncation
    expect(testSlug("t", 2)).toMatch(/^t-[0-9a-f]{6}-attempt-2$/);
  });
});

describe("relevantLogLines", () => {
  const HASH = `0x${"ab".repeat(32)}`;
  const log = [
    "eth_sendTransaction",
    "",
    `    Transaction: ${HASH.toUpperCase().replace("0X", "0x")}`,
    "    Gas used: 21000",
    "    Error: reverted with: custom error",
    "",
    "    Block Number: 2",
    "eth_getTransactionReceipt",
    "WARN something odd",
    "    Transaction: 0xother",
    "    Gas used: 1",
  ].join("\n");

  it("keeps the blocks about the hashes plus error and warning lines", () => {
    expect(relevantLogLines(log, [HASH])).toEqual([
      `    Transaction: 0x${"AB".repeat(32)}`,
      "    Gas used: 21000",
      "    Error: reverted with: custom error",
      "WARN something odd",
    ]);
    expect(relevantLogLines(log, [HASH], 2)).toEqual([
      "    Error: reverted with: custom error",
      "WARN something odd",
    ]);
    expect(relevantLogLines("", [])).toEqual([]);
  });
});

describe("artifact files", () => {
  let dir: string;
  beforeEach(
    () => (dir = fs.mkdtempSync(path.join(os.tmpdir(), "anvil-writer-"))),
  );
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("replaces a folder with the given files", () => {
    const target = path.join(dir, "test");
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, "stale.txt"), "old");
    writeFiles(target, { "a.txt": "a", "traces/b.json": Buffer.from("{}") });
    expect(
      fs.readdirSync(target, { recursive: true }).map(String).sort(byCodePoint),
    ).toEqual(["a.txt", "traces", path.join("traces", "b.json")]);
  });

  it("cleans a suite folder once per process and numbers instances", () => {
    const suite = path.join(dir, "suite");
    fs.mkdirSync(suite);
    cleanOnce(suite);
    expect(fs.existsSync(suite)).toBe(false);
    fs.mkdirSync(suite);
    cleanOnce(suite); // already cleaned by this process: kept
    expect(fs.existsSync(suite)).toBe(true);
    expect([
      suiteInstance(suite),
      suiteInstance(suite),
      suiteInstance(dir),
    ]).toEqual([1, 2, 1]);
  });
});
