# Architecture

Nett has three layers: contracts that hold the rules, a deterministic agent that proposes settlements, and a web app that shows what happened. The rules live in the contracts. The agent can be wrong or compromised and still cannot break them.

## Component diagram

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

## One settlement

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

Steps in order, as coded:

1. The agent polls `InvoiceRegistered` from `deployBlock` in 1000-block windows and keeps invoices still in status Registered (`packages/agent/src/chain.ts`, `openInvoices`).
2. It builds the debt graph and finds simple cycles of length 4 or less with exactly one net payer (`netting.ts`).
3. It calls `ClearingHouse.quote` and requires the on-chain nets to match its own, and savings of at least 30%.
4. It simulates `settle` with `eth_call` as the payer account and checks balance, allowance and policy. If the payer is short, it stops and says by how much; nothing is sent.
5. It signs a UserOp with the session key and sends it to the bundler, then polls the receipt. A retry first checks the receipt and the invoice status, so it never double-sends.
6. It writes `runs/<utc>-<cmd>/receipt.json` and `audit.csv`.

## Components

| Component | Path | Job | Key functions |
|---|---|---|---|
| BusinessRegistry | `contracts/src/BusinessRegistry.sol` | Business id to account and signer; allowed counterparties. ERC-8004-style. | `registerBusiness`, `setSigner`, `setCounterparty`, `resolve`, `accountOf`, `signerOf`, `isActive`, `isAllowed` |
| InvoiceBook | `contracts/src/InvoiceBook.sol` | EIP-712 invoices signed by debtor and creditor. Only its ClearingHouse can mark them settled. | `registerInvoice`, `markSettled`, `getInvoice`, `hashInvoice` |
| ClearingHouse | `contracts/src/ClearingHouse.sol` | Computes nets, enforces policy caps, pays out. Deploys the InvoiceBook in its constructor. No admin, no withdraw. | `setPolicy`, `disablePolicy`, `policyOf`, `quote`, `settle(ids, maxDebit, deadline)` |
| NettAccount | `contracts/src/NettAccount.sol` | ERC-4337 v0.7 smart account on OpenZeppelin v5.2.0. Owner and session paths. | `execute`, `executeBatch`, `validateUserOp`, `setSessionKey`, `revokeSessionKey`, `sessionOf`, `checkSessionCall` |
| NettAccountFactory | `contracts/src/NettAccountFactory.sol` | EIP-1167 clones via CREATE2. | `createAccount(owner, salt)`, `getAddress(owner, salt)` |
| Agent | `packages/agent` | Deterministic TypeScript on viem. No LLM in the signing path. | CLI `nett-agent seed\|run\|attack\|revoke\|retry-demo\|status` |
| Web | `web/` | Next.js app: graph, plan, policy, timeline, refused attacks, proof, audit CSV, `/docs`. Reads `deployments/aevum.json` and the newest `runs/*/receipt.json`; falls back to a labelled DEMO fixture. | |
| Existing on Aevum | | tUSD8 (EIP-3009, EIP-2612), EntryPoint v0.7, rundler bundler | |

## Design choices

- **Settle-only session keys.** The session grant stores one target, one selector, value 0 and a `maxDebit`. The account checks it during validation, before any gas is spent on execution.
- **Two cap layers.** The session `maxDebit` bounds one op. The ClearingHouse policy (per-settlement cap, daily cap, expiry, allowed counterparties) bounds the business, even if the account were bypassed.
- **Quote, then settle.** `settle` takes the caller's `maxDebit`, so the payer is never debited more than quoted.
- **Own account, not SimpleAccount.** eth-infinitism SimpleAccount is GPL-3.0, which a sold product cannot ship. NettAccount is written on OpenZeppelin MIT utilities.
