/**
 * Captures what the code under test writes to stderr — for examples that fail
 * on purpose, so the diagnostics' console report of that failure is asserted
 * instead of printed into a passing run's output. Restore with
 * `jest.restoreAllMocks()` (or the returned `restore()`).
 */
export function captureStderr(): { text(): string; restore(): void } {
  const chunks: string[] = [];
  const spy = jest
    .spyOn(process.stderr, "write")
    .mockImplementation((chunk: string | Uint8Array) => {
      chunks.push(String(chunk));
      return true;
    });
  return { text: () => chunks.join(""), restore: () => spy.mockRestore() };
}
