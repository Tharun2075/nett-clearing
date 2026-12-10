# Nett

**Nett settles what businesses owe each other, and moves only the difference, with an agent that holds a key it cannot misuse.**

Nett is a multilateral netting agent for small businesses on the Aevum testnet (chain 44005). It reads signed invoices from a shared on-chain book, finds closed loops of debt, and settles each loop in one transaction. The agent signs with a session key that the business owner can only ever give a narrow, capped, revocable right: "call `settle` on the ClearingHouse, up to this amount".

## The problem

Maya runs finance at Northwind. Northwind owes PrintHouse 1.00 tUSD8. PrintHouse owes CargoCo 0.80. CargoCo owes Northwind 0.60. Three invoices, three payments, 2.40 owed.

| Business | Owes | Is owed | Net |
|---|---|---|---|
| Northwind | 1.00 | 0.60 | -0.40 |
| PrintHouse | 0.80 | 1.00 | +0.20 |
| CargoCo | 0.60 | 0.80 | +0.20 |

Nett settles the loop with one payment of 0.40 from Northwind (split 0.20 to PrintHouse, 0.20 to CargoCo). **0.40 moves instead of 2.40: 83% less.** (Source: `SPEC.md`, demo story; the same numbers are asserted in the fork test `test_threeInvoiceSettle_realTusd8_sessionKey`.)

## What the agent can and cannot do

| Can | Cannot |
|---|---|
| Read `InvoiceRegistered` events and build the debt graph | Send tUSD8 to any address (session target is only the ClearingHouse) |
| Settle a cycle of up to 4 businesses with exactly one net payer, when savings are at least 30% | Call any function except `settle` |
| Pay out only to payees resolved from on-chain business ids | Pay anyone because an invoice memo says so (the planner never reads memos) |
| Debit one payer up to the session `maxDebit` and the policy caps | Exceed the per-settlement or daily cap, or pay a counterparty the owner did not allow |
| Retry safely: a second settle of the same invoices reverts `AlreadySettled` | Act after the owner calls `revokeSessionKey`, or after `validUntil` |

Details and the test that proves each row: [docs/SAFETY.md](docs/SAFETY.md).

## Live demo

- Settlement transaction: <!-- DEMO-TX --> [0x21909c7b...cbd3b3](https://explorer-test.qday.info/tx/0x21909c7b6108baaa551eb24c26b3614ecbe07db14e33d5ca4b5b3ecfb4cbd3b3) (one session-key UserOp settles 2.40 of invoices with 0.40 moved)
- Live app: <!-- LIVE-URL --> https://nett-clearing.vercel.app (read-only, no wallet needed)
- Watch video: <!-- WATCH-URL --> Walkthrough: coming

All contracts below are live on Aevum testnet. The web app falls back to a labelled DEMO fixture when no run receipt exists.

## Architecture

```mermaid
flowchart LR
  subgraph Businesses
    N[Northwind]
    P[PrintHouse]
    C[CargoCo]
  end
  N & P & C -->|own| ACC[NettAccount<br/>ERC-4337 v0.7]
  ACC -->|grants| SK[Session key<br/>settle only, capped, revocable]
  SK -->|signs UserOp| AG[Nett agent<br/>deterministic TypeScript, no LLM]
  AG -->|eth_sendUserOperation| BU[Bundler<br/>rundler v0.7]
  BU -->|handleOps| EP[EntryPoint v0.7]
  EP -->|validateUserOp, then execute| ACC
  ACC -->|settle| CH[ClearingHouse]
  CH -->|markSettled| IB[InvoiceBook]
  CH -->|accountOf, isAllowed| BR[BusinessRegistry]
  CH -->|transferFrom payer to payees| T[tUSD8]
  AG -.->|reads InvoiceRegistered logs| IB
```

```mermaid
sequenceDiagram
  participant A as Agent
  participant IB as InvoiceBook
  participant CH as ClearingHouse
  participant B as Bundler
  participant EP as EntryPoint
  participant NA as NettAccount (payer)
  participant T as tUSD8
  A->>IB: poll InvoiceRegistered (1000-block chunks)
  A->>A: build graph, find cycle, one net payer
  A->>CH: quote(ids)
  CH-->>A: nets, gross, moved
  A->>A: savings >= 30%?
  A->>CH: eth_call settle as payer (simulate)
  A->>B: UserOp signed by session key
  B->>EP: handleOps
  EP->>NA: validateUserOp (signature, not revoked, selector, target, value, maxDebit, validUntil)
  EP->>NA: execute(ClearingHouse, 0, settle)
  NA->>CH: settle(ids, maxDebit, deadline)
  CH->>IB: markSettled(ids, cycleId)
  CH->>T: transferFrom(payer, each payee, net)
  CH-->>A: NettingSettled
```

More in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Contracts (Aevum testnet, chain 44005, deploy block 5333297)

Source: `deployments/aevum.json`. Explorer: https://explorer-test.qday.info

| Contract | Address | Deploy tx |
|---|---|---|
| BusinessRegistry | [`0x7cDb0417aceC63B8b40B9Bd5aB1dD33Dc2B4bE51`](https://explorer-test.qday.info/address/0x7cDb0417aceC63B8b40B9Bd5aB1dD33Dc2B4bE51) | [`0x4c8c02ff...c28d2e`](https://explorer-test.qday.info/tx/0x4c8c02ff7a8900735716c10ed154f0b843b7653a963d163c7933ff0497c28d2e) |
| ClearingHouse | [`0xBA05edA6d7209B726D532918F1cF09b036A4A24E`](https://explorer-test.qday.info/address/0xBA05edA6d7209B726D532918F1cF09b036A4A24E) | [`0x7941e066...4343f2`](https://explorer-test.qday.info/tx/0x7941e0660332ebba9a4cd7d98de4e3d17f78329c1b945f054a011910194343f2) |
| InvoiceBook | [`0xAC0F2FD3E6f5e149a85472Ea9AeD04d9b86b6347`](https://explorer-test.qday.info/address/0xAC0F2FD3E6f5e149a85472Ea9AeD04d9b86b6347) | created in the ClearingHouse constructor (same tx) |
| NettAccountFactory | [`0x42A6f619D5cC26612D8883D29f6A8B420c2bc7b3`](https://explorer-test.qday.info/address/0x42A6f619D5cC26612D8883D29f6A8B420c2bc7b3) | [`0x59cce3bc...b0ec23`](https://explorer-test.qday.info/tx/0x59cce3bc9838f1e0017fb68290e716b364eca6d9f3a58aa0ba2a8325adb0ec23) |
| NettAccount (implementation) | [`0x96A0dDA2C7e974B8C14Dc07179b7414885306840`](https://explorer-test.qday.info/address/0x96A0dDA2C7e974B8C14Dc07179b7414885306840) | created in the factory constructor (same tx) |
| tUSD8 (existing) | [`0x456569838f1d43009A91ebA4263147Afd7233483`](https://explorer-test.qday.info/address/0x456569838f1d43009A91ebA4263147Afd7233483) | not ours |
| EntryPoint v0.7 (existing) | [`0x0000000071727De22E5E9d8BAf0edAc6f37da032`](https://explorer-test.qday.info/address/0x0000000071727De22E5E9d8BAf0edAc6f37da032) | not ours |

Deployer: `0x331abd56558a0e45FFEB0c89d7f27c008639363f`. The ABIs are in `deployments/abi/`. Blockscout source verification is broken on this chain, so verify by address plus the repository commit that matches `deployBlock`.

## Run it yourself

Prerequisites: Node 22 or newer, pnpm 10.8.1, Foundry. Foundry installs to `~/.foundry/bin`, which is often missing from `PATH` in non-login shells. If `forge: command not found`, run `export PATH="$HOME/.foundry/bin:$PATH"`.

```bash
git clone --recurse-submodules https://github.com/Tharun2075/nett-clearing && cd nett-clearing   # forge-std and OpenZeppelin are submodules
make install        # submodules (forge-std, OpenZeppelin) + pnpm install
make test           # 65 unit tests, no network
make test-fork      # 2 tests against live Aevum state and the real tUSD8
```

Deploy your own copy (needs tQDAY for gas; legacy tx at 1 gwei is set by the target):

```bash
make deploy-aevum ACCOUNT=<foundry keystore name>   # writes deployments/aevum.json
```

Run the agent (see the env table below for keys):

```bash
export AGENT_PK=... NORTHWIND_PK=... PRINTHOUSE_PK=... CARGOCO_PK=...
pnpm --filter @nett/agent nett-agent seed         # register businesses, policies, session key, 3 invoices
pnpm --filter @nett/agent nett-agent run          # detect -> plan -> quote -> simulate -> settle
pnpm --filter @nett/agent nett-agent attack       # show the refusals
pnpm --filter @nett/agent nett-agent revoke       # agent signs an op, owner revokes, the same op is replayed and fails
pnpm --filter @nett/agent nett-agent retry-demo   # short balance, top up, retry, AlreadySettled
pnpm --filter @nett/agent nett-agent status
```

Every command writes `runs/<utc>-<cmd>/receipt.json` and `audit.csv`. Before each web build, `web/scripts/prebuild-data.mjs` picks, by folder-name sort, the newest run of each kind (`run`, `attack`, `revoke`, `retry-demo`) whose receipt finished its story step, plus the newest `seed` before that `run`, and bakes them into `web/src/data/nett.json`. With no receipts it writes nothing and the page shows the labelled DEMO fixture.

Before `run`, read these:

- Fund the Northwind account (its NettAccount address, printed by `seed` and `status`) with at least 0.40 tUSD8, and keep tQDAY in every account for gas. There is no paymaster on Aevum; `seed` tops each account up with 0.02 tQDAY from `FUNDER_PK` (or `AGENT_PK`).
- `seed` registers invoices that are already due. The agent only picks up due invoices; ones not due yet wait for a later run (the ClearingHouse would revert `NotDue` for the whole batch).
- `seed` also grants the session key again, so run it after `revoke` before the next `run`.
- An expired session key is refused by the EntryPoint as `AA22 expired or not due`, not `SessionExpired` (bundlers ban `TIMESTAMP` in validation).
- Session ops are not gas-estimated: estimation uses a stub signature that the account rejects before its session rules run, so the agent signs them with fixed gas limits. See [docs/INTEGRATION.md](docs/INTEGRATION.md).

```bash
make dev            # web app (pnpm dev)
```

The same steps as Make targets (they call `nett-agent` and need the same env):

```bash
make demo           # seed, then run
make seed           # register businesses, grant the session key, 3 due invoices
make run            # find the open cycle, check it, settle it with a session-signed UserOp
make attack         # wrong target and over-cap ops are refused, no funds move
make revoke         # owner revokes; the op the agent signed before is replayed and fails SessionRevoked
make retry-demo     # short balance -> nothing sent -> top-up -> settled -> replay refused
make status         # accounts, balances, policies, open invoices
```

### Environment variables

| Name | Used by | Required | Example | Secret |
|---|---|---|---|---|
| `AGENT_PK` | agent (session key signer, invoice submitter) | yes | `0x...` | yes |
| `NORTHWIND_PK`, `PRINTHOUSE_PK`, `CARGOCO_PK` | agent `seed`, `revoke`, `retry-demo` (owner actions) | for the demo | `0x...` | yes |
| `FUNDER_PK` | agent `seed` gas top-up | no (defaults to `AGENT_PK`) | `0x...` | yes |
| `NETT_RPC_URL` | agent | no | `https://rpc-test.qday.info` (default) | no |
| `NETT_BUNDLER_URL` | agent | no | `https://bundler.qday.info` (default) | no |
| `NETT_TUSD8` | agent | no | tUSD8 address (default) | no |
| `NETT_DEPLOYMENTS` | agent | no | `/path/to/aevum.json` | no |
| `PRIVATE_KEY` | `DeployNett.s.sol` (or use `--account`) | for deploy | `0x...` | yes |
| `TOKEN`, `ENTRY_POINT`, `DEPLOY_NAME` | `DeployNett.s.sol` | no | addresses / `aevum` | no |
| `ACCOUNT`, `AEVUM_RPC`, `FORK_PORT`, `AMOUNT`, `TO` | Makefile | per target | `ACCOUNT=deployer` | no |

The web app reads no environment variables; it reads `deployments/aevum.json` and `runs/`.

## Tests

| ID | What it proves | State |
|---|---|---|
| T1 | Contract unit tests, incl. real EntryPoint v0.7 bytecode | **Pass**: 65/65, fork suite skipped off-fork (Registry 10, InvoiceBook 11, ClearingHouse 26, NettAccount 18) |
| T2 | Fork test on live state with real tUSD8: three invoices settle, N pays 0.4, P and C get +0.2, ClearingHouse holds 0 | **Pass**: 2/2 |
| T3 | `seed` then `run` settles the demo cycle on testnet | **Pass**: settle tx [0x21909c7b...cbd3b3](https://explorer-test.qday.info/tx/0x21909c7b6108baaa551eb24c26b3614ecbe07db14e33d5ca4b5b3ecfb4cbd3b3) (`runs/2026-12-10T03-59-29-113Z-run`) |
| T4 | `attack`: wrong target and over-cap ops are refused | **Pass**: refused in bundler simulation, no tx (`runs/2026-12-10T04-03-32-194Z-attack`) |
| T5 | `revoke`: replayed session op fails with `SessionRevoked` | **Pass**: revoke tx [0xa275958a...62199c](https://explorer-test.qday.info/tx/0xa275958adebb9f11e18a30913a3ed2d693b89efff7f6a9649b23253d3862199c), then the op signed before it is refused (`runs/2026-12-10T04-43-14-539Z-revoke`) |
| T6 | `retry-demo`: short balance sends nothing, then success, then `AlreadySettled` | **Pass**: retry tx [0x207fcfac...54173c](https://explorer-test.qday.info/tx/0x207fcfac4fbd080c1001bd053fddd9251733270e1108ce192796db83ea54173c) (`runs/2026-12-10T04-06-01-670Z-retry-demo`) |
| T7 | Web app builds and renders | **Pass**: web build and `brand-check` pass |

Agent unit tests: 10/10 pass (`pnpm --filter @nett/agent test`), including conservation over 500 random graphs and the memo-injection test. Settle of 3 invoices costs 232,336 gas (direct call).

## Integration with Aevum

Nett uses the chain's RPC, its tUSD8 token, the shared EntryPoint v0.7 and the rundler bundler, and works inside their limits: HTTPS-only RPC, a 1000-block log window, legacy 1 gwei transactions, Shanghai EVM, no paymaster. Each constraint, and how we handled it: [docs/INTEGRATION.md](docs/INTEGRATION.md).

## Safety

The agent has no LLM in its signing path, a session key that can only call `settle`, and caps enforced in contracts, not in the agent. Threat table with contract, function and test for each control: [docs/SAFETY.md](docs/SAFETY.md).

## Known limits

- Testnet only. tUSD8 here has no real value.
- No paymaster on Aevum: each NettAccount pays its own gas in tQDAY, so this is not gasless account abstraction.
- Canonical ERC-8004 is not deployed on chain 44005, so `BusinessRegistry` is our own ERC-8004-style registry (business id, account, signer, allowed counterparties).
- Blockscout verification is broken, so contracts are identified by address and commit, not by a verified-source badge.
- Session expiry is enforced through `validUntil` in the validation data (the EntryPoint refuses with `AA22 expired or not due`), not a custom error, because bundlers ban `TIMESTAMP` in validation (ERC-7562).
- A compromised session key cannot move funds outside `settle`, but it can burn the account's gas with reverting ops until the owner revokes it.
- One cycle is at most 8 invoices and 8 parties; the agent plans cycles of up to 4 businesses with one net payer.
- No audit. No admin, withdraw or upgrade path exists.

## Business model and roadmap

$49 per business per month plus 5 basis points on netted volume, capped. Mainnet launch targeted for February 2027.

## Licence and credits

MIT, see `LICENSE` and `NOTICE.md`. Built on the [qday-io/aevum-starter-kit](https://github.com/qday-io/aevum-starter-kit) (MIT); `examples/` is that kit's upstream Checkout sample, kept as it came and not part of Nett; [OpenZeppelin Contracts](https://github.com/OpenZeppelin/openzeppelin-contracts) v5.2.0 (MIT) and [viem](https://github.com/wevm/viem) (MIT).
