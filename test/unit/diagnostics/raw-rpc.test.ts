import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { createRawRpc } from "../../../src/diagnostics/raw-rpc";
import { MockRpcServer } from "../../helpers/mock-rpc-server";

describe("createRawRpc", () => {
  let rpc: MockRpcServer;
  beforeEach(async () => (rpc = await new MockRpcServer().start()));
  afterEach(() => rpc.stop());

  it("sends batches of up to 100 requests and keeps the order", async () => {
    const raw = createRawRpc(rpc.url);
    const requests = Array.from({ length: 150 }, (_, i) =>
      i % 2 === 0
        ? { method: "eth_blockNumber" }
        : { method: "eth_getBalance", params: [rpc.accounts[0]] },
    );
    const answers = await raw(requests);
    expect(answers).toHaveLength(150);
    expect(answers[0]).toEqual({ result: "0x0", error: undefined });
    expect(answers[1].result).toBe(`0x${(10n ** 22n).toString(16)}`);
    expect(rpc.calls).toHaveLength(150);
    expect(await raw([])).toEqual([]);
  });

  it("returns errors per request", async () => {
    const answers = await createRawRpc(rpc.url)([
      { method: "no_such" },
      { method: "eth_chainId" },
    ]);
    expect(answers[0].error).toEqual({
      code: -32601,
      message: "Method not found: no_such",
    });
    expect(answers[1].result).toBe("0x7a69");
  });

  it("never throws when the node is unreachable or answers oddly", async () => {
    const down = createRawRpc("http://127.0.0.1:1", 2_000);
    const [answer] = await down([{ method: "eth_chainId" }]);
    expect(answer.error?.message).toMatch(/^node unreachable: /);

    // A server answering a single object and no id for the second request.
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: 0, result: "0x1" }));
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const answers = await createRawRpc(url)([
        { method: "a" },
        { method: "b" },
      ]);
      expect(answers).toEqual([
        { result: "0x1", error: undefined },
        { error: { message: "no answer in the batch response" } },
      ]);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
    const [thrown] = await createRawRpc("not a url")([{ method: "a" }]);
    expect(thrown.error?.message).toMatch(/^node unreachable: /);
  });
});
