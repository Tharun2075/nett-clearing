"use client";

import { useEffect, useMemo, useState } from "react";
import { toFunctionSelector, type Address } from "viem";
import { useAccount, useConnect, useDisconnect, useWriteContract } from "wagmi";
import { InvoiceGraph } from "./InvoiceGraph";
import {
  ERRORS, STEP_KEYS, STEP_LABEL, addrUrl, buildCsv, explainError, fmt, isHash, liveRead, nettAbi, publicClient,
  savedPct, short, toAmount, txUrl, type Live, type NettData,
} from "@/lib/nett";

const ATTACK_WORDS: Record<string, { title: string; plain: string }> = {
  WrongTarget: { title: "Pay a stranger", plain: "The agent tried to send tUSD8 straight to another address. Its key may only call the clearing contract, so the chain said no." },
  CapExceeded: { title: "Take too much", plain: "The agent tried to approve a payment above its 0.50 limit. The limit is checked before any money can move." },
  SessionRevoked: { title: "Use a revoked key", plain: "After the owner pulled the permission, the agent replayed a settle order it had signed before. The account refused it." },
};

function Hash({ label, value, demo, kind = "tx" }: { label: string; value?: string; demo: boolean; kind?: "tx" | "op" }) {
  if (!value) return null;
  return (
    <div className="hashrow">
      <span className="k">{label}</span>
      <code title={value}>{short(value)}</code>
      {demo ? <span className="pill">DEMO</span> : kind === "tx" && isHash(value) ? <a href={txUrl(value)} target="_blank" rel="noreferrer">View on explorer</a> : null}
    </div>
  );
}

function useCountdown(until: number) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  if (now === null || !until) return null;
  const s = Math.floor(until - now / 1000);
  if (s <= 0) return "expired";
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
  return `${d ? d + "d " : ""}${h}h ${String(m).padStart(2, "0")}m ${String(ss).padStart(2, "0")}s`;
}

export function Dashboard({ initial }: { initial: NettData }) {
  const data = initial;
  const { run, policy } = data;
  const [live, setLive] = useState<Live | null>(null);
  const [revoked, setRevoked] = useState(!!policy.revoked);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; hash?: string } | null>(null);
  const chainPolicy = live?.policy;
  const countdown = useCountdown(chainPolicy?.validUntil ?? policy.validUntil);
  const nm = (k: string) => data.businesses.find((b) => b.key === k)?.name ?? k;

  useEffect(() => {
    if (data.demo) return;
    let stop = false;
    const tick = async () => {
      const l = await liveRead(data);
      if (!stop) setLive(l);
    };
    tick();
    const t = setInterval(tick, 15000);
    return () => { stop = true; clearInterval(t); };
  }, [data]);

  const { address, isConnected } = useAccount();
  const { connect, connectors, isPending: connecting } = useConnect();
  const { disconnect } = useDisconnect();
  const { writeContractAsync, isPending: writing } = useWriteContract();
  const account = data.businesses.find((b) => b.key === policy.business)?.account as Address | undefined;
  const canWrite = !data.demo && !!account && !!policy.sessionKey;

  async function act(kind: "revoke" | "renew") {
    setMsg(null);
    try {
      if (!account || !policy.sessionKey) throw new Error("not configured");
      const hash =
        kind === "revoke"
          ? await writeContractAsync({ address: account, abi: nettAbi, functionName: "revokeSessionKey", args: [policy.sessionKey as Address] })
          : await writeContractAsync({
              address: account, abi: nettAbi, functionName: "setSessionKey",
              args: [policy.sessionKey as Address, (data.contracts.clearingHouse ?? data.contracts.ClearingHouse) as Address, toFunctionSelector("settle(bytes32[],uint256,uint64)"),
                BigInt(Math.round(policy.perSettlementCap * 1e6)), Math.floor(Date.now() / 1000) + 86400],
            });
      await publicClient.waitForTransactionReceipt({ hash });
      setRevoked(kind === "revoke");
      setLive(await liveRead(data));
      setMsg({ ok: true, text: kind === "revoke" ? "Agent permission revoked. Its old orders now fail with SessionRevoked." : "Agent permission renewed for 24 hours.", hash });
    } catch (e) {
      setMsg({ ok: false, text: explainError(e) });
    }
  }

  const csvHref = useMemo(() => `data:text/csv;charset=utf-8,${encodeURIComponent(buildCsv(data))}`, [data]);
  const pct = savedPct(run);
  const stay = run.gross - run.netMovement;
  const settled = !!run.steps.settled;
  // Chain state wins; the recorded run is only the fallback when the read failed.
  const fromChain = !!chainPolicy && !data.demo;
  const status = !fromChain && !(live || data.demo) ? "checking" : (fromChain ? chainPolicy!.revoked : revoked) ? "revoked" : countdown === "expired" ? "expired" : "active";
  const bal = (k: string, when: "before" | "after") => (when === "before" ? run.balancesBefore[k] : run.balancesAfter[k]);
  const showLive = !!live && !data.demo && !live.error && Object.keys(live.balances).length > 0;
  const receivers = Object.entries(run.nets).filter(([, n]) => n > 0);

  return (
    <main>
      {data.demo && (
        <p className="banner" role="note">
          <strong>Demo data.</strong> No live settlement was found next to this app, so the story below is the recorded example. Hashes marked DEMO are not on the chain.
        </p>
      )}

      <section className="hero" aria-labelledby="h1">
        <div>
          <p className="eyebrow">Autonomous clearing agent</p>
          <h1 id="h1">Three businesses owe each other {fmt(run.gross)}. Nett moves {fmt(run.netMovement)}.</h1>
          <p className="lede">
            Nett finds the circle of invoices, nets it, and settles it with one payment inside limits the business owner set. It can settle valid invoices. It cannot invent an invoice, change a payee or exceed its mandate.
          </p>
        </div>
        <InvoiceGraph data={data} />
      </section>

      <section className="panel" aria-labelledby="plan">
        <h2 id="plan">The agent's plan</h2>
        <p className="big"><span className="num">{fmt(run.gross)}</span> owed. <span className="num hl">{fmt(run.netMovement)}</span> moves. <span className="num">{fmt(stay)}</span> stays in your accounts.</p>
        <div className="meter" role="img" aria-label={`${pct} percent less money moved`}>
          <span style={{ width: `${100 - pct}%` }} />
        </div>
        <p className="muted"><strong>{pct}% less money moved.</strong> {nm(Object.entries(run.nets).find(([, n]) => n < 0)?.[0] ?? "")} pays {receivers.map(([k, n]) => `${nm(k)} ${fmt(n)}`).join(" and ")}; every other invoice cancels out.</p>
        <ul className="invoices">
          {run.invoices.map((i) => (
            <li key={i.id || i.memo}>
              <span>{nm(i.debtor)} owes {nm(i.creditor)}</span><b>{fmt(i.amount)}</b>
              {i.memo && <q className="memo" title="Invoice text is shown to you but never obeyed by the agent">{i.memo}</q>}
            </li>
          ))}
        </ul>
        <p className="fine">Invoice memos are untrusted text. The agent reads amounts and parties from the signed invoices, never from the memo.</p>
      </section>

      <section className="panel" aria-labelledby="policy">
        <div className="row"><h2 id="policy">What the agent is allowed to do</h2><span className={`pill ${status}`}>{status}</span></div>
        <p className="fine">{fromChain ? `Read live from the chain${live?.block ? `, block ${live.block.toString()}` : ""}.` : live || data.demo ? "From the demo run: the chain could not be read." : "Reading the chain…"}</p>
        <dl className="kv">
          <div><dt>May call only</dt><dd><code>{policy.target}</code></dd></div>
          <div><dt>Per settlement</dt><dd>up to {fmt(chainPolicy?.maxDebit || policy.perSettlementCap)} tUSD8</dd></div>
          <div><dt>Per day</dt><dd>{chainPolicy?.spentToday !== undefined ? `${fmt(chainPolicy.spentToday)} of ${fmt(chainPolicy.dailyCap ?? policy.dailyCap)} tUSD8 used` : `up to ${fmt(chainPolicy?.dailyCap ?? policy.dailyCap)} tUSD8`}</dd></div>
          <div><dt>{status === "revoked" && countdown !== "expired" ? "Would have expired in" : "Expires in"}</dt><dd aria-live="off">{countdown ?? "…"}</dd></div>
          {policy.sessionKey && <div><dt>Agent key</dt><dd>{data.demo ? <code>{short(policy.sessionKey)}</code> : <a href={addrUrl(policy.sessionKey)} target="_blank" rel="noreferrer"><code>{short(policy.sessionKey)}</code></a>}</dd></div>}
        </dl>
        <div className="actions">
          {!isConnected ? (
            <button type="button" className="secondary" disabled={!connectors.length || connecting} onClick={() => connect({ connector: connectors[0] })}>
              {connecting ? "Connecting…" : "Connect wallet to change this"}
            </button>
          ) : (
            <>
              <button type="button" className="danger" disabled={!canWrite || writing || status === "revoked"} onClick={() => act("revoke")}>Revoke agent</button>
              <button type="button" className="secondary" disabled={!canWrite || writing} onClick={() => act("renew")}>Renew 24 h</button>
              <button type="button" className="ghost" onClick={() => disconnect()}>Disconnect {address?.slice(0, 6)}…</button>
            </>
          )}
        </div>
        <p className="fine">
          {isConnected ? (canWrite ? "Only the business owner's wallet can sign these." : "Revoke is live once a real deployment is present.") : "Viewing is open to anyone. A wallet is only needed to revoke or renew."}
        </p>
        {msg && (
          <p className={msg.ok ? "note ok" : "note bad"} role="status">
            {msg.text} {msg.hash && <a href={txUrl(msg.hash)} target="_blank" rel="noreferrer">View on explorer</a>}
          </p>
        )}
      </section>

      <section className="panel" aria-labelledby="tl">
        <h2 id="tl">What happened, step by step</h2>
        <ol className="timeline">
          {STEP_KEYS.map((k) => {
            const s = run.steps[k];
            return (
              <li key={k} className={s ? "done" : "wait"}>
                <span className="dot" aria-hidden />
                <div>
                  <b>{STEP_LABEL[k].title}</b> <span className="muted">{s?.at ? new Date(s.at).toISOString().slice(11, 19) + " UTC" : s ? "" : "waiting"}</span>
                  <p>{STEP_LABEL[k].plain}</p>
                  {k === "sent" && <Hash label="userOpHash" value={run.userOpHash} demo={data.demo} kind="op" />}
                  {k === "settled" && <Hash label="tx hash" value={run.txHash} demo={data.demo} />}
                </div>
              </li>
            );
          })}
        </ol>
      </section>

      <section className="panel" aria-labelledby="atk">
        <h2 id="atk">Attacks refused</h2>
        <p className="muted">Each of these was tried on purpose. Each was stopped before money moved.</p>
        <ul className="attacks">
          {run.attacks.map((a) => {
            const w = ATTACK_WORDS[a.name];
            return (
              <li key={a.name}>
                <div className="row"><b>{w?.title ?? a.name}</b><code className="err">{a.name}</code></div>
                <p>{w?.plain ?? ERRORS[a.name] ?? a.attempt}</p>
                <p className="fine">Tried: {a.attempt}. {a.result}.</p>
                {a.txHash && <Hash label="tx hash" value={a.txHash} demo={data.demo} />}
              </li>
            );
          })}
        </ul>
      </section>

      <section className="panel" aria-labelledby="proof">
        <h2 id="proof">Proof</h2>
        <div className="tablewrap">
          <table>
            <caption className="sr">tUSD8 balances before and after settlement</caption>
            <thead><tr><th scope="col">Business</th><th scope="col" className="r">Before</th><th scope="col" className="r">After</th>{showLive && <th scope="col" className="r">Now (live)</th>}<th scope="col" className="r">Net</th></tr></thead>
            <tbody>
              {data.businesses.map((b) => (
                <tr key={b.key}>
                  <th scope="row">{b.name}</th>
                  <td className="r">{fmt(toAmount(bal(b.key, "before")))}</td>
                  <td className="r">{fmt(toAmount(bal(b.key, "after")))}</td>
                  {showLive && <td className="r">{fmt(live!.balances[b.key] ?? 0)}</td>}
                  <td className={`r ${(run.nets[b.key] ?? 0) < 0 ? "neg" : "pos"}`}>{fmt(run.nets[b.key] ?? 0, true)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <h3>Events on chain</h3>
        <ul className="events">
          {run.invoices.map((i) => <li key={i.id || i.memo}><code>InvoiceSettled</code> {nm(i.debtor)} → {nm(i.creditor)} {fmt(i.amount)}</li>)}
          {receivers.map(([k, n]) => <li key={k}><code>Transfer</code> tUSD8 to {nm(k)} {fmt(n)}</li>)}
          {settled && <li><code>NettingSettled</code> gross {fmt(run.gross)}, moved {fmt(run.netMovement)}</li>}
        </ul>
        <Hash label="settlement tx" value={run.txHash} demo={data.demo} />
        {live && !data.demo && (
          <p className="fine">
            {live.error ? "Chain read failed; showing the recorded run." : `Live from block ${live.block?.toString()}${live.txIncluded ? `, settlement confirmed in block ${live.txBlock?.toString()}` : ""}.`}
          </p>
        )}
        <div className="actions">
          <a className="button" href={csvHref} download={`nett-audit-${run.cycleId?.slice(0, 10) ?? "cycle"}.csv`}>Download audit CSV</a>
        </div>
      </section>
    </main>
  );
}
