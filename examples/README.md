# Examples: tested workflows

Real workflows for
[`@hellaweb3/foundryanvil-testcontainers-nodejs`](../README.md), run against
anvil in CI. They are the source of every code sample on the
**[documentation site](https://hellalabs.dev/foundryanvil-testcontainers-nodejs//)**, which organises them by task and links
each sample back to its lines here.

This folder is a separate npm project that uses the library the way your
project would — through `npm link` to this checkout — and is type-checked,
linted, unit-tested and end-to-end tested as part of the library's quality
gate. How it is wired (linking, runtimes, contract artifacts, helpers):
[How the docs are tested](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/concepts/tested-docs#the-examples-project).

## Running the examples

From the repository root (rebuilds the library when its sources changed,
installs this project, links the library, then runs):

```shell
pnpm examples:unit [--coverage]  # type-check + lint + unit tests
pnpm examples:e2e                # workflows against anvil in Docker (CI)
pnpm examples:e2e --no-docker    # workflows against a local anvil binary (local testing only)
```

Or inside `examples/`, like any npm project:

```shell
npm ci
npm run link:library             # after every npm install / npm ci
npm run typecheck && npm run lint && npm run test:unit
npm run test:e2e                 # Docker
npm run test:e2e -- --no-docker  # local anvil binary
```

`--no-docker` uses the anvil of the `@foundry-rs/anvil` devDependency (or
`ANVIL_BINARY`, `anvil` on the `PATH`, `~/.foundry/bin`); CI must use Docker.

## Workflows

| Workflow | What it shows | Read it on the docs site |
|---|---|---|
| [Quick start](test/e2e/quick-start.e2e.test.ts) | the README's complete test file | [Quick start](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/get-started/quick-start) |
| [Fixtures and isolation](test/e2e/fixtures-and-isolation.e2e.test.ts) | `useAnvil`, `setup`, snapshots, checkpoints, `reset()`, artifacts | [Share a node](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/test-suites/share-a-node) · [Isolate tests](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/test-suites/isolate-tests) |
| [Multiple actors](test/e2e/multi-actor-flows.e2e.test.ts) | a client per user, simulate-then-send, multicall, batching | [Act as multiple users](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/accounts/act-as-multiple-users) · [Send transactions](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/transactions/send-transactions) |
| [Time travel](test/e2e/time-travel.e2e.test.ts) | durations, exact timestamps, interval and mixed mining | [Travel in time](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/time-and-blocks/travel-in-time) · [Control mining](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/time-and-blocks/control-mining) |
| [Custom errors and reverts](test/e2e/custom-errors.e2e.test.ts) | decoded custom errors and panics, who signs decides | [Assert reverts](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/transactions/assert-reverts) |
| [Whales and impersonation](test/e2e/whales-and-impersonation.e2e.test.ts) | balances, ERC-20 dealing, impersonation, allowances | [Impersonate accounts](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/accounts/impersonate-accounts) · [Fund accounts](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/accounts/fund-accounts) |
| [Mempool and block building](test/e2e/mempool-and-blocks.e2e.test.ts) | on-demand mining, ordering, the pool, fees | [Build blocks](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/time-and-blocks/build-blocks) · [Control mining](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/time-and-blocks/control-mining) |
| [Events and subscriptions](test/e2e/events-and-subscriptions.e2e.test.ts) | WebSocket watchers, filters, typed logs | [Watch events](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/events/watch-events) · [Query logs](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/events/query-logs) |
| [Simulation and gas](test/e2e/simulation-and-gas.e2e.test.ts) | `eth_simulateV1`, overrides, access lists, estimates, proofs | [Simulate calls](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/transactions/simulate-calls) · [Estimate gas and fees](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/transactions/estimate-gas-and-fees) |
| [Mocking dependencies](test/e2e/mocking-dependencies.e2e.test.ts) | `setCode`, storage writes, state overrides | [Mock contracts](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/state/mock-contracts) |
| [State fixtures and genesis](test/e2e/state-fixtures.e2e.test.ts) | dump / load state, genesis files | [Save and load state](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/state/save-and-load-state) · [Custom genesis](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/state/custom-genesis) |
| [Forking](test/e2e/forking.e2e.test.ts) | fork points, re-forking, provider options | [Fork a chain](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/forking/fork-a-chain) · [Reset a fork](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/forking/reset-a-fork) |
| [Signing, key material and EIP-7702](test/e2e/signing.e2e.test.ts) | local accounts, EIP-712, raw transactions, delegation | [Sign locally](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/accounts/sign-locally) |
| [Chain configuration and reorgs](test/e2e/chain-config-and-reorgs.e2e.test.ts) | chain id, hardfork, caching, reorgs, rollbacks | [Configure the chain](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/configure/chain) · [Reorgs and rollbacks](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/time-and-blocks/reorgs-and-rollbacks) |
| [Node configuration](test/e2e/node-configuration.e2e.test.ts) | CORS, EVM limits, CREATE2, pool checks, history | [EVM limits](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/configure/evm-limits) · [RPC server](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/configure/rpc-server) |
| [Debugging and tracing](test/e2e/debugging-and-tracing.e2e.test.ts) | call and opcode traces, anvil's logs, raw RPC | [Trace transactions](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/debugging/trace-transactions) · [Inspect the node](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/debugging/inspect-the-node) |
| [Lifecycle control](test/e2e/lifecycle.e2e.test.ts) | manual start / stop, explicit hooks, `CONTAINER_STOPPED` | [Manage the lifecycle](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/test-suites/manage-the-lifecycle) |
| [Scripting with cheats](test/e2e/cheats.e2e.test.ts) | cheat plans and step errors | [Script state changes](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/state/script-state-changes) |
| [Diagnostics and profiling](test/e2e/diagnostics-and-profiling.e2e.test.ts) | failure artifacts, gas and JSON-RPC profiles, budgets, reports | [Diagnose failing tests](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/debugging/diagnose-failures) · [Profile gas](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/debugging/profile-gas) |

Unit tests (no Docker, no anvil):

| Test | What it shows | Docs |
|---|---|---|
| [configuration](test/unit/configuration.test.ts) | misconfiguration caught without Docker, client presets | [Catch misconfiguration](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/test-suites/catch-misconfiguration) |
| [options](test/unit/options.test.ts) | composing, inspecting and validating options | [Compose options](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/configure/compose-options) |
| [diagnostics](test/unit/diagnostics.test.ts) | diagnostics settings and CI overrides | [Configure diagnostics](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/tasks/configure/diagnostics) |

Also in `test/unit/`: the `npm link` guards, the contract artifacts, the
API coverage (every viem test action, anvil extra, `cheats` step, client
setting, node and diagnostics member is called by an example) and this
README's links.

## Layout

```text
examples/
├── artifacts/<Name>/   contract ABI (.json) and creation bytecode (.bin)
├── scripts/            link-library.mjs, e2e.mjs (--no-docker), anvil-binary.cjs
├── src/                reusable code: artifacts, deploy and read helpers, revert and watcher helpers
└── test/
    ├── e2e/            the workflows, one file each
    ├── unit/           configuration, options, diagnostics, link guards, artifacts, API coverage, README
    └── support/        --no-docker runtime, startNetwork(), captureStderr()
```

| Script | Description |
|---|---|
| `npm run link:library` | link the library checkout (run after installs) |
| `npm run typecheck` | `tsc` with `nodenext` resolution (the package's real `exports`) |
| `npm run lint` / `lint:fix` | ESLint + Prettier |
| `npm run test:unit [-- --coverage]` | unit tests |
| `npm run test:e2e [-- --no-docker]` | workflows against anvil |
| `npm run check` | everything above, e2e in Docker |

Known anvil and viem surprises found while writing these workflows:
[anvil behaviours worth knowing](https://hellalabs.dev/foundryanvil-testcontainers-nodejs/docs/concepts/anvil-behaviours).
