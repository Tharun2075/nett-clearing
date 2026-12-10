/**
 * nett-agent setup|import <file.csv> [--dry-run]|seed|run|attack|revoke|retry-demo|status
 *
 * Keys come only from env vars (never printed, never written):
 *   AGENT_PK      session key + relayer EOA      (AGENT_PK=$(secret-get aevum-testnet agent))
 *   NORTHWIND_PK, PRINTHOUSE_PK, CARGOCO_PK      demo business owners (seed, revoke, retry-demo top-up)
 *   FUNDER_PK     optional, tops up tQDAY gas for accounts (defaults to AGENT_PK)
 * Addresses come only from deployments/aevum.json (+ deployments/wallets.json for owner EOAs).
 * Every command writes runs/<utc>/receipt.json and audit.csv.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseInvoiceCsv } from "./invoice-csv";
import {
  createWalletClient,
  encodeFunctionData,
  erc20Abi,
  http,
  keccak256,
  parseAbi,
  parseUnits,
  stringToHex,
  toFunctionSelector,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { getUserOperationHash, toPackedUserOperation, type SmartAccount, type UserOperation } from "viem/account-abstraction";
import { businessRegistryAbi, clearingHouseAbi, invoiceBookAbi, invoiceTypes, nettAccountAbi, nettAccountFactoryAbi } from "./abi";
import {
  encodeSettle,
  invoiceStatus,
  openInvoices,
  plainError,
  preflight,
  quote,
  resolveBusiness,
  tokenState,
} from "./chain";
import {
  ENTRY_POINT_07,
  GAS_PRICE,
  REPO_ROOT,
  RPC_URL,
  SIMPLE_ACCOUNT_FACTORY,
  TUSD8,
  chain,
  keyFromEnv,
  loadDeployments,
  publicClient,
  txLink,
  type Client,
  type Deployments,
} from "./config";
import { fmt6, planSettlements, type NetPlan } from "./netting";
import { bundlerClient, bundlerFees, entryPointNonce, sendCall, toNettAccount } from "./userop";

const LABELS = ["northwind", "printhouse", "cargoco"] as const;
type Label = (typeof LABELS)[number];
const usd = (s: string) => parseUnits(s, 6);
const PER_CAP = usd("0.50");
const DAILY_CAP = usd("1.00");
const GRANT_SECONDS = 7n * 24n * 3600n;
const MIN_GAS = 10n ** 16n; // 0.01 tQDAY per account before an op
const GAS_TOPUP = 2n * 10n ** 16n; // 0.02 tQDAY
const SETTLE_SELECTOR = toFunctionSelector("settle(bytes32[],uint256,uint64)");
/** One invoice to register. No dueUnix = due a minute ago; no ref = a fresh demo reference. */
interface NewInvoice {
  debtor: Label;
  creditor: Label;
  amount: string;
  dueUnix?: number;
  ref?: string;
}
const DEMO_INVOICES: NewInvoice[] = [
  { debtor: "northwind", creditor: "printhouse", amount: "1.00" },
  { debtor: "printhouse", creditor: "cargoco", amount: "0.80" },
  { debtor: "cargoco", creditor: "northwind", amount: "0.60" },
];

// ---------- run log (receipt.json + audit.csv) ----------
interface AuditRow {
  step: string;
  result: string;
  invoiceIds?: string;
  nets?: string;
  policy?: string;
  userOpHash?: string;
  txHash?: string;
  link?: string;
}
class RunLog {
  readonly dir: string;
  readonly rows: AuditRow[] = [];
  readonly data: Record<string, unknown> = {};
  constructor(readonly command: string) {
    const ts = new Date().toISOString().replace(/[:.]/g, "-");
    this.dir = resolve(REPO_ROOT, "runs", `${ts}-${command}`);
  }
  add(r: AuditRow) {
    if (r.txHash && !r.link) r.link = txLink(r.txHash);
    this.rows.push(r);
    const extra = [r.userOpHash && `userOp ${r.userOpHash}`, r.link].filter(Boolean).join("  ");
    console.log(`  ${r.step.padEnd(22)} ${r.result}${extra ? `\n  ${"".padEnd(22)} ${extra}` : ""}`);
  }
  save() {
    mkdirSync(this.dir, { recursive: true });
    const json = JSON.stringify({ command: this.command, chainId: chain.id, at: new Date().toISOString(), ...this.data, steps: this.rows }, (_k, v) =>
      typeof v === "bigint" ? v.toString() : v instanceof Map ? Object.fromEntries(v) : v, 2);
    writeFileSync(resolve(this.dir, "receipt.json"), json + "\n");
    const cols = ["step", "result", "invoiceIds", "nets", "policy", "userOpHash", "txHash", "link"] as const;
    const esc = (v?: string) => (v === undefined ? "" : /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    writeFileSync(resolve(this.dir, "audit.csv"), [cols.join(","), ...this.rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n") + "\n");
    console.log(`\nrun saved: ${this.dir}/receipt.json, audit.csv`);
  }
}

// ---------- context ----------
interface Biz {
  label: Label;
  id: Hex;
  owner: Address;
  account: Address;
}
interface Ctx {
  client: Client;
  d: Deployments;
  agent: PrivateKeyAccount;
  /** NettAccount via its factory, or the SPEC fallback (live SimpleAccount + grant inside ClearingHouse). */
  mode: "nett" | "simple";
  biz: Record<Label, Biz>;
}

function optKey(name: string): PrivateKeyAccount | undefined {
  return process.env[name] ? privateKeyToAccount(keyFromEnv(name)) : undefined;
}
function ownerKey(l: Label): PrivateKeyAccount {
  return privateKeyToAccount(keyFromEnv(`${l.toUpperCase()}_PK`));
}

async function context(): Promise<Ctx> {
  const client = publicClient();
  const d = loadDeployments();
  const agent = privateKeyToAccount(keyFromEnv("AGENT_PK"));
  const factory = d.contracts.NettAccountFactory;
  const mode = factory ? "nett" : "simple";
  const walletsPath = resolve(REPO_ROOT, "deployments/wallets.json");
  const wallets: Record<string, string | { address: string }> = existsSync(walletsPath) ? JSON.parse(readFileSync(walletsPath, "utf8")) : {};
  const biz = {} as Record<Label, Biz>;
  for (const label of LABELS) {
    const known = d.businesses?.[label];
    const w = wallets[label];
    const owner = (known?.owner ?? (typeof w === "string" ? w : w?.address) ?? optKey(`${label.toUpperCase()}_PK`)?.address) as Address | undefined;
    if (!owner && !known?.account) throw new Error(`No owner address for ${label}: add it to deployments/wallets.json or set ${label.toUpperCase()}_PK.`);
    const id = known?.id ?? keccak256(stringToHex(`nett:${label}`));
    const account =
      known?.account ??
      ((await client.readContract({ address: factory ?? SIMPLE_ACCOUNT_FACTORY, abi: nettAccountFactoryAbi, functionName: "getAddress", args: [owner!, 0n] })) as Address);
    biz[label] = { label, id, owner: owner ?? zeroAddress, account };
  }
  return { client, d, agent, mode, biz };
}

function wallet(acct: PrivateKeyAccount) {
  return createWalletClient({ account: acct, chain, transport: http(RPC_URL) });
}

/** Legacy tx at 1 gwei (Aevum). */
async function legacyTx(c: Ctx, from: PrivateKeyAccount, to: Address, data: Hex = "0x", value = 0n) {
  const hash = await wallet(from).sendTransaction({ to, data, value, type: "legacy", gasPrice: GAS_PRICE, chain });
  const r = await c.client.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`tx reverted: ${txLink(hash)}`);
  return hash;
}

async function ensureGas(c: Ctx, log: RunLog, to: Address) {
  const bal = await c.client.getBalance({ address: to });
  if (bal >= MIN_GAS) return;
  const funder = optKey("FUNDER_PK") ?? c.agent;
  const hash = await legacyTx(c, funder, to, "0x", GAS_TOPUP);
  log.add({ step: "gas top-up", result: `0.02 tQDAY -> ${to}`, txHash: hash });
}

/**
 * Create the account with a plain tx before its first UserOp. The deployed factory clones with
 * OpenZeppelin Clones, which reads SELFBALANCE; the Aevum bundler bans that opcode in initCode.
 */
async function ensureDeployed(c: Ctx, log: RunLog, b: Biz) {
  const code = await c.client.getCode({ address: b.account });
  if (code && code !== "0x") return;
  const factory = c.d.contracts.NettAccountFactory!;
  const funder = optKey("FUNDER_PK") ?? c.agent;
  const hash = await legacyTx(c, funder, factory, encodeFunctionData({ abi: nettAccountFactoryAbi, functionName: "createAccount", args: [b.owner, 0n] }));
  log.add({ step: "create account", result: `${b.label} account ${b.account} created for owner ${b.owner}`, txHash: hash });
}

async function ownerAccount(c: Ctx, l: Label): Promise<SmartAccount> {
  const b = c.biz[l];
  const factory = c.d.contracts.NettAccountFactory ?? SIMPLE_ACCOUNT_FACTORY;
  return toNettAccount({ client: c.client, signer: ownerKey(l), mode: "owner", address: b.account, factory, owner: b.owner });
}

async function sessionAccount(c: Ctx, b: Biz): Promise<SmartAccount> {
  return toNettAccount({ client: c.client, signer: c.agent, mode: "session", address: b.account });
}

/** Owner UserOp with one or more calls (executeBatch for several). */
async function ownerOp(c: Ctx, l: Label, calls: { to: Address; data: Hex }[]) {
  const account = await ownerAccount(c, l);
  const bundler = bundlerClient(c.client, account);
  const userOpHash = await bundler.sendUserOperation({ account, calls: calls.map((x) => ({ ...x, value: 0n })), ...(await bundlerFees()) });
  const r = await bundler.waitForUserOperationReceipt({ hash: userOpHash, timeout: 120_000, pollingInterval: 2_000 });
  if (!r.success) throw new Error(`owner op reverted: ${txLink(r.receipt.transactionHash)}`);
  return { userOpHash, txHash: r.receipt.transactionHash };
}

/**
 * Sign a session op with fixed gas limits and no estimate. Gas estimation runs with a stub signature,
 * which the account answers with "signature failed" before its session rules run; a really signed
 * op makes the bundler's validation hit WrongTarget / CapExceeded / SessionRevoked.
 */
async function signedSessionOp(c: Ctx, b: Biz, call: { to: Address; data: Hex }, nonce?: bigint) {
  const account = await sessionAccount(c, b);
  const bundler = bundlerClient(c.client, account);
  const op = await bundler.prepareUserOperation({
    account,
    calls: [{ ...call, value: 0n }],
    ...(nonce === undefined ? {} : { nonce }),
    callGasLimit: 400_000n,
    verificationGasLimit: 300_000n,
    preVerificationGas: 80_000n,
    ...(await bundlerFees()),
  });
  const signed = { ...op, signature: await account.signUserOperation(op as Parameters<typeof account.signUserOperation>[0]) };
  const send = async () => {
    try {
      return await bundler.sendUserOperation(signed as unknown as Parameters<typeof bundler.sendUserOperation>[0]);
    } catch (e) {
      // The bundler says only "validateUserOp reverted"; replay validation as the EntryPoint to name the rule.
      throw (await validationRevert(c, signed as unknown as UserOperation)) ?? e;
    }
  };
  // check: run validation as the EntryPoint without sending; undefined means the op would pass.
  return { send, check: () => validationRevert(c, signed as unknown as UserOperation) };
}

const validateUserOpAbi = parseAbi([
  "function validateUserOp((address sender,uint256 nonce,bytes initCode,bytes callData,bytes32 accountGasLimits,uint256 preVerificationGas,bytes32 gasFees,bytes paymasterAndData,bytes signature) userOp, bytes32 userOpHash, uint256 missingAccountFunds) returns (uint256)",
]);

async function validationRevert(c: Ctx, op: UserOperation): Promise<unknown> {
  const userOpHash = getUserOperationHash({ chainId: chain.id, entryPointAddress: ENTRY_POINT_07, entryPointVersion: "0.7", userOperation: op });
  try {
    await c.client.simulateContract({
      account: ENTRY_POINT_07,
      address: op.sender,
      abi: [...validateUserOpAbi, ...nettAccountAbi],
      functionName: "validateUserOp",
      args: [toPackedUserOperation(op), userOpHash, 0n],
    });
    return undefined;
  } catch (e) {
    return e;
  }
}

const byId = (c: Ctx, id: Hex) => Object.values(c.biz).find((b) => b.id.toLowerCase() === id.toLowerCase());
const nameOf = (c: Ctx, id: Hex) => byId(c, id)?.label ?? id.slice(0, 10);
const netsText = (c: Ctx, p: NetPlan) => [...p.nets].map(([id, v]) => `${nameOf(c, id)} ${v > 0n ? "+" : v < 0n ? "-" : ""}${fmt6(v < 0n ? -v : v)}`).join("; ");
const policyText = () => `target ClearingHouse.settle, cap ${fmt6(PER_CAP)}, daily ${fmt6(DAILY_CAP)}`;

// ---------- seed ----------
async function signedInvoice(c: Ctx, { debtor, creditor, amount, dueUnix, ref }: NewInvoice, nonce: bigint) {
  const inv = {
    debtor: c.biz[debtor].id,
    creditor: c.biz[creditor].id,
    amount: usd(amount),
    // Demo invoices are already due, so the agent can settle them in the same session.
    dueDate: BigInt(dueUnix ?? Math.floor(Date.now() / 1000) - 60),
    refHash: keccak256(stringToHex(ref ?? `INV-${debtor}-${creditor}-${nonce}`)),
    termsHash: keccak256(stringToHex("net-30, tUSD8")),
    nonce,
  };
  const domain = { name: "Nett InvoiceBook", version: "1", chainId: chain.id, verifyingContract: c.d.contracts.InvoiceBook } as const;
  const sign = (l: Label) => ownerKey(l).signTypedData({ domain, types: invoiceTypes, primaryType: "Invoice", message: inv });
  return { inv, debtorSig: await sign(debtor), creditorSig: await sign(creditor) };
}

async function seedInvoices(c: Ctx, log: RunLog, set: NewInvoice[], nonceOf = (inv: NewInvoice, i: number) => BigInt(Date.now()) + BigInt(i)) {
  const ids: Hex[] = [];
  for (const [i, n] of set.entries()) {
    const { inv, debtorSig, creditorSig } = await signedInvoice(c, n, nonceOf(n, i));
    const args = [inv, debtorSig, creditorSig] as const;
    const what = `${n.ref ? `${n.ref}: ` : ""}${n.debtor} owes ${n.creditor} ${n.amount} tUSD8`;
    let result: Hex;
    try {
      ({ result } = await c.client.simulateContract({ account: c.agent, address: c.d.contracts.InvoiceBook, abi: invoiceBookAbi, functionName: "registerInvoice", args }));
    } catch (e) {
      // Importing the same file twice signs the same invoice (nonce from invoice_id), so the book refuses it.
      if (plainError(e).name === "DuplicateInvoice") { log.add({ step: "invoice skipped", result: `${what}: already registered` }); continue; }
      throw e;
    }
    const hash = await legacyTx(c, c.agent, c.d.contracts.InvoiceBook, encodeFunctionData({ abi: invoiceBookAbi, functionName: "registerInvoice", args }));
    ids.push(result);
    log.add({ step: "invoice", result: what, invoiceIds: result, txHash: hash });
  }
  return ids;
}

/** setCounterparty for every other demo business that is registered and not yet allowed (the registry refuses unknown ids). */
async function counterpartyCalls(c: Ctx, b: Biz) {
  const calls: { to: Address; data: Hex }[] = [];
  for (const o of LABELS.filter((x) => x !== b.label)) {
    const other = await resolveBusiness(c.client, c.d, c.biz[o].id).catch(() => undefined);
    if (!other || other.account === zeroAddress) continue;
    const allowed = await c.client.readContract({ address: c.d.contracts.BusinessRegistry, abi: businessRegistryAbi, functionName: "isAllowed", args: [b.id, c.biz[o].id] }).catch(() => false);
    if (!allowed) calls.push({ to: c.d.contracts.BusinessRegistry, data: encodeFunctionData({ abi: businessRegistryAbi, functionName: "setCounterparty", args: [b.id, c.biz[o].id, true] }) });
  }
  return calls;
}

async function grantCalls(c: Ctx, b: Biz) {
  const until = BigInt(Math.floor(Date.now() / 1000)) + GRANT_SECONDS;
  const calls: { to: Address; data: Hex }[] = [];
  const r = await resolveBusiness(c.client, c.d, b.id).catch(() => undefined);
  if (!r || r.account === zeroAddress) {
    calls.push({ to: c.d.contracts.BusinessRegistry, data: encodeFunctionData({ abi: businessRegistryAbi, functionName: "registerBusiness", args: [b.id, b.account, b.owner, keccak256(stringToHex(`profile:${b.label}`))] }) });
  }
  calls.push(...(await counterpartyCalls(c, b)));
  calls.push({ to: TUSD8, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [c.d.contracts.ClearingHouse, DAILY_CAP] }) });
  calls.push({ to: c.d.contracts.ClearingHouse, data: encodeFunctionData({ abi: clearingHouseAbi, functionName: "setPolicy", args: [b.id, PER_CAP, DAILY_CAP, until] }) });
  if (c.mode === "nett") {
    calls.push({ to: b.account, data: encodeFunctionData({ abi: nettAccountAbi, functionName: "setSessionKey", args: [c.agent.address, c.d.contracts.ClearingHouse, SETTLE_SELECTOR, PER_CAP, Number(until)] }) });
  }
  return calls;
}

/** Register the businesses, link them, set policies and grant the session key. No invoices. */
async function cmdSetup(log: RunLog) {
  const c = await context();
  log.data.mode = c.mode;
  log.data.businesses = c.biz;
  for (const l of LABELS) {
    const b = c.biz[l];
    if (c.mode === "nett") await ensureDeployed(c, log, b);
    await ensureGas(c, log, b.account);
    const { userOpHash, txHash } = await ownerOp(c, l, await grantCalls(c, b));
    log.add({ step: `setup ${l}`, result: `account ${b.account} registered, policy + session key set`, policy: policyText(), userOpHash, txHash });
  }
  // Second pass: link the businesses that registered before their partners existed.
  for (const l of LABELS) {
    const calls = await counterpartyCalls(c, c.biz[l]);
    if (!calls.length) continue;
    const { userOpHash, txHash } = await ownerOp(c, l, calls);
    log.add({ step: `link ${l}`, result: `${l} accepts invoices from the other ${calls.length} business(es)`, userOpHash, txHash });
  }
  const nw = c.biz.northwind.account;
  const { balance } = await tokenState(c.client, nw, c.d.contracts.ClearingHouse);
  if (balance < usd("0.40")) log.add({ step: "funds", result: `northwind account has ${fmt6(balance)} tUSD8; send it at least 0.40 before run` });
  return c;
}

/** Developer shortcut: setup plus three fresh demo invoices that form one cycle. */
async function cmdSeed(log: RunLog) {
  const c = await cmdSetup(log);
  log.data.invoiceIds = await seedInvoices(c, log, DEMO_INVOICES);
}

// ---------- import ----------
/** Register every good row of an accounting CSV export, co-signed by debtor and creditor. Bad rows are listed, never sent. */
async function cmdImport(log: RunLog) {
  const file = process.argv.slice(3).find((a) => !a.startsWith("--"));
  const dryRun = process.argv.includes("--dry-run");
  if (!file) throw new Error("usage: nett-agent import <file.csv> [--dry-run]");
  const { invoices, problems } = parseInvoiceCsv(readFileSync(resolve(process.env.INIT_CWD ?? process.cwd(), file), "utf8"), LABELS);
  log.data.file = file;
  for (const p of problems) log.add({ step: "row refused", result: `line ${p.line}${p.invoiceId ? ` (${p.invoiceId})` : ""}: ${p.message}` });
  log.add({ step: "check", result: `${invoices.length} invoice(s) ready, ${problems.length} refused` });
  if (dryRun || !invoices.length) {
    for (const i of invoices) log.add({ step: "would register", result: `${i.invoiceId}: ${i.debtor} owes ${i.creditor} ${i.amount} tUSD8, due ${i.dueDate}` });
    return;
  }
  const c = await context();
  log.data.mode = c.mode;
  const set: NewInvoice[] = invoices.map((i) => ({ debtor: i.debtor as Label, creditor: i.creditor as Label, amount: i.amount, dueUnix: i.dueUnix, ref: i.invoiceId }));
  // The nonce comes from the invoice reference, so the same row always yields the same invoice id.
  log.data.invoiceIds = await seedInvoices(c, log, set, (n) => BigInt(keccak256(stringToHex(`nett-import:${n.ref}`))));
  const now = Math.floor(Date.now() / 1000);
  const later = invoices.filter((i) => i.dueUnix > now).length;
  if (later) log.add({ step: "note", result: `${later} invoice(s) are not due yet; the agent settles them on a run after their due date` });
}

// ---------- run ----------
async function settlePlan(c: Ctx, log: RunLog, p: NetPlan, label = "settle"): Promise<boolean> {
  const payer = byId(c, p.payer) ?? { label: "payer" as Label, id: p.payer, owner: zeroAddress, account: (await resolveBusiness(c.client, c.d, p.payer)).account };
  const q = await quote(c.client, c.d, p.ids);
  if (q.netMovement !== p.netMovement || q.payer.toLowerCase() !== p.payer.toLowerCase()) {
    log.add({ step: "quote", result: "on-chain quote differs from the local plan; nothing sent", invoiceIds: p.ids.join(" ") });
    return false;
  }
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
  const pre = await preflight(c.client, c.d, { payerId: p.payer, payerAccount: payer.account, ids: p.ids, maxDebit: q.netMovement, deadline, debit: q.netMovement });
  log.add({ step: "simulate", result: pre.ok ? "ok: settle succeeds as the payer account" : pre.reason, invoiceIds: p.ids.join(" "), nets: netsText(c, p), policy: policyText() });
  if (!pre.ok) return false;
  const alreadyDone = async () => (await Promise.all(p.ids.map((id) => invoiceStatus(c.client, c.d, id)))).every((s) => s === "Settled");
  const data = encodeSettle(p.ids, q.netMovement, deadline);
  try {
    if (c.mode === "simple") {
      // SPEC fallback: the agent EOA calls settle; ClearingHouse enforces the grant (agent, cap, expiry, revoke).
      const txHash = await legacyTx(c, c.agent, c.d.contracts.ClearingHouse, data);
      log.add({ step: label, result: `moved ${fmt6(q.netMovement)} instead of ${fmt6(q.gross)} (${(p.savingsBps / 100).toFixed(1)}% less)`, invoiceIds: p.ids.join(" "), nets: netsText(c, p), txHash });
      return true;
    }
    await ensureGas(c, log, payer.account);
    const r = await sendCall({ client: c.client, account: await sessionAccount(c, payer), to: c.d.contracts.ClearingHouse, data, alreadyDone });
    log.add({
      step: label,
      result: r.success ? `moved ${fmt6(q.netMovement)} instead of ${fmt6(q.gross)} (${(p.savingsBps / 100).toFixed(1)}% less), gas ${r.actualGasUsed}` : "UserOp included but settle reverted",
      invoiceIds: p.ids.join(" "),
      nets: netsText(c, p),
      policy: policyText(),
      userOpHash: r.userOpHash,
      txHash: r.txHash,
    });
    return r.success;
  } catch (e) {
    const pe = plainError(e);
    log.add({ step: label, result: `rejected${pe.name ? ` (${pe.name})` : ""}: ${pe.text}`, invoiceIds: p.ids.join(" ") });
    return false;
  }
}

async function cmdRun(log: RunLog) {
  const c = await context();
  const open = await openInvoices(c.client, c.d);
  const plans = planSettlements(open);
  log.data.openInvoices = open.length;
  log.add({ step: "detect", result: `${open.length} open invoices, ${plans.length} cycle(s) worth settling` });
  for (const p of plans) {
    log.add({ step: "plan", result: `${p.cycle.map((x) => nameOf(c, x)).join(" -> ")}: ${fmt6(p.gross)} owed, ${fmt6(p.netMovement)} moves; ${nameOf(c, p.payer)} pays`, nets: netsText(c, p) });
    await settlePlan(c, log, p);
  }
}

// ---------- attack (T4) ----------
async function cmdAttack(log: RunLog) {
  const c = await context();
  const nw = c.biz.northwind;
  const watched = [nw.account, c.biz.printhouse.account, c.biz.cargoco.account];
  const before = await Promise.all(watched.map((a) => tokenState(c.client, a, c.d.contracts.ClearingHouse)));
  const attacker = "0x000000000000000000000000000000000000dEaD" as Address;
  const tries: { step: string; to: Address; data: Hex }[] = [
    { step: "attack: transfer", to: TUSD8, data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [attacker, usd("0.40")] }) },
    { step: "attack: cap 0.90", to: c.d.contracts.ClearingHouse, data: encodeSettle([keccak256(stringToHex("any"))], usd("0.90"), BigInt(Math.floor(Date.now() / 1000) + 600)) },
  ];
  for (const t of tries) {
    try {
      if (c.mode === "simple") {
        // Fallback mode: the agent EOA has no power over the account; ClearingHouse checks cap.
        await c.client.call({ account: c.agent, to: t.to === TUSD8 ? TUSD8 : t.to, data: t.data });
        log.add({ step: t.step, result: "NOT rejected (check the contracts)" });
      } else {
        const op = await signedSessionOp(c, nw, { to: t.to, data: t.data });
        const userOpHash = await op.send();
        log.add({ step: t.step, result: "NOT rejected at validation (check the contracts)", userOpHash });
      }
    } catch (e) {
      const pe = plainError(e);
      log.add({ step: t.step, result: `rejected${pe.name ? ` (${pe.name})` : ""}: ${pe.text}` });
    }
  }
  const after = await Promise.all(watched.map((a) => tokenState(c.client, a, c.d.contracts.ClearingHouse)));
  const same = before.every((b, i) => b.balance === after[i]!.balance);
  log.add({ step: "balances", result: same ? `unchanged (${after.map((a) => fmt6(a.balance)).join(" / ")})` : "CHANGED" });
}

// ---------- revoke (T5) ----------
/** Nonce key for the pre-signed op, so the owner's revoke (on the owner's own nonce lane) does not use up its nonce. */
const REPLAY_NONCE_KEY = 0x5e55n;

async function cmdRevoke(log: RunLog) {
  const c = await context();
  const nw = c.biz.northwind;
  const data = encodeSettle([keccak256(stringToHex("replay"))], usd("0.40"), BigInt(Math.floor(Date.now() / 1000) + 600));
  // 1. The agent signs a session op BEFORE the revoke and keeps it (in fallback mode the agent's grant lives in ClearingHouse).
  const presigned =
    c.mode === "nett"
      ? await signedSessionOp(c, nw, { to: c.d.contracts.ClearingHouse, data }, await entryPointNonce(c.client, nw.account, REPLAY_NONCE_KEY))
      : undefined;
  if (presigned) {
    const before = await presigned.check();
    const pe = before === undefined ? undefined : plainError(before);
    log.add({ step: "pre-sign", result: pe ? `signed op already refused before revoke${pe.name ? ` (${pe.name})` : ""}: ${pe.text}` : "agent signed a session op; account validation accepts it while the key is live" });
  }
  // 2. The owner revokes the session key.
  const target = c.mode === "nett" ? nw.account : c.d.contracts.ClearingHouse;
  const revokeData =
    c.mode === "nett"
      ? encodeFunctionData({ abi: nettAccountAbi, functionName: "revokeSessionKey", args: [c.agent.address] })
      : encodeFunctionData({ abi: clearingHouseAbi, functionName: "disablePolicy", args: [nw.id] });
  const { userOpHash, txHash } = await ownerOp(c, "northwind", [{ to: target, data: revokeData }]);
  log.add({ step: "revoke", result: `session key ${c.agent.address} revoked by the owner`, userOpHash, txHash });
  // 3. Replay the same signed op: the only thing that changed is the revoked key.
  try {
    if (presigned) {
      const userOpHash = await presigned.send();
      log.add({ step: "replay", result: "NOT rejected (check the contracts)", userOpHash });
    } else {
      await c.client.call({ account: c.agent, to: c.d.contracts.ClearingHouse, data });
      log.add({ step: "replay", result: "NOT rejected (check the contracts)" });
    }
  } catch (e) {
    const pe = plainError(e);
    log.add({ step: "replay", result: `rejected${pe.name ? ` (${pe.name})` : ""}: ${pe.text}` });
  }
  log.add({ step: "note", result: "run `nett-agent seed` again to re-grant the session key" });
}

// ---------- retry-demo (T6) ----------
async function cmdRetryDemo(log: RunLog) {
  const c = await context();
  const nw = c.biz.northwind;
  const ids = await seedInvoices(c, log, DEMO_INVOICES);
  const open = (await openInvoices(c.client, c.d)).filter((i) => ids.includes(i.id));
  const plan = planSettlements(open)[0];
  if (!plan) throw new Error("fresh demo invoices did not form a cycle");
  const want = plan.netMovement - usd("0.10");
  const { balance } = await tokenState(c.client, nw.account, c.d.contracts.ClearingHouse);
  const owner = ownerKey("northwind");
  if (balance > want) {
    // Park the surplus with the owner so the account is exactly 0.10 short.
    const r = await ownerOp(c, "northwind", [{ to: TUSD8, data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [owner.address, balance - want] }) }]);
    log.add({ step: "lower balance", result: `northwind account set to ${fmt6(want)} tUSD8`, ...r });
  }
  const first = await settlePlan(c, log, plan, "attempt 1");
  if (first) throw new Error("attempt 1 should have stopped on the low balance");
  await ensureGas(c, log, owner.address);
  const top = await legacyTx(c, owner, TUSD8, encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [nw.account, usd("0.10")] }));
  log.add({ step: "top-up", result: "owner sent 0.10 tUSD8 to the northwind account", txHash: top });
  await settlePlan(c, log, plan, "retry");
  // Second retry must be refused: the same invoices are already Settled, so nothing is paid twice.
  try {
    await settlePlan(c, log, plan, "retry again");
    log.add({ step: "retry again", result: "NOT refused (check the contracts)" });
  } catch (e) {
    const pe = plainError(e);
    if (pe.name !== "AlreadySettled" && !/already settled/i.test(pe.text)) throw e;
    log.add({ step: "retry again", result: `refused (AlreadySettled): ${pe.text}` });
  }
}

// ---------- status ----------
async function cmdStatus(log: RunLog) {
  const c = await context();
  log.data.mode = c.mode;
  for (const b of Object.values(c.biz)) {
    const [{ balance, allowance }, gas, reg] = await Promise.all([
      tokenState(c.client, b.account, c.d.contracts.ClearingHouse),
      c.client.getBalance({ address: b.account }),
      resolveBusiness(c.client, c.d, b.id).catch(() => undefined),
    ]);
    log.add({ step: b.label, result: `account ${b.account} ${reg?.active ? "registered" : "not registered"}; ${fmt6(balance)} tUSD8, allowance ${fmt6(allowance)}, gas ${Number(gas) / 1e18} tQDAY` });
  }
  const open = await openInvoices(c.client, c.d);
  log.add({ step: "open invoices", result: `${open.length}; ${planSettlements(open).length} cycle(s) worth settling` });
  log.add({ step: "agent", result: `${c.agent.address}, gas ${Number(await c.client.getBalance({ address: c.agent.address })) / 1e18} tQDAY` });
}

const COMMANDS: Record<string, (l: RunLog) => Promise<unknown>> = {
  setup: cmdSetup,
  import: cmdImport,
  seed: cmdSeed,
  run: cmdRun,
  attack: cmdAttack,
  revoke: cmdRevoke,
  "retry-demo": cmdRetryDemo,
  status: cmdStatus,
};

async function main() {
  const cmd = process.argv[2] ?? "";
  const fn = COMMANDS[cmd];
  if (!fn) {
    console.log("usage: nett-agent setup|import <file.csv> [--dry-run]|seed|run|attack|revoke|retry-demo|status");
    process.exit(cmd ? 2 : 0);
  }
  const log = new RunLog(cmd);
  console.log(`nett-agent ${cmd} (chain ${chain.id})`);
  try {
    await fn(log);
  } catch (e) {
    const pe = plainError(e);
    log.add({ step: "error", result: pe.text });
    // Raw bundler/node reason (e.g. AA23, AA22) for debugging; viem's details never carry keys.
    const details = (e as { details?: string })?.details;
    if (!pe.name && details) log.add({ step: "detail", result: details.slice(0, 400) });
    process.exitCode = 1;
  } finally {
    if (log.rows.length) log.save();
  }
}

void main();
