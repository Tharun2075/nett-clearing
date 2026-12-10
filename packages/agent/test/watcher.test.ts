import { describe, expect, it } from "vitest";
import { keccak256, toHex, type Hex, type PublicClient } from "viem";
import { getLogsChunked, logKey, normalizeLogs } from "@aevum-kit/aevum";
import { normalizeInvoiceLogs, type InvoiceLog } from "../src/chain";
import { planSettlements } from "../src/netting";

const biz = (n: string): Hex => keccak256(toHex(n));
const NW = biz("northwind"), PH = biz("printhouse"), CC = biz("cargoco");
const tx = (n: number): Hex => keccak256(toHex(`tx${n}`));
const log = (txn: number, logIndex: number, debtor: Hex, creditor: Hex, amount: bigint): InvoiceLog => ({
  transactionHash: tx(txn),
  logIndex,
  removed: false,
  args: { id: keccak256(toHex(`inv-${txn}-${logIndex}`)), debtor, creditor, amount },
});

// The demo cycle as InvoiceRegistered logs: N owes P 1.00, P owes C 0.80, C owes N 0.60.
const demo = () => [log(1, 0, NW, PH, 1_000_000n), log(2, 0, PH, CC, 800_000n), log(3, 0, CC, NW, 600_000n)];
const toInvoices = (ls: InvoiceLog[]) => ls.map((l) => l.args);

describe("watcher boundary: InvoiceRegistered logs", () => {
  it("keys a log by transactionHash:logIndex", () => {
    expect(logKey({ transactionHash: "0xAB", logIndex: 3 })).toBe("0xab:3");
    expect(logKey({ transactionHash: null, logIndex: null })).toBeNull();
  });

  it("ingests a duplicated log once, so the cycle is planned on 2.40 gross, not 3.40", () => {
    const [a, b, c] = demo();
    const { logs, dropped } = normalizeInvoiceLogs([a!, b!, { ...a! }, c!, { ...a! }]);
    expect(logs.map(logKey)).toEqual([a, b, c].map((l) => logKey(l!)));
    expect(dropped.duplicate).toBe(2);
    const [p] = planSettlements(toInvoices(logs));
    expect(p!.gross).toBe(2_400_000n);
    expect(p!.netMovement).toBe(400_000n);
  });

  it("does not hand out a log again on the next poll when the seen set is shared", () => {
    const seen = new Set<string>();
    expect(normalizeInvoiceLogs(demo(), seen).logs).toHaveLength(3);
    const again = normalizeInvoiceLogs([...demo(), log(4, 1, NW, PH, 5n)], seen);
    expect(again.logs.map(logKey)).toEqual([logKey(log(4, 1, NW, PH, 5n))]);
    expect(again.dropped.duplicate).toBe(3);
  });

  it("treats two logs in one tx with different logIndex as two records", () => {
    const { logs } = normalizeInvoiceLogs([log(7, 0, NW, PH, 1n), log(7, 1, NW, PH, 1n)]);
    expect(logs).toHaveLength(2);
  });

  it("rejects a zero-value record at the boundary before it reaches the planner", () => {
    const zero = log(9, 0, NW, CC, 0n);
    const { logs, dropped } = normalizeInvoiceLogs([...demo(), zero]);
    expect(dropped.zeroValue).toBe(1);
    expect(logs.find((l) => l.args.amount === 0n)).toBeUndefined();
    expect(logs).toHaveLength(3);
  });

  it("drops reorged (removed) and pending (unkeyed) logs", () => {
    const { logs, dropped } = normalizeLogs([
      { transactionHash: tx(1), logIndex: 0, removed: true },
      { transactionHash: null, logIndex: null },
      { transactionHash: tx(2), logIndex: 0 },
    ]);
    expect(logs).toHaveLength(1);
    expect(dropped).toEqual({ duplicate: 0, zeroValue: 0, unkeyed: 1, removed: 1 });
  });
});

describe("getLogsChunked", () => {
  it("returns a log once when the RPC repeats it in two chunks", async () => {
    const [a, b, c] = demo();
    const pages = [[a, b], [b, { ...a }, c]];
    let calls = 0;
    const client = {
      getBlockNumber: async () => 1_999n,
      getLogs: async () => pages[calls++],
    } as unknown as PublicClient;
    const out = await getLogsChunked(client, { address: "0x0000000000000000000000000000000000000001", event: {} as never, fromBlock: 0n });
    expect(calls).toBe(2);
    expect((out as unknown as InvoiceLog[]).map(logKey)).toEqual([a, b, c].map((l) => logKey(l!)));
  });
});
