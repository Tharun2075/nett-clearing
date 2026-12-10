/**
 * Nett data layer: the ONLY place the UI gets data from.
 *
 *  1. parseDeployment / parseRun turn ../deployments/aevum.json and ../runs/<ts>/receipt.json into the
 *     view model below (tolerant of key spelling; amounts may be "0.40" decimals or "400000" base units).
 *  2. When those files are missing, src/lib/fixture.json (DEMO data, fake hashes) is used.
 *  3. liveRead() reads real chain state with viem over HTTP polling (no websocket).
 *
 * The file loader (node:fs) lives in nett-load.ts so this module stays browser-safe.
 */
import { createPublicClient, defineChain, formatUnits, http, parseAbi, type Address, type Hex } from "viem";
import fixture from "./fixture.json";

export const CHAIN_ID = 44005;
export const RPC_URL = "https://rpc-test.qday.info";
export const EXPLORER = "https://explorer-test.qday.info";
export const DECIMALS = 6;

export const chain = defineChain({
  id: CHAIN_ID,
  name: "QDay Aevum Testnet",
  nativeCurrency: { name: "Test QDAY", symbol: "tQDAY", decimals: 18 },
  rpcUrls: { default: { http: [RPC_URL] } },
  blockExplorers: { default: { name: "Aevum Explorer", url: EXPLORER } },
});

export interface Business { key: string; name: string; id: string; account: string }
export interface Invoice { id: string; debtor: string; creditor: string; amount: number; memo?: string }
export interface Policy { business: string; target: string; perSettlementCap: number; dailyCap: number; validUntil: number; sessionKey?: string; revoked?: boolean }
export interface Step { at?: string; ok?: boolean }
export interface Attack { name: string; attempt: string; result: string; txHash?: string }
export interface Run {
  cycleId?: string;
  invoices: Invoice[];
  gross: number;
  netMovement: number;
  nets: Record<string, number>;
  userOpHash?: string;
  txHash?: string;
  steps: Partial<Record<StepKey, Step>>;
  attacks: Attack[];
  balancesBefore: Record<string, number>;
  balancesAfter: Record<string, number>;
  auditCsv?: string;
}
export interface NettData {
  demo: boolean;
  contracts: Record<string, string>;
  businesses: Business[];
  policy: Policy;
  run: Run;
  deployBlock: number;
}

export const STEP_KEYS = ["detected", "simulated", "sent", "included", "settled"] as const;
export type StepKey = (typeof STEP_KEYS)[number];
export const STEP_LABEL: Record<StepKey, { title: string; plain: string }> = {
  detected: { title: "Detected", plain: "The agent saw three registered invoices that form a circle." },
  simulated: { title: "Simulated", plain: "It dry-ran the payment first: balance, allowance and policy all passed." },
  sent: { title: "UserOp sent", plain: "A signed order went to the bundler." },
  included: { title: "Included", plain: "The chain accepted it into a block." },
  settled: { title: "Settled", plain: "Three invoices closed in one transaction." },
};

/* ---------- amounts ---------- */
/** "0.40" -> 0.4; "400000" (base units) -> 0.4; numbers pass through as already-decimal. */
export function toAmount(v: unknown): number {
  if (typeof v === "number") return v;
  if (typeof v === "bigint") return Number(formatUnits(v, DECIMALS));
  if (typeof v === "string" && v.trim() !== "") {
    const s = v.trim();
    if (/^-?\d+$/.test(s) && Math.abs(Number(s)) >= 10_000) return Number(s) / 10 ** DECIMALS;
    const n = Number(s);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}
export const fmt = (n: number, signed = false) => {
  const s = Math.abs(n).toFixed(2);
  return signed ? (n < 0 ? "−" : n > 0 ? "+" : "") + s : n < 0 ? "−" + s : s;
};
export const savedPct = (r: Pick<Run, "gross" | "netMovement">) =>
  r.gross > 0 ? Math.round((1 - r.netMovement / r.gross) * 100) : 0;

export const isHash = (v?: string): v is string => !!v && /^0x[0-9a-fA-F]{64}$/.test(v);
export const txUrl = (hash: string) => `${EXPLORER}/tx/${hash}`;
export const addrUrl = (a: string) => `${EXPLORER}/address/${a}`;
export const short = (h?: string) => (h && h.length > 14 ? `${h.slice(0, 8)}…${h.slice(-6)}` : (h ?? ""));

/* ---------- parsing (tolerant) ---------- */
type J = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const pick = (o: J | undefined, ...keys: string[]) => {
  if (!o) return undefined;
  for (const k of keys) {
    const hit = Object.keys(o).find((x) => x.toLowerCase() === k.toLowerCase());
    if (hit !== undefined && o[hit] !== undefined && o[hit] !== null) return o[hit];
  }
  return undefined;
};
const asRecord = (v: unknown): J => (v && typeof v === "object" ? (v as J) : {});

function parseBusinesses(v: unknown): Business[] {
  const arr: J[] = Array.isArray(v) ? v : Object.entries(asRecord(v)).map(([k, x]) => (typeof x === "string" ? { key: k, account: x } : { key: k, ...asRecord(x) }));
  return arr.map((b) => {
    const key = String(pick(b, "key", "slug") ?? pick(b, "name") ?? "").toLowerCase();
    const name = String(pick(b, "name") ?? key.replace(/^./, (c) => c.toUpperCase()));
    return { key, name, id: String(pick(b, "id", "businessId") ?? ""), account: String(pick(b, "account", "address", "wallet") ?? "") };
  });
}

function parseNets(v: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, x] of Object.entries(asRecord(v))) out[k.toLowerCase()] = toAmount(x);
  return out;
}

export function parseRun(raw: J, bizKeys: string[] = []): Run {
  const inv: Invoice[] = (pick(raw, "invoices") ?? []).map((i: J) => ({
    id: String(pick(i, "id", "invoiceId") ?? ""),
    debtor: String(pick(i, "debtor") ?? "").toLowerCase(),
    creditor: String(pick(i, "creditor") ?? "").toLowerCase(),
    amount: toAmount(pick(i, "amount")),
    memo: pick(i, "memo") as string | undefined,
  }));
  const nets = parseNets(pick(raw, "nets"));
  const gross = toAmount(pick(raw, "gross")) || inv.reduce((s, i) => s + i.amount, 0);
  const netMovement = toAmount(pick(raw, "netMovement")) || Object.values(nets).filter((n) => n > 0).reduce((s, n) => s + n, 0);
  void bizKeys;
  const stepsIn = asRecord(pick(raw, "steps"));
  const steps: Run["steps"] = {};
  for (const k of STEP_KEYS) {
    const s = pick(stepsIn, k);
    if (s !== undefined) steps[k] = typeof s === "string" ? { at: s, ok: true } : { at: pick(s, "at", "time", "ts"), ok: pick(s, "ok") ?? true };
  }
  const attacks: Attack[] = (pick(raw, "attacks") ?? []).map((a: J) => ({
    name: String(pick(a, "name", "error") ?? ""),
    attempt: String(pick(a, "attempt", "description") ?? ""),
    result: String(pick(a, "result", "note") ?? "Refused before any money moved"),
    txHash: pick(a, "txHash", "hash"),
  }));
  return {
    cycleId: pick(raw, "cycleId"),
    invoices: inv,
    gross,
    netMovement,
    nets,
    userOpHash: pick(raw, "userOpHash"),
    txHash: pick(raw, "txHash", "transactionHash"),
    steps,
    attacks,
    balancesBefore: parseNets(pick(raw, "balancesBefore")),
    balancesAfter: parseNets(pick(raw, "balancesAfter")),
    auditCsv: pick(raw, "auditCsv"),
  };
}

export function parseDeployment(raw: J, run: Run | undefined): NettData {
  const contractsIn = asRecord(pick(raw, "contracts", "addresses"));
  const contracts: Record<string, string> = {};
  for (const [k, v] of Object.entries(contractsIn)) contracts[k] = typeof v === "string" ? v : String(pick(asRecord(v), "address") ?? "");
  const s = asRecord(pick(raw, "session", "policy"));
  const policy: Policy = {
    business: String(pick(s, "business") ?? "northwind").toLowerCase(),
    target: String(pick(s, "target") ?? "ClearingHouse.settle"),
    perSettlementCap: toAmount(pick(s, "perSettlementCap", "maxDebit", "cap") ?? "0.50"),
    dailyCap: toAmount(pick(s, "dailyCap") ?? "1.00"),
    validUntil: Number(pick(s, "validUntil", "expiry") ?? 0),
    sessionKey: pick(s, "key", "sessionKey", "agent"),
    revoked: !!pick(s, "revoked"),
  };
  return {
    demo: false,
    contracts,
    businesses: parseBusinesses(pick(raw, "businesses", "wallets")),
    policy,
    run: run ?? parseRun(fixture.run),
    deployBlock: Number(pick(raw, "deployBlock") ?? 0),
  };
}

export function fixtureData(): NettData {
  const d = parseDeployment(fixture.deployment, parseRun(fixture.run));
  return { ...d, demo: true };
}

/* ---------- live reads (HTTP polling only) ---------- */
export const publicClient = createPublicClient({ chain, transport: http(RPC_URL) });

const erc20 = parseAbi(["function balanceOf(address) view returns (uint256)"]);
export const nettAbi = parseAbi([
  "function revokeSessionKey(address key)",
  "function setSessionKey(address key, address target, bytes4 selector, uint128 maxDebit, uint48 validUntil)",
  "function setPolicy(bytes32 business, uint128 perCap, uint128 dailyCap, uint64 validUntil)",
  "function disablePolicy(bytes32 business)",
  "function sessionOf(address key) view returns ((address target, bytes4 selector, uint128 maxDebit, uint48 validUntil, bool revoked))",
]);
const houseAbi = parseAbi([
  "function policyOf(bytes32 business) view returns ((bool enabled, uint128 perSettlementCap, uint128 dailyCap, uint64 validUntil, uint128 spentToday, uint64 dayStart))",
]);

/** The agent's permission as the chain holds it right now (NettAccount.sessionOf + ClearingHouse.policyOf). */
export interface LivePolicy {
  revoked: boolean;
  /** Session key expiry, unix seconds (0 = key was never set). */
  validUntil: number;
  maxDebit: number;
  /** Only when the ClearingHouse policy read worked. */
  dailyCap?: number;
  spentToday?: number;
}

export interface Live {
  at: number;
  block?: bigint;
  balances: Record<string, number>;
  txIncluded?: boolean;
  txBlock?: bigint;
  /** undefined when the session read failed: the page then falls back to the recorded policy. */
  policy?: LivePolicy;
  /** Chain time of the latest block, unix seconds. */
  chainTime?: number;
  error?: string;
}

async function readPolicy(d: NettData, chainTime: number): Promise<LivePolicy | undefined> {
  const biz = d.businesses.find((b) => b.key === d.policy.business);
  const key = d.policy.sessionKey as Address | undefined;
  if (!biz || !key) return undefined;
  const sess = await publicClient.readContract({ address: biz.account as Address, abi: nettAbi, functionName: "sessionOf", args: [key] });
  const out: LivePolicy = { revoked: sess.revoked, validUntil: Number(sess.validUntil), maxDebit: Number(formatUnits(sess.maxDebit, DECIMALS)) };
  const house = (d.contracts.clearingHouse ?? d.contracts.ClearingHouse) as Address | undefined;
  if (house && biz.id) {
    const p = await publicClient.readContract({ address: house, abi: houseAbi, functionName: "policyOf", args: [biz.id as Hex] }).catch(() => null);
    if (p) {
      out.dailyCap = Number(formatUnits(p.dailyCap, DECIMALS));
      // The contract resets the counter when the UTC day changes.
      const today = chainTime - (chainTime % 86400);
      out.spentToday = Number(p.dayStart) === today ? Number(formatUnits(p.spentToday, DECIMALS)) : 0;
    }
  }
  return out;
}

/** One poll: latest block, tUSD8 balances of every business account, and whether the settle tx is mined. */
export async function liveRead(d: NettData): Promise<Live> {
  const live: Live = { at: Date.now(), balances: {} };
  try {
    const blk = await publicClient.getBlock();
    live.block = blk.number;
    live.chainTime = Number(blk.timestamp);
    const token = (d.contracts.token ?? d.contracts.tUSD8) as Address | undefined;
    if (token) {
      await Promise.all(
        d.businesses.map(async (b) => {
          const v = await publicClient.readContract({ address: token, abi: erc20, functionName: "balanceOf", args: [b.account as Address] });
          live.balances[b.key] = Number(formatUnits(v, DECIMALS));
        }),
      );
    }
    live.policy = await readPolicy(d, live.chainTime).catch(() => undefined);
    if (isHash(d.run.txHash)) {
      const r = await publicClient.getTransactionReceipt({ hash: d.run.txHash as Hex }).catch(() => null);
      live.txIncluded = !!r && r.status === "success";
      live.txBlock = r?.blockNumber;
    }
  } catch (e) {
    live.error = e instanceof Error ? e.message : String(e);
  }
  return live;
}

/* ---------- audit CSV ---------- */
export function buildCsv(d: NettData): string {
  if (d.run.auditCsv) return d.run.auditCsv;
  const nm = (k: string) => d.businesses.find((b) => b.key === k)?.name ?? k;
  const rows = [["row", "item", "from", "to", "amount_tUSD8", "reference", "status"]];
  for (const i of d.run.invoices) rows.push(["invoice", i.id, nm(i.debtor), nm(i.creditor), i.amount.toFixed(2), i.memo ?? "", "settled"]);
  for (const [k, n] of Object.entries(d.run.nets)) rows.push(["net", nm(k), "", "", n.toFixed(2), "", ""]);
  rows.push(["cycle", d.run.cycleId ?? "", "", "", d.run.netMovement.toFixed(2), `gross ${d.run.gross.toFixed(2)}`, "settled"]);
  rows.push(["userop", d.run.userOpHash ?? "", "", "", "", "", d.demo ? "DEMO" : "sent"]);
  rows.push(["tx", d.run.txHash ?? "", "", "", "", d.run.txHash && !d.demo ? txUrl(d.run.txHash) : "", d.demo ? "DEMO" : "included"]);
  for (const a of d.run.attacks) rows.push(["refused", a.name, "", "", "0.00", a.attempt, a.result]);
  return rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n") + "\n";
}

/* ---------- plain-language errors (every SPEC custom error) ---------- */
export const ERRORS: Record<string, string> = {
  NotPayer: "Only the one business that pays the net amount can start this settlement.",
  WrongPayerCount: "These invoices do not have exactly one net payer, so Nett will not settle them.",
  CapExceeded: "The payment is larger than the limit you set for the agent. Nothing moved.",
  DailyCapExceeded: "The agent has reached today's spending limit. Nothing moved.",
  PolicyDisabled: "The agent's permission is switched off. Nothing moved.",
  PolicyExpired: "The agent's permission has run out. Renew it to continue.",
  NotAllowedCounterparty: "One of the businesses is not on the allowed list of the paying account.",
  AlreadySettled: "These invoices were already settled. Nothing was paid twice.",
  NotDue: "One of the invoices is not due yet.",
  DeadlinePassed: "The order arrived after its deadline, so it was dropped.",
  TooManyInvoices: "A single settlement covers at most 8 invoices.",
  WrongTarget: "The agent tried to call something other than ClearingHouse.settle. It is not allowed to.",
  WrongSelector: "The agent tried a function that is not settle. It is not allowed to.",
  SessionRevoked: "The agent's permission was revoked by its owner. Its old orders no longer work.",
  SessionExpired: "The agent's permission has expired.",
};
export function explainError(e: unknown): string {
  const msg = e instanceof Error ? `${e.name} ${e.message} ${(e as { shortMessage?: string }).shortMessage ?? ""}` : String(e);
  for (const [k, v] of Object.entries(ERRORS)) if (msg.includes(k)) return v;
  if (/user rejected|denied|cancel/i.test(msg)) return "You cancelled the request in your wallet. Nothing was sent.";
  if (/insufficient funds/i.test(msg)) return "Not enough tQDAY in this wallet to pay gas.";
  return "Something went wrong. Nothing was changed; try again.";
}
