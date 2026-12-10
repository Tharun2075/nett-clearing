/**
 * Pure netting planner (no chain, no LLM). Own small code: the graph has a handful of
 * businesses and cycles are capped at 4 nodes, so a plain DFS is enough (no library needed).
 * Memo / free text on invoices is never read here: decisions use only debtor, creditor, amount, ids.
 */
import type { Hex } from "viem";

export interface OpenInvoice {
  id: Hex;
  debtor: Hex; // business id (bytes32)
  creditor: Hex;
  amount: bigint; // tUSD8 base units (6 dec)
  dueDate?: bigint;
  /** Untrusted display text. Never used for any decision. */
  memo?: string;
}

export interface NetPlan {
  ids: Hex[];
  cycle: Hex[]; // businesses in cycle order
  parties: Hex[];
  nets: Map<Hex, bigint>; // + receives, - pays
  gross: bigint;
  netMovement: bigint;
  payer: Hex;
  savingsBps: number; // 1 - netMovement/gross, basis points
}

export const MAX_CYCLE = 4;
export const MAX_INVOICES = 8; // ClearingHouse TooManyInvoices limit
export const MIN_SAVINGS_BPS = 3000; // 30%

/** Net position per business: creditor +amount, debtor -amount. Sum is always 0. */
export function computeNets(invoices: readonly OpenInvoice[]): Map<Hex, bigint> {
  const nets = new Map<Hex, bigint>();
  for (const inv of invoices) {
    nets.set(inv.debtor, (nets.get(inv.debtor) ?? 0n) - inv.amount);
    nets.set(inv.creditor, (nets.get(inv.creditor) ?? 0n) + inv.amount);
  }
  return nets;
}

/** Simple directed cycles (debtor -> creditor) of length 2..maxLen, each reported once (rotation starting at its smallest node). */
export function findCycles(invoices: readonly OpenInvoice[], maxLen = MAX_CYCLE): Hex[][] {
  const adj = new Map<Hex, Set<Hex>>();
  for (const inv of invoices) {
    if (inv.debtor === inv.creditor || inv.amount <= 0n) continue;
    if (!adj.has(inv.debtor)) adj.set(inv.debtor, new Set());
    adj.get(inv.debtor)!.add(inv.creditor);
  }
  const nodes = [...adj.keys()].sort();
  const out: Hex[][] = [];
  for (const start of nodes) {
    const path: Hex[] = [start];
    const walk = (at: Hex) => {
      for (const next of adj.get(at) ?? []) {
        if (next === start && path.length >= 2) out.push([...path]);
        // only visit nodes "after" start so each cycle is found once, from its smallest node
        else if (next > start && !path.includes(next) && path.length < maxLen) {
          path.push(next);
          walk(next);
          path.pop();
        }
      }
    };
    walk(start);
  }
  return out;
}

/** Build a plan for one cycle: all open invoices on the cycle's edges, oldest first, capped at MAX_INVOICES. */
export function planForCycle(invoices: readonly OpenInvoice[], cycle: readonly Hex[]): NetPlan | null {
  const edges = new Set(cycle.map((b, i) => `${b}>${cycle[(i + 1) % cycle.length]}`));
  const chosen = invoices.filter((inv) => edges.has(`${inv.debtor}>${inv.creditor}`) && inv.amount > 0n).slice(0, MAX_INVOICES);
  if (chosen.length === 0) return null;
  const nets = computeNets(chosen);
  const payers = [...nets].filter(([, n]) => n < 0n);
  if (payers.length !== 1) return null; // ClearingHouse requires exactly one net payer
  const gross = chosen.reduce((s, i) => s + i.amount, 0n);
  const netMovement = -payers[0]![1];
  return {
    ids: chosen.map((i) => i.id),
    cycle: [...cycle],
    parties: [...nets.keys()],
    nets,
    gross,
    netMovement,
    payer: payers[0]![0],
    savingsBps: gross === 0n ? 0 : Number(((gross - netMovement) * 10_000n) / gross),
  };
}

/** All worthwhile plans (one net payer, savings >= minBps), best saving first, no invoice used twice. */
export function planSettlements(invoices: readonly OpenInvoice[], minBps = MIN_SAVINGS_BPS): NetPlan[] {
  const candidates = findCycles(invoices)
    .map((c) => planForCycle(invoices, c))
    .filter((p): p is NetPlan => !!p && p.savingsBps >= minBps)
    .sort((a, b) => (b.gross - b.netMovement > a.gross - a.netMovement ? 1 : b.gross - b.netMovement < a.gross - a.netMovement ? -1 : 0));
  const used = new Set<Hex>();
  const picked: NetPlan[] = [];
  for (const p of candidates) {
    if (p.ids.some((id) => used.has(id))) continue;
    p.ids.forEach((id) => used.add(id));
    picked.push(p);
  }
  return picked;
}

export const fmt6 = (v: bigint): string => {
  const neg = v < 0n;
  const a = neg ? -v : v;
  return `${neg ? "-" : ""}${a / 1_000_000n}.${(a % 1_000_000n).toString().padStart(6, "0").replace(/0{1,4}$/, "")}`;
};
