/**
 * The diagnostics' own JSON-RPC channel: plain batched HTTP requests that
 * bypass the test clients, so collecting receipts, traces and pool state
 * never shows up in a test's JSON-RPC profile.
 */

/** @internal A request of a batch. */
export interface RawRequest {
  readonly method: string;
  readonly params?: readonly unknown[];
}

/** @internal The answer to one request of a batch. */
export interface RawResponse<T = unknown> {
  readonly result?: T;
  readonly error?: {
    readonly code?: number;
    readonly message: string;
    readonly data?: unknown;
  };
}

/** @internal */
export type RawRpc = (
  requests: readonly RawRequest[],
) => Promise<RawResponse[]>;

const BATCH_SIZE = 100;

/** @internal Batched JSON-RPC over HTTP; never throws (errors are per request). */
export function createRawRpc(url: string, timeoutMs = 15_000): RawRpc {
  return async (requests) => {
    const responses: RawResponse[] = [];
    for (let start = 0; start < requests.length; start += BATCH_SIZE) {
      const chunk = requests.slice(start, start + BATCH_SIZE);
      responses.push(...(await send(url, chunk, timeoutMs)));
    }
    return responses;
  };
}

async function send(
  url: string,
  requests: readonly RawRequest[],
  timeoutMs: number,
): Promise<RawResponse[]> {
  const body = requests.map(({ method, params }, id) => ({
    jsonrpc: "2.0",
    id,
    method,
    params: params ?? [],
  }));
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const payload = await response.json();
    const answers = Array.isArray(payload) ? payload : [payload];
    const byId = new Map<unknown, RawResponse>(
      answers.map((answer: { id?: unknown } & RawResponse) => [
        answer.id,
        { result: answer.result, error: answer.error },
      ]),
    );
    return requests.map(
      (_request, id) =>
        byId.get(id) ?? {
          error: { message: "no answer in the batch response" },
        },
    );
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return requests.map(() => ({
      error: { message: `node unreachable: ${message}` },
    }));
  }
}
