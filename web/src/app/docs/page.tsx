import type { Metadata } from "next";
import Link from "next/link";
import { ERRORS, EXPLORER } from "@/lib/nett";

export const metadata: Metadata = { title: "Docs" };

export default function Docs() {
  return (
    <main className="doc">
      <p className="eyebrow">Docs</p>
      <h1>How Nett stays inside its mandate</h1>
      <p className="lede">Nett is a clearing agent for businesses that owe each other in a circle. It settles the circle with one net payment and can do nothing else.</p>

      <h2>The flow</h2>
      <ol>
        <li>Two businesses sign each invoice. It is registered on chain.</li>
        <li>The agent watches for invoices, finds a circle of up to four, and asks the ClearingHouse contract for the net amounts.</li>
        <li>It simulates the payment first. If balance, allowance or policy fail, nothing is sent.</li>
        <li>It signs an account-abstraction order (ERC-4337 v0.7) with a limited session key and sends it to the bundler.</li>
        <li>The contract recomputes the nets itself, pays exactly those, and marks every invoice settled in one transaction.</li>
      </ol>

      <h2>What the agent cannot do</h2>
      <ul>
        <li>It can call only <code>ClearingHouse.settle</code>. Any other target or function is refused by the account.</li>
        <li>It cannot pay more than the per-settlement or daily limit.</li>
        <li>It cannot change who gets paid: payees and amounts come from signed invoices.</li>
        <li>The owner can revoke the key at any time.</li>
      </ul>

      <h2>Errors, in plain words</h2>
      <dl className="errors">
        {Object.entries(ERRORS).map(([k, v]) => (
          <div key={k}><dt><code>{k}</code></dt><dd>{v}</dd></div>
        ))}
      </dl>

      <h2>Honest limits</h2>
      <ul>
        <li>Testnet only. tUSD8 has no value.</li>
        <li>There is no paymaster, so gas is paid in test QDAY. Nett does not claim gasless transactions.</li>
        <li>The business registry is our own ERC-8004-style adapter; the canonical one is not on this chain.</li>
        <li>The page reads from <code>deployments/aevum.json</code> and the latest agent run; without them it shows a labelled demo.</li>
      </ul>

      <p><Link href="/">Back to the dashboard</Link> · <a href={EXPLORER} target="_blank" rel="noreferrer">Aevum explorer</a></p>
    </main>
  );
}
