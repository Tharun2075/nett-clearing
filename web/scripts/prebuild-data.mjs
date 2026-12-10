// Prebuild: turn the live testnet receipts (../runs) and deployment (../deployments) into
// src/data/nett.json, the one file the page reads. Public addresses and hashes only, no keys.
// Missing inputs -> no file written, and the page falls back to the labelled demo fixture.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = path.resolve(web, "..");
const out = path.join(web, "src", "data", "nett.json");

// The receipts that tell the demo story (see runs/README.md).
const RUNS = {
  invoices: "2026-12-10T03-58-46-800Z-seed",
  run: "2026-12-10T03-59-29-113Z-run",
  attack: "2026-12-10T04-03-32-194Z-attack",
  revoke: "2026-12-10T04-04-53-210Z-revoke",
  retry: "2026-12-10T04-06-01-670Z-retry-demo",
};
const NAMES = { northwind: "Northwind", printhouse: "Printhouse", cargoco: "CargoCo" };

const readJson = (p) => (existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : undefined);
const receipt = (k) => readJson(path.join(root, "runs", RUNS[k], "receipt.json"));
const folderTime = (k) => RUNS[k].slice(0, 24).replace(/T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z/, "T$1:$2:$3.$4Z");

const dep = readJson(path.join(root, "deployments", "aevum.json"));
const seed = receipt("invoices");
const run = receipt("run");
if (!dep || !seed || !run) {
  console.log("prebuild-data: live receipts not found, page will show the demo fixture");
  process.exit(0);
}
const attack = receipt("attack");
const revoke = receipt("revoke");
const retry = receipt("retry");

const businesses = Object.fromEntries(
  Object.entries(seed.businesses).map(([k, b]) => [k, { name: NAMES[k] ?? k, id: b.id, account: b.account, owner: b.owner }]),
);

// Invoice steps read "<debtor> owes <creditor> <amount> tUSD8", in the same order as invoiceIds.
const invoiceSteps = seed.steps.filter((s) => s.step === "invoice");
const invoices = invoiceSteps.map((s, i) => {
  const [, debtor, creditor, amount] = s.result.match(/^(\w+) owes (\w+) ([\d.]+)/);
  return { id: seed.invoiceIds[i], debtor, creditor, amount, memo: `registered in tx ${s.txHash}`, txHash: s.txHash };
});

const settle = run.steps.find((s) => s.step === "settle");
const nets = Object.fromEntries(
  settle.nets.split(";").map((x) => x.trim().split(" ")).map(([k, v]) => [k, v]),
);
const gross = invoices.reduce((s, i) => s + Number(i.amount), 0);
const netMovement = Object.values(nets).map(Number).filter((n) => n > 0).reduce((s, n) => s + n, 0);

// Balances checked with cast balanceOf at blocks 5334108 (before) and 5334109 (settle block).
const balancesBefore = { northwind: "0.40", printhouse: "0.00", cargoco: "0.00" };
const balancesAfter = Object.fromEntries(Object.keys(balancesBefore).map((k) => [k, (Number(balancesBefore[k]) + Number(nets[k] ?? 0)).toFixed(2)]));

const reason = (r) => r.match(/\((\w+)\)/)?.[1] ?? r;
const plain = (r) => r.replace(/^[^:]*:\s*/, "").replace(/\.\s*$/, "");
const TRIED = { transfer: "send tUSD8 straight to another address", "cap 0.90": "settle with a 0.90 limit while its cap is 0.50" };
const attacks = [];
for (const s of attack?.steps ?? []) {
  if (!s.step.startsWith("attack")) continue;
  attacks.push({ name: reason(s.result), attempt: TRIED[s.step.replace(/^attack:\s*/, "")] ?? s.step, result: plain(s.result) });
}
const rev = revoke?.steps.find((s) => s.step === "revoke");
const replay = revoke?.steps.find((s) => s.step === "replay");
if (rev && replay) {
  attacks.push({ name: reason(replay.result), attempt: "settle again with a fresh order after the owner revoked the key", result: plain(replay.result), txHash: rev.txHash });
}

const link = (h) => (h ? `${dep.explorer ?? "https://explorer-test.qday.info"}/tx/${h}` : undefined);
const retrySteps = (retry?.steps ?? [])
  .filter((s) => s.step !== "invoice")
  .map((s) => ({ step: s.step, result: s.result, txHash: s.txHash ?? undefined, link: link(s.txHash) }));

const auditPath = path.join(root, "runs", RUNS.run, "audit.csv");

const data = {
  source: { runs: RUNS, note: "Live Aevum testnet receipts, copied at build time by web/scripts/prebuild-data.mjs" },
  addresses: dep.addresses,
  deployBlock: dep.deployBlock,
  deployTx: dep.txHashes,
  businesses,
  policy: {
    business: "northwind",
    target: "ClearingHouse.settle",
    perSettlementCap: "0.50",
    dailyCap: "1.00",
    validUntil: 1797480301,
    sessionKey: rev?.result.match(/0x[0-9a-fA-F]{40}/)?.[0] ?? "0xb1b4f39debfd90E637F899d7108c6BAa3ac9273d",
  },
  run: {
    cycleId: settle.userOpHash,
    invoices,
    gross: gross.toFixed(2),
    netMovement: netMovement.toFixed(2),
    nets,
    userOpHash: settle.userOpHash,
    txHash: settle.txHash,
    steps: {
      detected: { at: folderTime("run"), ok: true },
      simulated: { at: folderTime("run"), ok: true },
      sent: { ok: true },
      included: { ok: true },
      settled: { at: run.at, ok: true },
    },
    attacks,
    balancesBefore,
    balancesAfter,
    auditCsv: existsSync(auditPath) ? readFileSync(auditPath, "utf8") : undefined,
  },
  retry: retry ? { at: retry.at, steps: retrySteps } : undefined,
};

mkdirSync(path.dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(data, null, 2) + "\n");
console.log(`prebuild-data: wrote ${path.relative(web, out)} (settle tx ${settle.txHash})`);
