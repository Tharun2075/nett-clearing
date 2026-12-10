# Integration notes

For each platform piece: what Nett uses, a short excerpt from our code, the constraint we hit, and the workaround. Chain facts come from `deployments/aevum.json` and the starter kit; addresses are in the README.

## 1. Aevum RPC and chain

- Chain id 44005, RPC `https://rpc-test.qday.info`, explorer `https://explorer-test.qday.info` (`/address/<a>`, `/tx/<hash>`).
- Constraint: the RPC is HTTPS only. There is no WebSocket, so no `eth_subscribe`.
- Workaround: the agent polls and reads the `latest` block. Web balances poll every 15 s.

```ts
// packages/agent/src/config.ts
export const RPC_URL = process.env.NETT_RPC_URL ?? "https://rpc-test.qday.info";
export const GAS_PRICE = 1_000_000_000n;
```

## 2. getLogs limited to 1000 blocks

- Constraint: `eth_getLogs` accepts at most 1000 blocks per request.
- Workaround: the agent reads from `deployBlock` in windows, using `getLogsChunked` from `@aevum-kit/aevum`.

```ts
// packages/agent/src/chain.ts, openInvoices
const logs = await getLogsChunked(client, {
  address: d.contracts.InvoiceBook,
  event: event as never,
  fromBlock: fromBlock ?? BigInt(d.deployBlock),
});
```

## 3. Legacy transactions at 1 gwei

- Constraint: Aevum is set up for legacy (type 0) transactions at 1 gwei.
- Workaround: deploys use `--legacy --with-gas-price 1gwei` (`make deploy-aevum`); the agent sends plain transactions as `type: "legacy"`.

```ts
// packages/agent/src/cli.ts
sendTransaction({ to, data, value, type: "legacy", gasPrice: GAS_PRICE, chain })
```

## 4. Shanghai EVM

- Constraint: the chain runs Shanghai. Cancun opcodes (for example `BLOBHASH`, `MCOPY`, transient storage) are not safe.
- Workaround: `contracts/foundry.toml` pins solc 0.8.24 with `evm_version = "shanghai"`. `node tools/check-shanghai.mjs contracts/out` scans the bytecode: 12 blobs checked, all safe.
- Trap: the kit's checker flagged `BLOBHASH` in `NettAccountFactory`. It was a false positive. The factory embeds the account creation code, and the checker read the embedded CBOR metadata as opcodes. We patched the checker to skip those blocks (REPORT-contracts.md, D9).

## 5. tUSD8 (EIP-3009, EIP-2612)

- What we use: tUSD8 at `0x456569838f1d43009A91ebA4263147Afd7233483`, 6 decimals, EIP-712 domain name `tUSD8`, version `2`. It supports EIP-3009 and EIP-2612.
- What Nett does with it: each business approves the ClearingHouse once (`approve`, capped at the daily cap). `settle` then moves funds with `SafeERC20` `transferFrom`. Nett does not call `permit` or `transferWithAuthorization` today. Only the test mock `MockUSD8` references them.
- Constraint: tUSD8 has no ERC-5267 `eip712Domain()`.
- Workaround: the fork test checks name, version and decimals, then recomputes the domain separator and compares it with `DOMAIN_SEPARATOR()`.

```solidity
// contracts/test/fork/AevumFork.t.sol, test_realTusd8_domain
assertEq(ITusd8(TUSD8).DOMAIN_SEPARATOR(), expected); // keccak(EIP712Domain, "tUSD8", "2", chainid, token)
```

## 6. ERC-4337 v0.7: EntryPoint and bundler

- What we use: EntryPoint `0x0000000071727De22E5E9d8BAf0edAc6f37da032`, bundler `https://bundler.qday.info` (rundler v0.7). The agent builds UserOps with `viem/account-abstraction` (`toSmartAccount`, `createBundlerClient`). The account is our own `NettAccount`, built on OpenZeppelin v5.2.0 (MIT) and deployed as EIP-1167 clones by `NettAccountFactory`. eth-infinitism SimpleAccount is GPL-3.0, so a sold product cannot ship it.
- Constraint: there is no paymaster. Every account pays its own gas in tQDAY.
- Workaround: `seed` tops up each account with 0.02 tQDAY. The agent prints how much is missing.
- Constraint: the bundler's minimum priority fee changes.
- Workaround: ask the bundler and add margin.

```ts
// packages/agent/src/userop.ts, bundlerFees
// POST rundler_maxPriorityFeePerGas to the bundler (fallback 20_000n)
const maxPriorityFeePerGas = suggested * 2n;
return { maxPriorityFeePerGas, maxFeePerGas: GAS_PRICE + maxPriorityFeePerGas };
```

- Constraint: gas estimation sends a dummy signature. Validation must return `SIG_VALIDATION_FAILED` (1), not revert, or estimation fails.
- Workaround: `NettAccount._validate` uses `ECDSA.tryRecover` and returns 1 on any bad signature.
- Constraint: bundlers ban `TIMESTAMP` in validation (ERC-7562), so the account cannot revert on expiry there.
- Workaround: expiry goes out as `validUntil` in the packed validation data, and the EntryPoint refuses the op with `AA22 expired or not due`. `SessionExpired` is raised only by `setSessionKey` (past expiry) and by the `checkSessionCall` view.

- Constraint: the rundler bundler bans `SELFBALANCE` in `initCode` (ERC-7562 opcode rules). `NettAccountFactory.createAccount` deploys with OpenZeppelin `Clones.cloneDeterministic`, which reads `SELFBALANCE`, so a first UserOp that carries `initCode` is refused in simulation.
- Workaround: `seed` creates each account with a plain legacy tx to `createAccount` before its first UserOp (`packages/agent/src/cli.ts`, account creation), so no op ever carries `initCode`. A factory that avoids `SELFBALANCE` would need a new deployment.
- Constraint (stub-signature trap): a session op cannot be gas-estimated. Estimation runs with the stub signature, which the account answers with `SIG_VALIDATION_FAILED` before its session rules run, so the estimate says nothing about `WrongTarget`, `CapExceeded` or `SessionRevoked`.
- Workaround: session ops are signed with fixed gas limits and no estimate (`signedSessionOp` in `cli.ts`); the bundler's own simulation of the really signed op then hits the session rules.

```solidity
// contracts/src/NettAccount.sol, _validate (end)
return ERC4337Utils.packValidationData(true, 0, s.validUntil);
```

## 7. Session-signature format

Both paths sign the EIP-191 personal-sign of the EntryPoint `userOpHash` and send the plain 65-byte ECDSA signature; the contract recovers the signer and checks it against the owner and the session key. The `revoke` demo's pre-signed op uses its own nonce key (`0x5e55`, EntryPoint 2D nonces), a different lane from the owner's own ops, so the owner's revoke op does not use up its nonce. `callData` is `execute(address,uint256,bytes)` (selector `0xb61d27f6`).

```ts
// packages/agent/src/userop.ts
const wrap = (sig: Hex): Hex => sig; // 65 bytes, the format NettAccount._validate recovers
// signature: await signer.signMessage({ message: { raw: hash } })
```

Validation order in `NettAccount._validate`: recover; owner returns success; unknown key returns `SIG_VALIDATION_FAILED`; revoked reverts `SessionRevoked`; `_checkSessionCall` (execute selector, target, value 0, settle selector, `maxDebit`); return the packed `validUntil`.

Resolved: an earlier draft sent 85 bytes (key address + ECDSA); the agent now sends the 65 bytes the contract recovers, and the live runs in `runs/` validate with it.

## 8. Blockscout

- What we use: the explorer for human links only (`/tx/<hash>`, `/address/<a>`). Every receipt and audit row carries one.
- Constraint: Blockscout source verification does not work on this testnet (stated in the build brief; not exercised by repo code).
- Workaround: none needed for the demo. ABIs are in `deployments/abi/`, so judges can read the contracts in the repo and check the deployed addresses on the explorer.
