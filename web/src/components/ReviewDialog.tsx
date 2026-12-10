"use client";

import { useEffect, useRef } from "react";
import { addrUrl, fmt, short } from "@/lib/nett";

export type ActionKind = "revoke" | "renew";

export interface ReviewInfo {
  kind: ActionKind;
  accountName: string;
  account: string;
  sessionKey: string;
  house?: string;
  selector: string;
  cap: number;
  /** Renew only: the new expiry, unix seconds. */
  until?: number;
}

const when = (s: number) => new Date(s * 1000).toISOString().slice(0, 16).replace("T", " ") + " UTC";

/** Review step shown before every signature. The wallet is asked only after "Confirm in wallet". */
export function ReviewDialog({ info, preview, onConfirm, onCancel }: { info: ReviewInfo | null; preview?: boolean; onConfirm: () => void; onCancel: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (info && !d.open) {
      d.showModal();
      confirmRef.current?.focus();
    } else if (!info && d.open) d.close();
  }, [info]);

  const revoke = info?.kind === "revoke";
  return (
    <dialog
      ref={ref}
      className="review"
      aria-labelledby="review-title"
      aria-describedby="review-effect"
      onCancel={(e) => { e.preventDefault(); onCancel(); }}
      onClick={(e) => { if (e.target === ref.current) onCancel(); }}
    >
      {info && (
        <div className="review-body">
          {preview && <p className="pill preview">Preview: sample content, no wallet</p>}
          <h2 id="review-title">{revoke ? "Review: revoke the agent" : "Review: renew the agent for 24 hours"}</h2>
          <p id="review-effect" className="effect">
            {revoke
              ? `The agent key will stop working now. Any order it signed before, including ones not yet sent, will be refused. No money moves.`
              : `The agent key may again call ClearingHouse.settle for ${info.accountName}, up to ${fmt(info.cap)} tUSD8 per settlement, until ${when(info.until ?? 0)}. No money moves now.`}
          </p>
          <dl className="kv">
            <div><dt>Account (owner smart account)</dt><dd><a href={addrUrl(info.account)} target="_blank" rel="noreferrer">{info.accountName} <code>{short(info.account)}</code></a></dd></div>
            <div><dt>Session key (the agent)</dt><dd><a href={addrUrl(info.sessionKey)} target="_blank" rel="noreferrer"><code>{short(info.sessionKey)}</code></a></dd></div>
            <div><dt>Target</dt><dd>ClearingHouse{info.house ? <> <code>{short(info.house)}</code></> : null}, <code>settle</code> <code>{info.selector}</code></dd></div>
            <div><dt>Cap</dt><dd>{fmt(info.cap)} tUSD8 per settlement</dd></div>
            <div><dt>Expiry</dt><dd>{revoke ? "Ends now" : `${when(info.until ?? 0)} (now + 24 h)`}</dd></div>
            <div><dt>Wallet call</dt><dd><code>{revoke ? "revokeSessionKey" : "setSessionKey"}</code> on {info.accountName}</dd></div>
          </dl>
          <p className="fine">Your wallet will show this same call next. It pays a little test QDAY for gas.</p>
          <div className="actions">
            <button ref={confirmRef} type="button" className={revoke ? "danger" : ""} onClick={onConfirm}>Confirm in wallet</button>
            <button type="button" className="ghost" onClick={onCancel}>Cancel</button>
          </div>
        </div>
      )}
    </dialog>
  );
}
