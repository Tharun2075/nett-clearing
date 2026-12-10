import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { csvRows, parseInvoiceCsv } from "../src/invoice-csv";
import { computeNets, planSettlements, type OpenInvoice } from "../src/netting";
import { keccak256, parseUnits, toHex } from "viem";

const BIZ = ["northwind", "printhouse", "cargoco"] as const;
const HEAD = "invoice_id,debtor,creditor,amount,due_date\n";

describe("csvRows", () => {
  it("handles quotes, escaped quotes, commas in quotes, CRLF, BOM and blank lines", () => {
    const rows = csvRows('﻿a,b\r\n"x, y","say ""hi"""\r\n\r\n1,2');
    expect(rows.map((r) => r.cells)).toEqual([["a", "b"], ["x, y", 'say "hi"'], ["1", "2"]]);
    expect(rows.map((r) => r.line)).toEqual([1, 2, 4]);
  });
});

describe("parseInvoiceCsv", () => {
  it("reads the shipped example: three due invoices that form one netting cycle", () => {
    const text = readFileSync(resolve(__dirname, "../../../examples/invoices.csv"), "utf8");
    const { invoices, problems } = parseInvoiceCsv(text, BIZ);
    expect(problems).toEqual([]);
    expect(invoices.map((i) => [i.invoiceId, i.debtor, i.creditor, i.amount])).toEqual([
      ["NW-2026-0141", "northwind", "printhouse", "1.00"],
      ["PH-2026-0388", "printhouse", "cargoco", "0.80"],
      ["CC-2026-0072", "cargoco", "northwind", "0.60"],
    ]);
    expect(invoices[0].dueUnix).toBe(Date.UTC(2026, 11, 1) / 1000);
    // The imported rows feed the same planner the agent runs: one cycle, Northwind pays 0.40 net.
    const id = (s: string) => keccak256(toHex(s));
    const open: OpenInvoice[] = invoices.map((i) => ({ id: id(i.invoiceId), debtor: id(i.debtor), creditor: id(i.creditor), amount: parseUnits(i.amount, 6) }));
    const [plan] = planSettlements(open);
    expect(plan.ids).toHaveLength(3);
    expect(computeNets(open).get(id("northwind"))).toBe(-400_000n);
  });

  it("accepts columns in any order, extra columns and loose business names", () => {
    const { invoices, problems } = parseInvoiceCsv('memo,due_date,amount,creditor,debtor,invoice_id\n"rent, Q4",2026-01-31,$12.5,Print House,NORTHWIND,A-1\n', BIZ);
    expect(problems).toEqual([]);
    expect(invoices[0]).toMatchObject({ line: 2, invoiceId: "A-1", debtor: "northwind", creditor: "printhouse", amount: "12.5", dueDate: "2026-01-31" });
  });

  it("refuses bad rows with line numbers and keeps the good ones", () => {
    const text =
      HEAD +
      "OK-1,northwind,cargoco,0.10,2026-12-01\n" +
      ",northwind,cargoco,0.10,2026-12-01\n" +
      "OK-1,northwind,cargoco,0.10,2026-12-01\n" +
      "B-3,acme,cargoco,0.10,2026-12-01\n" +
      "B-4,northwind,Northwind,0.10,2026-12-01\n" +
      "B-5,northwind,cargoco,0,2026-12-01\n" +
      "B-6,northwind,cargoco,-1,2026-12-01\n" +
      "B-7,northwind,cargoco,1.1234567,2026-12-01\n" +
      "B-8,northwind,cargoco,1,2026-02-30\n" +
      "B-9,northwind,cargoco,1,01/12/2026\n";
    const { invoices, problems } = parseInvoiceCsv(text, BIZ);
    expect(invoices.map((i) => i.invoiceId)).toEqual(["OK-1"]);
    expect(problems.map((p) => p.line)).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(problems[0].message).toMatch(/invoice_id is empty/);
    expect(problems[1].message).toMatch(/appears twice/);
    expect(problems[2].message).toMatch(/unknown debtor "acme"/);
    expect(problems[3].message).toMatch(/same business/);
    expect(problems[4].message).toMatch(/positive number/);
    expect(problems[7].message).toMatch(/real date/);
  });

  it("refuses a file without the required columns or with no rows", () => {
    expect(parseInvoiceCsv("id,from,to\n1,a,b\n", BIZ).problems[0].message).toMatch(/missing column\(s\): invoice_id, debtor, creditor, amount, due_date/);
    expect(parseInvoiceCsv("", BIZ).problems[0].message).toBe("file is empty");
  });
});

describe("web preview parser", () => {
  it("is a byte-for-byte copy of the agent parser", () => {
    const read = (p: string) => readFileSync(resolve(__dirname, p), "utf8");
    expect(read("../../../web/src/lib/invoice-csv.ts")).toBe(read("../src/invoice-csv.ts"));
  });
});
