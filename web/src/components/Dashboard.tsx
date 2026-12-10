"use client";

import { useEffect, useMemo, useState } from "react";
import { toFunctionSelector, type Address } from "viem";
import { useAccount, useConnect, useDisconnect, useSwitchChain, useWriteContract } from "wagmi";
import { ImportPreview } from "./ImportPreview";
import { InvoiceGraph } from "./InvoiceGraph";
import { ReviewDialog, type ActionKind, type ReviewInfo } from "./ReviewDialog";
import { Tour } from "./Tour";
import { TxStatus, type TxState } from "./TxStatus";
import {
  CHAIN_ID, ERRORS, STEP_KEYS, STEP_LABEL, addrUrl, buildCsv, explainError, fmt, isHash, liveRead, nettAbi, publicClient,
  savedPct, short, toAmount, txUrl, type Live, type NettData,
} from "@/lib/nett";

const ATTACK_WORDS: Record<string, { title: string; plain: string }> = {
  WrongTarget: { title: "Pay a stranger", plain: "The agent tried to send tUSD8 straight to another address. Its key may only call the clearing contract, so the chain said no." },
  CapExceeded: { title: "Take too much", plain: "The agent tried to approve a payment above its 0.50 limit. The limit is checked before any money can move." },
  SessionRevoked: { title: "Use a revoked key", plain: "After the owner pulled the permission, the agent replayed a settle order it had signed before. The account refused it." },
};

const SETTLE_SELECTOR = toFunctionSelector("settle(bytes32[],uint256,uint64)");
const PREVIEWS = ["review", "pending", "error", "wrongnet"] as const;
type Preview = (typeof PREVIEWS)[number];
const SAMPLE_HASH = "0x" + "0".repeat(64);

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
  const [review, setReview] = useState<ReviewInfo | null>(null);
  const [tx, setTx] = useState<TxState | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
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

  const { address, isConnected: walletConnected, chainId: walletChain } = useAccount();
  const { switchChain, isPending: switching } = useSwitchChain();
  const { connect, connectors, isPending: connecting } = useConnect();
  const { disconnect } = useDisconnect();
  const { writeContractAsync, isPending: writing } = useWriteContract();
  const busy = writing || tx?.state === "sign" || tx?.state === "pending";
  const account = data.businesses.find((b) => b.key === policy.business)?.account as Address | undefined;
  const canWrite = !data.demo && !!account && !!policy.sessionKey;

  const house = (data.contracts.clearingHouse ?? data.contracts.ClearingHouse) as Address | undefined;
  const accountName = nm(policy.business);

  // ?preview=review|pending|error|wrongnet renders each state with sample content, no wallet needed (for screenshots).
  useEffect(() => {
    const p = new URLSearchParams(window.location.search).get("preview");
    if (!p || !(PREVIEWS as readonly string[]).includes(p)) return;
    setPreview(p as Preview);
    if (p === "review") setReview(reviewInfo("revoke"));
    if (p === "pending") setTx({ state: "pending", label: "Revoke", hash: isHash(run.txHash) ? run.txHash : SAMPLE_HASH });
    if (p === "error") setTx({ state: "error", label: "Revoke", text: explainError(new Error("User rejected the request."), { retry: "Revoke" }) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const isConnected = walletConnected || !!preview;
  const wrongChain = preview === "wrongnet" ? 1 : walletConnected && walletChain !== undefined && walletChain !== CHAIN_ID ? walletChain : null;

  function reviewInfo(kind: ActionKind): ReviewInfo {
    return {
      kind, accountName, account: account ?? "", sessionKey: policy.sessionKey ?? "", house, selector: SETTLE_SELECTOR,
      cap: chainPolicy?.maxDebit || policy.perSettlementCap,
      until: kind === "renew" ? Math.floor(Date.now() / 1000) + 86400 : undefined,
    };
  }

  async function act(info: ReviewInfo) {
    setReview(null);
    const label = info.kind === "revoke" ? "Revoke" : "Renew";
    if (preview) { setTx({ state: "sign", label }); return; }
    const ctx = { wallet: address, account, accountName, retry: label };
    let hash: `0x${string}` | undefined;
    setTx({ state: "sign", label });
    try {
      if (!account || !policy.sessionKey) throw new Error("not configured");
      hash =
        info.kind === "revoke"
          ? await writeContractAsync({ chainId: CHAIN_ID, address: account, abi: nettAbi, functionName: "revokeSessionKey", args: [policy.sessionKey as Address] })
          : await writeContractAsync({
              chainId: CHAIN_ID, address: account, abi: nettAbi, functionName: "setSessionKey",
              args: [policy.sessionKey as Address, house as Address, SETTLE_SELECTOR, BigInt(Math.round(info.cap * 1e6)), info.until ?? Math.floor(Date.now() / 1000) + 86400],
            });
      setTx({ state: "pending", label, hash });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      const block = receipt.blockNumber.toString();
      if (receipt.status !== "success") { setTx({ state: "failed", label, hash, block }); return; }
      setRevoked(info.kind === "revoke");
      setTx({
        state: "confirmed", label, hash, block,
        done: info.kind === "revoke" ? "Agent permission revoked. Its old orders now fail with SessionRevoked." : "Agent permission renewed for 24 hours.",
      });
      setLive(await liveRead(data));
    } catch (e) {
      setTx({ state: "error", label, text: explainError(e, ctx), hash });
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

      {wrongChain !== null && (
        <div className="banner warnnet" role="alert">
          {preview === "wrongnet" && <span className="pill preview">Preview: sample</span>}
          <p><strong>Wrong network:</strong> your wallet is on chain {wrongChain}. Switch to Aevum Testnet ({CHAIN_ID}).</p>
          <button type="button" disabled={switching} onClick={() => { if (!preview) switchChain({ chainId: CHAIN_ID }); }}>{switching ? "Switching…" : "Switch to Aevum Testnet"}</button>
        </div>
      )}

      <section className="hero" id="s-hero" aria-labelledby="h1">
        <div>
          <p className="eyebrow">Autonomous clearing agent</p>
          <h1 id="h1">Three businesses owe each other {fmt(run.gross)}. Nett moves {fmt(run.netMovement)}.</h1>
          <p className="lede">
            Nett finds the circle of invoices, nets it, and settles it with one payment inside limits the business owner set. It can settle valid invoices. It cannot invent an invoice, change a payee or exceed its mandate.
          </p>
          <Tour data={data} attackTitle={(n) => ATTACK_WORDS[n]?.title ?? n} />
        </div>
        <InvoiceGraph data={data} />
      </section>

      <section className="panel" id="s-plan" aria-labelledby="plan">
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

      <ImportPreview />

      <section className="panel" id="s-policy" aria-labelledby="policy">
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
              <button type="button" className="danger" disabled={!(canWrite || preview) || busy || wrongChain !== null || status === "revoked"} onClick={() => setReview(reviewInfo("revoke"))}>Revoke agent</button>
              <button type="button" className="secondary" disabled={!(canWrite || preview) || busy || wrongChain !== null} onClick={() => setReview(reviewInfo("renew"))}>Renew 24 h</button>
              {walletConnected && <button type="button" className="ghost" onClick={() => disconnect()}>Disconnect {address?.slice(0, 6)}…</button>}
            </>
          )}
        </div>
        <p className="fine">
          {wrongChain !== null ? "Revoke and Renew are off until your wallet is on Aevum Testnet." : isConnected ? (canWrite || preview ? "Only the business owner's wallet can sign these." : "Revoke is live once a real deployment is present.") : "Viewing is open to anyone. A wallet is only needed to revoke or renew."}
        </p>
        <TxStatus tx={tx} preview={!!preview} />
        <ReviewDialog info={review} preview={!!preview} onConfirm={() => review && act(review)} onCancel={() => setReview(null)} />
      </section>

      <section className="panel" id="s-tl" aria-labelledby="tl">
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

      <section className="panel" id="s-atk" aria-labelledby="atk">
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

      <section className="panel" id="s-proof" aria-labelledby="proof">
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
