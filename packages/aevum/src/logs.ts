import type { AbiEvent, Address, GetLogsReturnType, PublicClient } from "viem";
import { MAX_LOG_RANGE } from "./chain";

export interface ChunkedLogsArgs<E extends AbiEvent> {
  address: Address;
  event: E;
  args?: Record<string, unknown>;
  fromBlock: bigint;
  toBlock?: bigint;
  /** Blocks per request. Aevum rejects more than 1,000. */
  step?: bigint;
  /** Called after each chunk; handy for a progress bar. */
  onProgress?: (done: bigint, total: bigint) => void;
}

/** The fields of a log that identify it on chain. Pending logs carry null here. */
export interface KeyedLog {
  transactionHash: string | null;
  logIndex: number | null;
  removed?: boolean;
}

/** Unique id of one log: `transactionHash:logIndex`, or null for a pending log that has neither yet. */
export const logKey = (l: KeyedLog): string | null =>
  l.transactionHash == null || l.logIndex == null ? null : `${l.transactionHash.toLowerCase()}:${l.logIndex}`;

export interface NormalizeOptions<L> {
  /** The value a record carries (e.g. a transfer or invoice amount). Records where it is <= 0 are dropped. */
  amountOf?: (l: L) => bigint;
  /** Keys already processed by an earlier poll; updated in place, so a log seen once is never handed out again. */
  seen?: Set<string>;
}

export interface NormalizedLogs<L> {
  logs: L[];
  dropped: { duplicate: number; zeroValue: number; unkeyed: number; removed: number };
}

/**
 * Watcher boundary: keep each log once by `transactionHash:logIndex`, drop zero-value records,
 * pending logs without a key, and logs a reorg marked `removed`. Order of first sight is kept.
 */
export function normalizeLogs<L extends KeyedLog>(logs: readonly L[], { amountOf, seen = new Set() }: NormalizeOptions<L> = {}): NormalizedLogs<L> {
  const out: L[] = [];
  const dropped = { duplicate: 0, zeroValue: 0, unkeyed: 0, removed: 0 };
  for (const l of logs) {
    if (l.removed) { dropped.removed++; continue; }
    const key = logKey(l);
    if (key === null) { dropped.unkeyed++; continue; }
    if (seen.has(key)) { dropped.duplicate++; continue; }
    seen.add(key);
    if (amountOf && amountOf(l) <= 0n) { dropped.zeroValue++; continue; }
    out.push(l);
  }
  return { logs: out, dropped };
}

/**
 * eth_getLogs over any range, split into ≤1,000-block requests (Aevum's limit).
 * Requests run one after another to stay friendly with the public RPC.
 * A log returned twice (overlapping chunks, a flaky RPC) is kept once, keyed by `transactionHash:logIndex`.
 */
export async function getLogsChunked<E extends AbiEvent>(
  client: PublicClient,
  { address, event, args, fromBlock, toBlock, step = MAX_LOG_RANGE, onProgress }: ChunkedLogsArgs<E>,
): Promise<GetLogsReturnType<E>> {
  if (step < 1n || step > MAX_LOG_RANGE) throw new Error(`step must be between 1 and ${MAX_LOG_RANGE}`);
  const end = toBlock ?? (await client.getBlockNumber());
  const total = end >= fromBlock ? end - fromBlock + 1n : 0n;
  const out: KeyedLog[] = [];
  for (let start = fromBlock; start <= end; start += step) {
    const stop = start + step - 1n > end ? end : start + step - 1n;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const logs = await client.getLogs({ address, event, args, fromBlock: start, toBlock: stop } as any);
    out.push(...(logs as KeyedLog[]));
    onProgress?.(stop - fromBlock + 1n, total);
  }
  return normalizeLogs(out).logs as unknown as GetLogsReturnType<E>;
}
