/** @internal String helpers shared by the library (not exported). */

/** @internal Code-point order: the default order of `Array#sort`, made explicit. */
export function byCodePoint(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * @internal `text` without the leading and/or trailing characters found in
 * `chars`. Linear time, unlike an anchored `/[…]+$/` regex.
 */
export function trimChars(
  text: string,
  chars: string,
  sides: "both" | "start" | "end" = "both",
): string {
  let from = 0;
  let to = text.length;
  if (sides !== "end") {
    while (from < to && chars.includes(text[from])) from++;
  }
  if (sides !== "start") {
    while (to > from && chars.includes(text[to - 1])) to--;
  }
  return text.slice(from, to);
}
