"use client";

import { short, txUrl } from "@/lib/nett";

export type TxState =
  | { state: "sign"; label: string }
  | { state: "pending"; label: string; hash: string }
  | { state: "confirmed"; label: string; hash: string; block: string; done: string }
  | { state: "failed"; label: string; hash: string; block?: string }
  | { state: "error"; label: string; text: string; hash?: string };

const Link = ({ hash }: { hash: string }) => (
  <span className="txlink"><code title={hash}>{short(hash)}</code> <a href={txUrl(hash)} target="_blank" rel="noreferrer">View on explorer</a></span>
);

/** One status line per action: Confirm in wallet -> Pending (hash) -> Confirmed in block N / Failed (reverted). */
export function TxStatus({ tx, preview }: { tx: TxState | null; preview?: boolean }) {
  if (!tx) return null;
  const cls = tx.state === "confirmed" ? "ok" : tx.state === "failed" || tx.state === "error" ? "bad" : "wait";
  return (
    <div className={`note txstatus ${cls}`} role="status" aria-live="polite">
      {preview && <span className="pill preview">Preview: sample</span>}
      <p className="txhead"><span className="k">{tx.label}</span>
        {tx.state === "sign" && <b>Confirm in wallet</b>}
        {tx.state === "pending" && <b>Pending</b>}
        {tx.state === "confirmed" && <b>Confirmed in block {tx.block}</b>}
        {tx.state === "failed" && <b>Failed (reverted){tx.block ? ` in block ${tx.block}` : ""}</b>}
        {tx.state === "error" && <b>{tx.hash ? "Status unknown" : "Not sent"}</b>}
      </p>
      {tx.state === "sign" && <p>Check your wallet and approve the call shown there. Nothing is sent until you do.</p>}
      {tx.state === "pending" && <p>Sent. Waiting for a block. <Link hash={tx.hash} /></p>}
      {tx.state === "confirmed" && <p>{tx.done} <Link hash={tx.hash} /></p>}
      {tx.state === "failed" && <p>The chain ran the call and rejected it; nothing changed. Open it on the explorer to see why. <Link hash={tx.hash} /></p>}
      {tx.state === "error" && <p>{tx.text}{tx.hash && <> <Link hash={tx.hash} /></>}</p>}
    </div>
  );
}
