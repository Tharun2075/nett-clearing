// Prebuild: turn the live testnet receipts (../runs) and deployment (../deployments) into
// src/data/nett.json, the one file the page reads. Public addresses and hashes only, no keys.
// Missing inputs -> no file written, and the page falls back to the labelled demo fixture.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = path.resolve(web, "..");
const out = path.join(web, "src", "data", "nett.json");

const readJson = (p) => (existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : undefined);
const runsDir = path.join(root, "runs");
// Folder names start with the UTC time, so a plain sort is oldest -> newest.
const folders = existsSync(runsDir) ? readdirSync(runsDir).filter((f) => existsSync(path.join(runsDir, f, "receipt.json"))).sort() : [];
const load = (f) => (f ? readJson(path.join(runsDir, f, "receipt.json")) : undefined);
const stepsOf = (f) => load(f)?.steps ?? [];
// Newest folder of a kind whose receipt shows the story step finished (a crashed run is skipped).
const newest = (kind, ok, before = "~") =>
  folders.filter((f) => f.endsWith(`-${kind}`) && f < before && ok(stepsOf(f))).at(-1);

// The receipts that tell the demo story (see runs/README.md): the newest good run of each kind,
// and the invoices are the seed just before that settle run.
const RUNS = {};
RUNS.run = newest("run", (st) => st.some((s) => s.step === "settle" && s.txHash));
RUNS.invoices = RUNS.run && newest("seed", (st) => st.filter((s) => s.step === "invoice").length > 0, RUNS.run);
RUNS.attack = newest("attack", (st) => st.some((s) => s.step.startsWith("attack")));
RUNS.revoke = newest("revoke", (st) => st.some((s) => s.step === "revoke" && s.txHash) && st.some((s) => s.step === "replay"));
RUNS.retry = newest("retry-demo", (st) => st.some((s) => s.txHash));
const NAMES = { northwind: "Northwind", printhouse: "Printhouse", cargoco: "CargoCo" };

const receipt = (k) => load(RUNS[k]);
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
const presigned = revoke?.steps.some((s) => s.step === "pre-sign");
if (rev && replay) {
  const attempt = presigned
    ? "replay a settle order it signed before the owner revoked the key"
    : "settle again with a fresh order after the owner revoked the key";
  attacks.push({ name: reason(replay.result), attempt, result: plain(replay.result), txHash: rev.txHash });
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
