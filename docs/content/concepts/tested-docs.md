---
title: How the docs are tested
description: The link/sync contract between this site, the tested examples and the library.
---

No code on this site is written by hand.

## Code samples ← tested example regions

Every sample is a `// #region` of
[`examples/`](https://github.com/hella-labs/foundryanvil-testcontainers-nodejs/tree/main/examples),
which is type-checked, linted and tested against real anvil nodes in CI. A
fence links to its region:

````text
```ts snippet="examples/test/e2e/time-travel.e2e.test.ts#fast-forward"
…copied from the region by `pnpm docs:sync`…
```
````

"Tested in" under each sample links to its lines.

## The examples project

[`examples/`](https://github.com/hella-labs/foundryanvil-testcontainers-nodejs/tree/main/examples)
is a separate npm project that uses the library the way your project would:
through `npm link` to this checkout, with `new AnvilContainer(options)`. Its
workflows run against anvil in Docker, or with `--no-docker` against a local
binary: a Jest setup file routes `AnvilContainer.startRuntime()` to a local
process, so validation, the test client and errors are the library's own in
both modes.

`npm run link:library` keeps npm's "global" folder inside the project
(`.npm-link/`), and the library is an *optional peer dependency*, so npm
neither downloads it nor complains about the link. Its unit tests guard the
classic `npm link` pitfalls:

| Pitfall | Guard |
|---|---|
| `npm install` / `npm ci` silently remove links | fails unless `node_modules/@hellaweb3/…` links to this checkout; the root scripts re-link after installing |
| testing a stale build (the link exposes `dist/`) | fails when `dist/` is older than `src/`; the root scripts rebuild first |
| dependencies leaking in from the library checkout | every dependency must be installed in `examples/node_modules` |
| `npm link` runs the linked package's lifecycle scripts | the library must not have any |

A linked package resolves its own dependencies, so the library and the
examples load different copies of viem: types are structural and work across
copies, `instanceof` against viem's error classes does not (match errors by
`name`). A normal install of a published version deduplicates viem.

The samples run on contract artifacts only — ABI `.json` and creation
bytecode `.bin` per contract in `examples/artifacts/<Name>/`, no Solidity
sources and no compiler:

| Artifact | Used for |
|---|---|
| `ExampleToken` | ERC-20 with owner-only `mint` and custom errors (`NotOwner`, `InsufficientBalance`, `InsufficientAllowance`) |
| `TimeLockVault` | time-locked ERC-20 deposits (`StillLocked`, `NothingToWithdraw`) |
| `PriceConsumer` | reads `latestPrice()` from an oracle at a fixed address (`PriceUnavailable`) |
| `FixedPriceOracle` | test double: `latestPrice()` returns storage slot 0 |
| `OversizedContract` | deploys 24 577 bytes (one over EIP-170), for code-size limits |

Helpers in `examples/src/` load them (`loadArtifact()`), deploy and read
them (`deployToken()`, `deployVault()`, `mint()`, `balanceOf()`,
`vaultLock()`, typed once so tests need no casts), decode reverts
(`expectRevert()`, `decodeRevert()`) and trigger watchers until they fire
(`triggerUntil()`). Unit tests check that every artifact has both files and
that each ABI matches its bytecode.

## Reference tables ← the library

`<!-- generated:<name> -->` blocks are rendered from the built library: flags,
error codes, enums, constants.

## What fails the build

| Check | Where |
|---|---|
| a sample differs from its region, or a region/file is missing | `pnpm docs:unit` (sync check) and `docusaurus build` |
| a code block is not linked (only `shell` / `bash` / `sh` / `text` may be) | same |
| an example region is not shown on any page | `pnpm docs:unit` |
| a generated table differs from the library | `pnpm docs:unit` |
| a public API member, flag or error code is undocumented | `pnpm docs:unit` (API coverage) |
| broken links or anchors | `docusaurus build` |
| the built pages don't contain the synced samples | `pnpm docs:e2e` |
| the examples behind the samples fail | `pnpm docs:e2e` (runs them against anvil) |

## Add or change a sample

1. Wrap the code in an example with `// #region my-sample`.
2. Reference it: `` ```ts snippet="examples/<file>#my-sample" `` (empty body).
3. Run `pnpm docs:sync`, then `pnpm docs:unit`.

Scripts: [`docs/README.md`](https://github.com/hella-labs/foundryanvil-testcontainers-nodejs/blob/main/docs/README.md).
