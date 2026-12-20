<div align="center">

<h1>Foundry Anvil Testcontainers NodeJS Module</h1>

<a href="https://github.com/hella-labs/foundryanvil-testcontainers-nodejs/actions/workflows/main.yml"><img alt="Build+Test Status" src="https://github.com/hella-labs/foundryanvil-testcontainers-nodejs/actions/workflows/main.yml/badge.svg" /></a>
<a href="https://codecov.io/gh/hella-labs/foundryanvil-testcontainers-nodejs"><img alt="codecov" src="https://codecov.io/gh/hella-labs/foundryanvil-testcontainers-nodejs/graph/badge.svg?token=WU523RPLO1" /></a>
<a href="https://www.npmjs.com/package/@hellaweb3/foundryanvil-testcontainers-nodejs"><img alt="npm version" src="https://img.shields.io/npm/v/%40hellaweb3%2Ffoundryanvil-testcontainers-nodejs" /></a>
<a href="https://www.npmjs.com/package/@hellaweb3/foundryanvil-testcontainers-nodejs"><img alt="npm downloads" src="https://img.shields.io/npm/dy/%40hellaweb3%2Ffoundryanvil-testcontainers-nodejs" /></a>
<a href="https://ethereum.org/developers/tools/foundry-anvil-testcontainers/"><img alt="ethereum.org developer tool" src="https://img.shields.io/badge/ethereum.org-developer%20tool-3c3c3d?logo=ethereum&logoColor=white" /></a>
<a href="https://github.com/hella-labs/foundryanvil-testcontainers-nodejs/actions/workflows/main.yml"><img alt="Node.js 22 | 24 | 26" src="https://img.shields.io/badge/node-22%20%7C%2024%20%7C%2026-5fa04e?logo=nodedotjs&logoColor=white" /></a>
<a href="https://hellalabs.dev/foundryanvil-testcontainers-nodejs/"><img alt="Documentation" src="https://img.shields.io/badge/docs-task%20guides%20%26%20API-c2410c" /></a>

**[📖 Documentation](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/)** ·
[Quick start](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/get-started/quick-start) ·
[Tasks](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs) ·
[API reference](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/reference) ·
[Examples](examples/README.md)

</div>

A [Testcontainers](https://testcontainers.com/) module that runs a
[Foundry Anvil](https://getfoundry.sh/anvil/overview) node in Docker for tests.

> **An official [ethereum.org developer tool](https://ethereum.org/developers/tools/foundry-anvil-testcontainers/).** Listed in the
> ethereum.org developer tools directory for testing Ethereum applications.

- **Every anvil flag** through a fluent, type-safe API, validated as you set it.
- **Reliable startup** that reports anvil's own errors, and host files copied in and out.
- **A pre-configured [viem](https://viem.sh) test client** bound to the node, with anvil extras and fluent `cheats`.
- **Per-test isolation** with `useAnvil()`: one node per file, restored after every test.
- **Failure diagnostics**: every failing test leaves decoded reverts, traces, the pool and the node's log.
- **Gas and JSON-RPC profiling** of every test, with budgets and reports.

Default image: `ghcr.io/foundry-rs/foundry:v1.6.0-rc1` ·
[Anvil reference](https://getfoundry.sh/anvil/reference/anvil)

## Installation

```shell
pnpm add -D @hellaweb3/foundryanvil-testcontainers-nodejs
```

Requires Node.js ≥ 22 (tested on 22, 24 and 26) and a Docker-compatible runtime
([or none](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/get-started/run-without-docker)).

## Quick start

A complete test file:

```ts snippet="examples/test/e2e/quick-start.e2e.test.ts#quick-start"
import {
  AnvilContainer,
  AnvilOptions,
  Hardfork,
  useAnvil,
} from "@hellaweb3/foundryanvil-testcontainers-nodejs";
import { parseEther } from "viem";

const options = new AnvilOptions().account
  .withAccounts(5)
  .withBalance(1_000) // ETH per dev account
  .evm.withChainId(1337)
  .withHardfork(Hardfork.Cancun)
  .logs.quiet();

// Starts in beforeAll, stops in afterAll, restores the state after every test.
const anvil = useAnvil(
  new AnvilContainer(options).withTestClient((client) => client.withAccount(0)),
);

it("sends Ether", async () => {
  const [, bob] = await anvil.addresses();
  // No `account` needed: dev account 0 is the typed default signer.
  const receipt = await anvil.confirm(
    anvil.testClient.sendTransaction({ to: bob, value: parseEther("1") }),
  );
  expect(receipt.status).toBe("success");
  expect(await anvil.testClient.getChainId()).toBe(1337);
});

it("manipulates the chain fluently", async () => {
  const whale = "0x1111111111111111111111111111111111111111";
  await anvil.cheats
    .setBalanceEther(whale, 1_000)
    .impersonate(whale)
    .increaseTime({ days: 7 })
    .mine();
  expect(await anvil.getBalance(whale)).toBe(parseEther("1000"));
});
```

Without `useAnvil`: `const anvil = await new AnvilContainer(options).start()`
in `beforeAll` and `await anvil.stop()` in `afterAll`
([lifecycle](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/test-suites/manage-the-lifecycle)).

## Documentation

The **[documentation site](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/)**
is organised by task, with a complete API reference; every code sample on it
(and in this README) is a tested example.

| I want to… | Guide |
|---|---|
| Share a node per test file, isolate tests | [Share a node](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/test-suites/share-a-node) · [Isolate tests](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/test-suites/isolate-tests) |
| Use, fund or impersonate accounts | [Accounts](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/accounts/use-dev-accounts) · [Impersonate](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/accounts/impersonate-accounts) |
| Send transactions, assert reverts, simulate | [Send](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/transactions/send-transactions) · [Reverts](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/transactions/assert-reverts) · [Simulate](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/transactions/simulate-calls) |
| Move time, control mining | [Time](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/time-and-blocks/travel-in-time) · [Mining](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/time-and-blocks/control-mining) |
| Mock contracts, save and load state | [Mocks](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/state/mock-contracts) · [State files](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/state/save-and-load-state) |
| Fork mainnet, watch events | [Fork a chain](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/forking/fork-a-chain) · [Events](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/events/watch-events) |
| Configure the node and the client | [Configure](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/configure/chain) |
| Find out why a test failed | [Diagnose failing tests](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/debugging/diagnose-failures) · [Trace](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/debugging/trace-transactions) |
| Profile gas and JSON-RPC calls | [Gas](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/debugging/profile-gas) · [JSON-RPC](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/debugging/profile-rpc-calls) · [Budgets](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/debugging/set-budgets) |

API reference: [AnvilOptions](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/reference/anvil-options) ·
[AnvilContainer](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/reference/anvil-container) ·
[StartedAnvilContainer](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/reference/started-anvil-container) ·
[test client](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/reference/test-client) ·
[useAnvil](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/reference/use-anvil) ·
[diagnostics](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/reference/diagnostics) ·
[errors](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/reference/errors) · [everything](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/reference).

## Examples

[examples/](examples/README.md) is a separate npm project that uses this
library the way your project would, with a tested workflow per topic; its
workflows are the source of every code sample in the documentation.

## Contributing

Scripts, the e2e suite (`pnpm test:e2e`, or `--no-docker` for local testing),
the docs site (`pnpm docs:start`) and release steps: see
[CONTRIBUTING.md](./.github/CONTRIBUTING.md).

For support options, see [SUPPORT.md](./SUPPORT.md). To report a security
vulnerability privately, follow [SECURITY.md](./SECURITY.md). Community
behavior is governed by [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md).

----

Maintained by [Hella Labs](https://hellalabs.dev/) · MIT
