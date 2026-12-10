"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { fmt, isHash, savedPct, short, txUrl, type NettData } from "@/lib/nett";
import { onchainAttack } from "@/lib/onchain-attack";

interface TourStep { target: string; title: string; body: ReactNode }

/** Follow debtor -> creditor from the net payer to spell out the circle, e.g. Northwind → Brightline → Cobalt → Northwind. */
function loopPath(d: NettData): string[] {
  const nm = (k: string) => d.businesses.find((b) => b.key === k)?.name ?? k;
  const inv = d.run.invoices;
  if (!inv.length) return [];
  const start = Object.entries(d.run.nets).find(([, n]) => n < 0)?.[0] ?? inv[0].debtor;
  const path = [start];
  let at = start;
  for (let i = 0; i < inv.length; i++) {
    const next = inv.find((x) => x.debtor === at)?.creditor;
    if (!next) break;
    path.push(next);
    at = next;
    if (next === start) break;
  }
  return path.map(nm);
}

const dateOf = (d: NettData) => {
  const at = d.run.steps.settled?.at ?? d.run.steps.detected?.at;
  return at ? new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "";
};

export function Tour({ data, attackTitle }: { data: NettData; attackTitle: (name: string) => string }) {
  const [step, setStep] = useState<number | null>(null);
  const openerRef = useRef<HTMLButtonElement>(null);
  const headRef = useRef<HTMLHeadingElement>(null);
  const { run, demo } = data;
  const nm = (k: string) => data.businesses.find((b) => b.key === k)?.name ?? k;
  const payer = Object.entries(run.nets).find(([, n]) => n < 0)?.[0] ?? "";
  const receivers = Object.entries(run.nets).filter(([, n]) => n > 0);
  const loop = loopPath(data);
  const atk = onchainAttack();
  const realTx = !demo && isHash(run.txHash);

  const steps: TourStep[] = [
    {
      target: "s-hero",
      title: `The ${run.invoices.length} invoices`,
      body: (
        <ul className="tour-list">
          {run.invoices.map((i) => <li key={i.id || i.memo}>{nm(i.debtor)} owes {nm(i.creditor)} <b>{fmt(i.amount)} tUSD8</b></li>)}
        </ul>
      ),
    },
    {
      target: "s-tl",
      title: "The loop the agent found",
      body: <p>{loop.join(" → ")}. Each business owes the next one, so most of the money cancels out. The agent dry-ran the payment before sending anything.</p>,
    },
    {
      target: "s-plan",
      title: `The plan: ${fmt(run.netMovement)} instead of ${fmt(run.gross)}`,
      body: (
        <p>
          Paying every invoice would move {fmt(run.gross)} tUSD8. Netting moves {fmt(run.netMovement)} ({savedPct(run)}% less): {nm(payer)} pays{" "}
          {receivers.map(([k, n]) => `${nm(k)} ${fmt(n)}`).join(" and ")}.
        </p>
      ),
    },
    {
      target: "s-proof",
      title: "The on-chain receipt",
      body: (
        <>
          <p>One transaction closed all {run.invoices.length} invoices. Balances before and after are in the Proof table.</p>
          {run.txHash && (
            <p className="txlink"><code title={run.txHash}>{short(run.txHash)}</code>{" "}
              {realTx ? <a href={txUrl(run.txHash)} target="_blank" rel="noreferrer">View on explorer</a> : <span className="pill">DEMO</span>}
            </p>
          )}
        </>
      ),
    },
    {
      target: "s-atk",
      title: "The attacks it refused",
      body: (
        <>
          <ul className="tour-list">
            {run.attacks.map((a) => <li key={a.name}>{attackTitle(a.name)}: <b>refused</b> <code className="err">{a.name}</code></li>)}
          </ul>
          {atk && (
            <p>
              Mined and reverted on chain{atk.reason ? <>: <code className="err">{atk.reason}</code></> : null}.{" "}
              <span className="txlink"><code title={atk.txHash}>{short(atk.txHash)}</code> <a href={atk.link || txUrl(atk.txHash)} target="_blank" rel="noreferrer">View on explorer</a></span>
            </p>
          )}
          <p className="fine">No money moved in any of them.</p>
        </>
      ),
    },
  ];

  const close = useCallback(() => {
    setStep(null);
    openerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (step === null) return;
    const el = document.getElementById(steps[step].target);
    el?.classList.add("tour-on");
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
    headRef.current?.focus({ preventScroll: true });
    return () => el?.classList.remove("tour-on");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  useEffect(() => {
    if (step === null) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [step, close]);

  const s = step === null ? null : steps[step];
  const label = demo ? "Demo data, not on the chain" : `Recorded run on Aevum testnet${dateOf(data) ? `, ${dateOf(data)}` : ""}`;

  return (
    <>
      <button ref={openerRef} type="button" className="tour-open" onClick={() => setStep(0)} aria-haspopup="dialog">
        Walk through the settlement
      </button>
      {s && step !== null && (
        <div className="tour" role="dialog" aria-modal="false" aria-labelledby="tour-title">
          <div className="tour-head">
            <span className="eyebrow">{label} · step {step + 1} of {steps.length}</span>
            <button type="button" className="ghost tour-x" onClick={close} aria-label="Close the walk-through">Close</button>
          </div>
          <h2 id="tour-title" ref={headRef} tabIndex={-1}>{s.title}</h2>
          <div className="tour-text">{s.body}</div>
          <div className="actions">
            <button type="button" className="ghost" disabled={step === 0} onClick={() => setStep(step - 1)}>Back</button>
            {step < steps.length - 1
              ? <button type="button" onClick={() => setStep(step + 1)}>Next</button>
              : <button type="button" onClick={close}>Done</button>}
          </div>
        </div>
      )}
    </>
  );
}
