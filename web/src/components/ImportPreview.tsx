"use client";

import { useState, type ChangeEvent } from "react";
import { parseInvoiceCsv, type CsvImport } from "@/lib/invoice-csv";

const BUSINESSES = ["northwind", "printhouse", "cargoco"] as const;
const NAMES: Record<string, string> = { northwind: "Northwind", printhouse: "PrintHouse", cargoco: "CargoCo" };

/** Same rows as examples/invoices.csv in the repo. */
const EXAMPLE = `invoice_id,debtor,creditor,amount,due_date
NW-2026-0141,Northwind,PrintHouse,1.00,2026-12-01
PH-2026-0388,PrintHouse,CargoCo,0.80,2026-12-03
CC-2026-0072,CargoCo,Northwind,0.60,2026-12-05
`;

/**
 * Import CSV preview: reads the file in the browser and runs the agent's own row checks.
 * Nothing is signed, sent or stored; registering is `nett-agent import <file>`.
 */
export function ImportPreview() {
  const [file, setFile] = useState<string>();
  const [result, setResult] = useState<CsvImport>();

  const check = (name: string, text: string) => {
    setFile(name);
    setResult(parseInvoiceCsv(text, BUSINESSES));
  };
  const onPick = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (f) check(f.name, await f.text());
    e.target.value = "";
  };

  return (
    <section className="panel" id="s-import" aria-labelledby="import">
      <div className="row"><h2 id="import">Bring your invoices</h2><span className="pill preview">preview</span></div>
      <p className="muted">Export open invoices from your accounting tool as CSV with the columns <code>invoice_id, debtor, creditor, amount, due_date</code>. The preview checks every row here in your browser; nothing is signed or sent.</p>
      <div className="actions">
        <label className="button">
          Import CSV
          <input type="file" accept=".csv,text/csv" onChange={onPick} className="sr" />
        </label>
        <button type="button" className="ghost" onClick={() => check("invoices.csv (example)", EXAMPLE)}>Use the example file</button>
      </div>
      {result && (
        <div aria-live="polite">
          <p className={`note ${result.problems.length ? "bad" : "ok"}`}>
            <strong>{file}</strong>: {result.invoices.length} invoice{result.invoices.length === 1 ? "" : "s"} ready, {result.problems.length} refused.
          </p>
          {result.invoices.length > 0 && (
            <div className="tablewrap">
              <table>
                <thead><tr><th>Invoice</th><th>Who owes</th><th>Who is owed</th><th className="r">tUSD8</th><th>Due</th></tr></thead>
                <tbody>
                  {result.invoices.map((i) => (
                    <tr key={i.invoiceId}><th>{i.invoiceId}</th><td>{NAMES[i.debtor]}</td><td>{NAMES[i.creditor]}</td><td className="r">{i.amount}</td><td>{i.dueDate}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {result.problems.length > 0 && (
            <dl className="errors">
              {result.problems.map((p, k) => (
                <div key={k}><dt>Line {p.line}{p.invoiceId ? ` (${p.invoiceId})` : ""}</dt><dd>{p.message}</dd></div>
              ))}
            </dl>
          )}
          <p className="fine">To register the ready rows, co-signed by both businesses: <code>nett-agent import {file?.replace(/ \(example\)$/, "") ?? "invoices.csv"}</code>. Importing the same file again registers nothing new.</p>
        </div>
      )}
    </section>
  );
}
