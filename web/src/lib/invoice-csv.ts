/**
 * CSV invoice import: parse and check an accounting export before anything is signed.
 * Pure (no chain, no keys), so the CLI and the web preview share it.
 * web/src/lib/invoice-csv.ts is a byte-for-byte copy; a test in packages/agent keeps them equal.
 *
 * Columns (header row required, any order, extra columns ignored):
 *   invoice_id, debtor, creditor, amount, due_date
 * amount is in tUSD8 (up to 6 decimals); due_date is YYYY-MM-DD, read as 00:00 UTC.
 */
export const INVOICE_CSV_COLUMNS = ["invoice_id", "debtor", "creditor", "amount", "due_date"] as const;

export interface CsvInvoice {
  line: number;
  invoiceId: string;
  debtor: string;
  creditor: string;
  /** Decimal string, e.g. "1.00". */
  amount: string;
  dueDate: string;
  /** Unix seconds, 00:00 UTC on dueDate. */
  dueUnix: number;
}

export interface CsvProblem {
  line: number;
  invoiceId?: string;
  message: string;
}

export interface CsvImport {
  invoices: CsvInvoice[];
  problems: CsvProblem[];
}

/** RFC 4180 rows: quoted fields, "" escapes, commas and newlines inside quotes, CRLF, BOM. */
export function csvRows(text: string): { line: number; cells: string[] }[] {
  const s = text.replace(/^﻿/, "");
  const rows: { line: number; cells: string[] }[] = [];
  let cells: string[] = [];
  let cell = "";
  let quoted = false;
  let line = 1;
  let start = 1;
  const endRow = () => {
    cells.push(cell);
    if (cells.some((c) => c.trim() !== "")) rows.push({ line: start, cells });
    cells = [];
    cell = "";
  };
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') (cell += '"'), i++;
      else if (ch === '"') quoted = false;
      else {
        if (ch === "\n") line++;
        cell += ch;
      }
    } else if (ch === '"' && cell.trim() === "") (quoted = true), (cell = "");
    else if (ch === ",") cells.push(cell), (cell = "");
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && s[i + 1] === "\n") i++;
      endRow();
      start = ++line;
    } else cell += ch;
  }
  endRow();
  return rows;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * Parse an invoice CSV against the known businesses (labels such as "northwind").
 * Names match ignoring case, spaces and punctuation ("Print House" = "printhouse").
 * Bad rows are reported with their line number and never imported.
 */
export function parseInvoiceCsv(text: string, businesses: readonly string[]): CsvImport {
  const rows = csvRows(text);
  const problems: CsvProblem[] = [];
  const invoices: CsvInvoice[] = [];
  if (!rows.length) return { invoices, problems: [{ line: 1, message: "file is empty" }] };

  const header = rows[0].cells.map((h) => h.trim().toLowerCase());
  const col = Object.fromEntries(INVOICE_CSV_COLUMNS.map((c) => [c, header.indexOf(c)])) as Record<(typeof INVOICE_CSV_COLUMNS)[number], number>;
  const missing = INVOICE_CSV_COLUMNS.filter((c) => col[c] < 0);
  if (missing.length) return { invoices, problems: [{ line: rows[0].line, message: `missing column(s): ${missing.join(", ")}; expected ${INVOICE_CSV_COLUMNS.join(", ")}` }] };

  const byName = new Map(businesses.map((b) => [norm(b), b]));
  const seen = new Set<string>();
  for (const { line, cells } of rows.slice(1)) {
    const get = (c: (typeof INVOICE_CSV_COLUMNS)[number]) => (cells[col[c]] ?? "").trim();
    const invoiceId = get("invoice_id");
    const bad = (message: string) => problems.push({ line, invoiceId: invoiceId || undefined, message });
    if (!invoiceId) { bad("invoice_id is empty"); continue; }
    if (seen.has(invoiceId)) { bad(`invoice_id ${invoiceId} appears twice in the file`); continue; }
    seen.add(invoiceId);

    const debtor = byName.get(norm(get("debtor")));
    const creditor = byName.get(norm(get("creditor")));
    if (!debtor) { bad(`unknown debtor "${get("debtor")}"; known: ${businesses.join(", ")}`); continue; }
    if (!creditor) { bad(`unknown creditor "${get("creditor")}"; known: ${businesses.join(", ")}`); continue; }
    if (debtor === creditor) { bad("debtor and creditor are the same business"); continue; }

    const amount = get("amount").replace(/^\$/, "");
    if (!/^\d+(\.\d{1,6})?$/.test(amount) || !/[1-9]/.test(amount)) { bad(`amount "${get("amount")}" must be a positive number with at most 6 decimals`); continue; }

    const dueDate = get("due_date");
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dueDate);
    const ms = m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : NaN;
    if (!m || Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== dueDate) { bad(`due_date "${dueDate}" must be a real date as YYYY-MM-DD`); continue; }

    invoices.push({ line, invoiceId, debtor, creditor, amount, dueDate, dueUnix: ms / 1000 });
  }
  return { invoices, problems };
}
