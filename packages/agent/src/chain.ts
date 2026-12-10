/**
 * Chain reads for the agent: chunked InvoiceRegistered polling (reuses @aevum-kit/aevum getLogsChunked),
 * quote(), eth_call simulation of settle as the payer account, balance/allowance/policy checks,
 * and plain-language messages for every SPEC custom error.
 */
import { getLogsChunked, normalizeLogs, type KeyedLog, type NormalizedLogs } from "@aevum-kit/aevum";
import {
  BaseError,
  ContractFunctionRevertedError,
  decodeErrorResult,
  encodeFunctionData,
  erc20Abi,
  getAbiItem,
  type Address,
  type Hex,
} from "viem";
import { businessRegistryAbi, clearingHouseAbi, invoiceBookAbi, nettErrorsAbi, INVOICE_STATUS } from "./abi";
import { TUSD8, type Client, type Deployments } from "./config";
import { fmt6, type OpenInvoice } from "./netting";

export const ERROR_TEXT: Record<string, string> = {
  NotPayer: "Only the business that owes money in this cycle can settle it.",
  WrongPayerCount: "This set of invoices does not have exactly one net payer, so it cannot be settled in one step.",
  CapExceeded: "The amount is above the spending cap set for the agent. Nothing was sent.",
  DailyCapExceeded: "Today's spending limit for the agent is used up. Nothing was sent.",
  PolicyDisabled: "Automatic settlement is switched off for this business.",
  PolicyExpired: "The agent's permission has expired. The owner must renew it.",
  NotAllowedCounterparty: "One of the receivers is not on this business's approved list.",
  AlreadySettled: "These invoices were already settled. Nothing was sent again.",
  NotDue: "At least one invoice is not due yet.",
  DeadlinePassed: "The settlement deadline passed before it reached the chain. Nothing was sent.",
  TooManyInvoices: "Too many invoices in one settlement (8 at most).",
  WrongTarget: "The agent key may only call ClearingHouse.settle. This call was blocked.",
  WrongSelector: "The agent key may only call settle. This call was blocked.",
  SessionRevoked: "The agent key was revoked by the owner. It can no longer act.",
  SessionExpired: "The agent key's permission has expired.",
  UnknownSession: "This key was never given permission on the account.",
  ValueNotAllowed: "The agent key may not send native coins. This call was blocked.",
  UnknownInvoice: "One of the invoices is not registered.",
  DuplicateInvoice: "The same invoice appears twice.",
  EmptyCycle: "No invoices were given.",
  NotBusinessAccount: "Only the business's own account can do this.",
};

/** Find a known custom error name anywhere in a viem/bundler error (revert data or message text). */
export function errorName(e: unknown): string | undefined {
  if (e instanceof BaseError) {
    const r = e.walk((x) => x instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null;
    if (r?.data?.errorName) return r.data.errorName;
  }
  const text = [(e as { details?: string })?.details, (e as { message?: string })?.message, String(e)].join(" ");
  for (const m of text.matchAll(/0x[0-9a-fA-F]{8}(?:[0-9a-fA-F]{2})*/g)) {
    try {
      return decodeErrorResult({ abi: nettErrorsAbi, data: m[0] as Hex }).errorName;
    } catch {
      /* not one of ours */
    }
  }
  const named = Object.keys(ERROR_TEXT).find((n) => new RegExp(`\\b${n}\\b`).test(text));
  // The session expiry is packed into validationData, so the EntryPoint rejects with AA22.
  return named ?? (/\bAA22\b/.test(text) ? "SessionExpired" : undefined);
}

export function plainError(e: unknown): { name?: string; text: string } {
  const name = errorName(e);
  if (name) return { name, text: ERROR_TEXT[name] ?? name };
  return { text: (e as { shortMessage?: string })?.shortMessage ?? (e as Error)?.message ?? String(e) };
}

export const encodeSettle = (ids: readonly Hex[], maxDebit: bigint, deadline: bigint): Hex =>
  encodeFunctionData({ abi: clearingHouseAbi, functionName: "settle", args: [ids as Hex[], maxDebit, deadline] });

export type InvoiceLog = KeyedLog & { args: { id: Hex; debtor: Hex; creditor: Hex; amount: bigint } };

/**
 * Watcher boundary for InvoiceRegistered logs: each log is ingested once by `transactionHash:logIndex`
 * (pass the same `seen` set across polls), and zero-value records are refused here, before the planner.
 * The contracts still revert ZeroAmount and the planner still skips amount <= 0; this is the first of three checks.
 */
export const normalizeInvoiceLogs = (logs: readonly InvoiceLog[], seen?: Set<string>): NormalizedLogs<InvoiceLog> =>
  normalizeLogs(logs, { amountOf: (l) => l.args.amount, seen });

/** All invoices registered since fromBlock that are still Registered and already due (chunked, <=1000 blocks per request). */
export async function openInvoices(client: Client, d: Deployments, fromBlock?: bigint, seen?: Set<string>): Promise<OpenInvoice[]> {
  const event = getAbiItem({ abi: invoiceBookAbi, name: "InvoiceRegistered" });
  const raw = await getLogsChunked(client, {
    address: d.contracts.InvoiceBook,
    event: event as never,
    fromBlock: fromBlock ?? BigInt(d.deployBlock),
  });
  const { logs } = normalizeInvoiceLogs(raw as unknown as InvoiceLog[], seen);
  const out: OpenInvoice[] = [];
  const now = BigInt(Math.floor(Date.now() / 1000));
  for (const l of logs) {
    const { id, debtor, creditor, amount } = l.args;
    const st = await invoiceStatus(client, d, id);
    if (st !== "Registered") continue;
    // ClearingHouse reverts NotDue for the whole batch, so invoices not due yet wait for a later run.
    const inv = (await client.readContract({ address: d.contracts.InvoiceBook, abi: invoiceBookAbi, functionName: "getInvoice", args: [id] })) as { dueDate: bigint };
    if (inv.dueDate <= now) out.push({ id, debtor, creditor, amount });
  }
  return out;
}

export async function invoiceStatus(client: Client, d: Deployments, id: Hex): Promise<(typeof INVOICE_STATUS)[number]> {
  const s = (await client.readContract({ address: d.contracts.InvoiceBook, abi: invoiceBookAbi, functionName: "status", args: [id] })) as number;
  return INVOICE_STATUS[s] ?? "None";
}

export async function resolveBusiness(client: Client, d: Deployments, id: Hex) {
  const [account, signer, profileHash, active] = (await client.readContract({
    address: d.contracts.BusinessRegistry,
    abi: businessRegistryAbi,
    functionName: "resolve",
    args: [id],
  })) as [Address, Address, Hex, boolean];
  return { account, signer, profileHash, active };
}

export interface Quote {
  parties: Hex[];
  nets: bigint[];
  gross: bigint;
  netMovement: bigint;
  payer: Hex;
}

export async function quote(client: Client, d: Deployments, ids: readonly Hex[]): Promise<Quote> {
  const [parties, nets, gross, netMovement, payer] = (await client.readContract({
    address: d.contracts.ClearingHouse,
    abi: clearingHouseAbi,
    functionName: "quote",
    args: [ids as Hex[]],
  })) as [Hex[], bigint[], bigint, bigint, Hex];
  return { parties: [...parties], nets: [...nets], gross, netMovement, payer };
}

export async function policy(client: Client, d: Deployments, business: Hex) {
  const r = (await client.readContract({
    address: d.contracts.ClearingHouse,
    abi: clearingHouseAbi,
    functionName: "policyOf",
    args: [business],
  })) as { enabled: boolean; perSettlementCap: bigint; dailyCap: bigint; validUntil: bigint; spentToday: bigint; dayStart: bigint };
  return r;
}

export async function tokenState(client: Client, owner: Address, spender: Address) {
  const [balance, allowance] = await Promise.all([
    client.readContract({ address: TUSD8, abi: erc20Abi, functionName: "balanceOf", args: [owner] }),
    client.readContract({ address: TUSD8, abi: erc20Abi, functionName: "allowance", args: [owner, spender] }),
  ]);
  return { balance, allowance };
}

export type Check = { ok: true } | { ok: false; reason: string; name?: string; shortBy?: bigint };

/**
 * Pre-flight before any UserOp: balance, allowance, policy (enabled, expiry, per-cap, daily cap),
 * then eth_call settle as the payer account. Returns a plain-language reason; nothing is sent here.
 */
export async function preflight(
  client: Client,
  d: Deployments,
  a: { payerId: Hex; payerAccount: Address; ids: readonly Hex[]; maxDebit: bigint; deadline: bigint; debit: bigint },
): Promise<Check> {
  const { balance, allowance } = await tokenState(client, a.payerAccount, d.contracts.ClearingHouse);
  if (balance < a.debit) return { ok: false, shortBy: a.debit - balance, reason: `needs ${fmt6(a.debit - balance)} more tUSD8, nothing sent` };
  if (allowance < a.debit) return { ok: false, reason: `ClearingHouse may spend only ${fmt6(allowance)} tUSD8 of this account; needs ${fmt6(a.debit)}. Nothing sent.` };
  try {
    const p = await policy(client, d, a.payerId);
    const now = BigInt(Math.floor(Date.now() / 1000));
    if (!p.enabled) return { ok: false, name: "PolicyDisabled", reason: ERROR_TEXT.PolicyDisabled! };
    if (p.validUntil !== 0n && p.validUntil < now) return { ok: false, name: "PolicyExpired", reason: ERROR_TEXT.PolicyExpired! };
    if (a.maxDebit > p.perSettlementCap) return { ok: false, name: "CapExceeded", reason: ERROR_TEXT.CapExceeded! };
  } catch {
    /* policy read failed; the eth_call below still enforces it */
  }
  try {
    await client.call({ account: a.payerAccount, to: d.contracts.ClearingHouse, data: encodeSettle(a.ids, a.maxDebit, a.deadline) });
    return { ok: true };
  } catch (e) {
    const pe = plainError(e);
    return { ok: false, name: pe.name, reason: pe.text };
  }
}
