/**
 * The README is an index, not a second copy of the docs: the code samples
 * live on the documentation site, which shows every `#region` of these tests
 * (checked by the docs project, `pnpm docs:unit`). The README links every
 * workflow to the files and docs pages that exist.
 */
import * as fs from "node:fs";
import * as path from "node:path";

const EXAMPLES = path.resolve(__dirname, "../..");
const README = fs.readFileSync(path.join(EXAMPLES, "README.md"), "utf8");
const DOCS = path.resolve(EXAMPLES, "..", "docs", "content");
const SITE = "https://hellalabs.dev/foundryanvil-testcontainers-nodejs";

function files(directory: string): string[] {
  return fs
    .readdirSync(path.join(EXAMPLES, directory))
    .filter((file) => file.endsWith(".test.ts"))
    .map((file) => `${directory}/${file}`);
}

describe("README", () => {
  it("shows no code samples: they are on the docs site", () => {
    const fences = [...README.matchAll(/^```(\w*)[^\n]*\n[\s\S]*?^```$/gm)]
      .map((match) => match[1])
      .filter((lang) => !["shell", "text"].includes(lang));
    expect(fences).toEqual([]);
  });

  it("links every workflow and every unit test with samples", () => {
    const indexed = [
      ...files("test/e2e"),
      "test/unit/configuration.test.ts",
      "test/unit/options.test.ts",
      "test/unit/diagnostics.test.ts",
    ].filter((file) => !README.includes(`](${file})`));
    expect(indexed).toEqual([]);
  });

  it("links only files that exist", () => {
    const missing = [
      ...README.matchAll(/\]\(((?:test|src|artifacts|scripts)[^)#]*)\)/g),
    ]
      .map((match) => match[1])
      .filter((link) => !fs.existsSync(path.join(EXAMPLES, link)));
    expect(missing).toEqual([]);
  });

  it("links only docs pages that exist", () => {
    const links = [
      ...README.matchAll(new RegExp(`\\]\\(${SITE}/docs/([\\w/-]+)`, "g")),
    ].map((match) => match[1]);
    expect(links.length).toBeGreaterThanOrEqual(20);
    expect(
      links.filter((link) => !fs.existsSync(path.join(DOCS, `${link}.md`))),
    ).toEqual([]);
  });
});
