/**
 * attack-onchain: the agent's session key tries forbidden calls and each refusal is MINED as a failed tx.
 *
 * `nett-agent attack` stops at the bundler, so nothing reaches a block. Here the agent EOA acts as its own
 * bundler: it sends EntryPoint.handleOps with the signed session op and a fixed gas limit (no estimate),
 * so the tx lands in a block and reverts inside the account's validateUserOp. tUSD8 balances are read
 * before and after.
 *
 *   AGENT_PK=$(secret-get aevum-testnet agent) pnpm --filter @nett/agent attack-onchain
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  type Address,
  type Hex,
  BaseError,
  createWalletClient,
  decodeErrorResult,
  encodeFunctionData,
  erc20Abi,
  formatEther,
  http,
  keccak256,
  parseAbi,
  parseUnits,
  stringToHex,
} from "viem";
import { entryPoint07Abi, toPackedUserOperation, type UserOperation } from "viem/account-abstraction";
import { privateKeyToAccount } from "viem/accounts";
import { businessRegistryAbi, nettAccountAbi } from "./abi";
import { encodeSettle, tokenState } from "./chain";
import { chain, ENTRY_POINT_07, GAS_PRICE, keyFromEnv, loadDeployments, publicClient, REPO_ROOT, RPC_URL, TUSD8, txLink } from "./config";
import { fmt6 } from "./netting";
import { bundlerClient, bundlerFees, entryPointNonce, toNettAccount } from "./userop";

const LABELS = ["northwind", "printhouse", "cargoco"] as const;
const usd = (s: string) => parseUnits(s, 6);
const HANDLE_OPS_GAS = 800_000n; // fixed: no estimate, so the failing tx is still sent and mined
const NONCE_KEY = 0xa77ac0n; // own nonce lane, so the settle lane is untouched
const sessionAbi = parseAbi(["function sessionOf(address key) view returns ((address target, bytes4 selector, uint128 maxDebit, uint48 validUntil, bool revoked))"]);
const ATTACKER = "0x000000000000000000000000000000000000dEaD" as Address;

type Session = { target: Address; selector: Hex; maxDebit: bigint; validUntil: number; revoked: boolean };
type Row = { step: string; result: string; account?: Address; txHash?: Hex; status?: string; gasUsed?: string; block?: string; link?: string };

/** Revert bytes from a viem error (walks the cause chain). */
function revertData(e: unknown): Hex | undefined {
  let found: Hex | undefined;
  if (e instanceof BaseError)
    e.walk((x) => {
      const d = (x as { data?: unknown }).data;
      const hex = typeof d === "string" ? d : typeof (d as { data?: unknown })?.data === "string" ? (d as { data: string }).data : undefined;
      if (hex?.startsWith("0x") && hex.length >= 10) found = hex as Hex;
      return false;
    });
  return found;
}

/** "FailedOpWithRevert(0, AA23 reverted, CapExceeded)" from the EntryPoint revert bytes. */
function explain(data?: Hex): { outer: string; inner?: string } {
  if (!data) return { outer: "no revert data" };
  try {
    const o = decodeErrorResult({ abi: entryPoint07Abi, data });
    const args = (o.args ?? []) as readonly unknown[];
    let inner: string | undefined;
    if (o.errorName === "FailedOpWithRevert") {
      try {
        inner = decodeErrorResult({ abi: nettAccountAbi, data: args[2] as Hex }).errorName;
      } catch {
        inner = String(args[2]);
      }
    }
    return { outer: `${o.errorName}(${args[0]}, "${args[1]}"${inner ? `, ${inner}()` : ""})`, inner };
  } catch {
    return { outer: data.slice(0, 10) };
  }
}

async function main() {
  const client = publicClient();
  const d = loadDeployments();
  const agent = privateKeyToAccount(keyFromEnv("AGENT_PK"));
  const wallet = createWalletClient({ account: agent, chain, transport: http(RPC_URL) });
  const ch = d.contracts.ClearingHouse;
  const now = BigInt(Math.floor(Date.now() / 1000));

  const accounts = {} as Record<(typeof LABELS)[number], Address>;
  for (const l of LABELS)
    accounts[l] = (await client.readContract({ address: d.contracts.BusinessRegistry, abi: businessRegistryAbi, functionName: "resolve", args: [keccak256(stringToHex(`nett:${l}`))] }))[0];
  const sessions = {} as Record<(typeof LABELS)[number], Session>;
  for (const l of LABELS)
    sessions[l] = (await client.readContract({ address: accounts[l], abi: sessionAbi, functionName: "sessionOf", args: [agent.address] })) as Session;

  const balances = () => Promise.all(LABELS.map(async (l) => ({ label: l, account: accounts[l], tUSD8: fmt6((await tokenState(client, accounts[l], ch)).balance) })));
  const before = await balances();
  const gasBefore = await client.getBalance({ address: agent.address });
  const rows: Row[] = [];
  const log = (r: Row) => {
    rows.push(r);
    console.log(`  ${r.step.padEnd(28)} ${r.result}${r.link ? `\n  ${"".padEnd(28)} ${r.link}` : ""}`);
  };
  log({ step: "before", result: `${before.map((b) => `${b.label} ${b.tUSD8}`).join(" / ")} tUSD8; agent gas ${formatEther(gasBefore)} tQDAY` });
  for (const l of LABELS) {
    const s = sessions[l];
    const state = s.target === "0x0000000000000000000000000000000000000000" ? "none" : s.revoked ? "revoked" : Number(s.validUntil) < Number(now) ? "expired" : "live";
    log({ step: `session key on ${l}`, result: `${state}; cap ${fmt6(BigInt(s.maxDebit))} tUSD8; valid until ${new Date(Number(s.validUntil) * 1000).toISOString()}`, account: accounts[l] });
  }

  // The tries: over the cap on an account whose key is live; a settle after revoke; a raw transfer to an attacker.
  const live = LABELS.find((l) => sessions[l].target !== "0x0000000000000000000000000000000000000000" && !sessions[l].revoked && Number(sessions[l].validUntil) > Number(now));
  const revoked = LABELS.find((l) => sessions[l].revoked);
  const deadline = now + 600n;
  const tries: { step: string; label: (typeof LABELS)[number]; to: Address; data: Hex }[] = [];
  if (live) {
    const cap = BigInt(sessions[live].maxDebit);
    const over = cap < usd("0.90") ? usd("0.90") : cap + usd("0.01");
    tries.push({ step: `over cap (${fmt6(over)} > ${fmt6(cap)}) on ${live}`, label: live, to: ch, data: encodeSettle([keccak256(stringToHex("attack-onchain"))], over, deadline) });
    tries.push({ step: `transfer to 0x…dEaD from ${live}`, label: live, to: TUSD8, data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [ATTACKER, usd("0.40")] }) });
  }
  if (revoked) tries.push({ step: `settle after revoke on ${revoked}`, label: revoked, to: ch, data: encodeSettle([keccak256(stringToHex("attack-onchain"))], usd("0.40"), deadline) });
  if (!tries.length) log({ step: "skip", result: "no account has a live or revoked session key for this agent; run `nett-agent seed` first" });

  for (const t of tries) {
    const account = await toNettAccount({ client, signer: agent, mode: "session", address: accounts[t.label] });
    const bundler = bundlerClient(client, account);
    const op = await bundler.prepareUserOperation({
      account,
      calls: [{ to: t.to, data: t.data, value: 0n }],
      nonce: await entryPointNonce(client, accounts[t.label], NONCE_KEY),
      callGasLimit: 400_000n,
      verificationGasLimit: 300_000n,
      preVerificationGas: 80_000n,
      ...(await bundlerFees()),
    });
    const signed = { ...op, signature: await account.signUserOperation(op as Parameters<typeof account.signUserOperation>[0]) } as unknown as UserOperation;
    const data = encodeFunctionData({ abi: entryPoint07Abi, functionName: "handleOps", args: [[toPackedUserOperation(signed)], agent.address] });
    const hash = await wallet.sendTransaction({ to: ENTRY_POINT_07, data, gas: HANDLE_OPS_GAS, type: "legacy", gasPrice: GAS_PRICE, chain });
    const r = await client.waitForTransactionReceipt({ hash, timeout: 120_000 });
    // Name the reason: replay the same call on the state the tx ran against.
    let reason = { outer: "replay did not revert" } as { outer: string; inner?: string };
    try {
      await client.call({ account: agent.address, to: ENTRY_POINT_07, data, gas: HANDLE_OPS_GAS, blockNumber: r.blockNumber - 1n });
    } catch (e) {
      reason = explain(revertData(e));
    }
    log({
      step: t.step,
      result: r.status === "reverted" ? `mined and REVERTED on chain: ${reason.outer}` : `NOT reverted (status ${r.status}): check the contracts`,
      account: accounts[t.label],
      txHash: hash,
      status: r.status,
      gasUsed: r.gasUsed.toString(),
      block: r.blockNumber.toString(),
      link: txLink(hash),
    });
  }

  const after = await balances();
  const gasAfter = await client.getBalance({ address: agent.address });
  const same = before.every((b, i) => b.tUSD8 === after[i]!.tUSD8);
  log({ step: "after", result: `${after.map((b) => `${b.label} ${b.tUSD8}`).join(" / ")} tUSD8: ${same ? "UNCHANGED" : "CHANGED"}; agent paid ${formatEther(gasBefore - gasAfter)} tQDAY gas` });

  const dir = resolve(REPO_ROOT, "runs", `${new Date().toISOString().replace(/[:.]/g, "-")}-attack-onchain`);
  mkdirSync(dir, { recursive: true });
  const receipt = { command: "attack-onchain", chainId: chain.id, at: new Date().toISOString(), agent: agent.address, entryPoint: ENTRY_POINT_07, balancesBefore: before, balancesAfter: after, balancesUnchanged: same, steps: rows };
  writeFileSync(resolve(dir, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n");
  const cols = ["step", "result", "account", "txHash", "status", "gasUsed", "block", "link"] as const;
  const esc = (v?: string) => (v === undefined ? "" : /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  writeFileSync(resolve(dir, "audit.csv"), [cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n") + "\n");
  console.log(`\nrun saved: ${dir}/receipt.json, audit.csv`);
  if (!same || rows.some((r) => r.status === "success")) process.exitCode = 1;
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
