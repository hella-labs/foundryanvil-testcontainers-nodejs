/**
 * Runs `fn` and returns what it threw, so a test can assert on the error's
 * properties without a conditional `expect` in a `catch` block. Fails when
 * `fn` does not throw.
 */
export function thrownBy(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error("expected the function to throw");
}
