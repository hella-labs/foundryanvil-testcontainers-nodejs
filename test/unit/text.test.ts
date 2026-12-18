import { byCodePoint, trimChars } from "../../src/text";

describe("byCodePoint", () => {
  it("orders like the default Array#sort (code points, not locale)", () => {
    const words = ["--b", "--a-b", "--a", "B", "a", "--a"];
    // eslint-disable-next-line sonarjs/no-alphabetical-sort -- the reference order
    expect([...words].sort(byCodePoint)).toEqual([...words].sort());
    expect(byCodePoint("x", "x")).toBe(0);
  });
});

describe("trimChars", () => {
  it("trims the given characters from both ends by default", () => {
    expect(trimChars("-.a-b.-", "-.")).toBe("a-b");
  });

  it("trims one side only", () => {
    expect(trimChars("00100", "0", "start")).toBe("100");
    expect(trimChars("00100", "0", "end")).toBe("001");
  });

  it("returns an empty string when every character is trimmed", () => {
    expect(trimChars("----", "-")).toBe("");
    expect(trimChars("", "-")).toBe("");
  });

  it("stays linear on long inputs", () => {
    const text = `${"0".repeat(100_000)}1`;
    expect(trimChars(text, "0", "end")).toBe(text);
  });
});
