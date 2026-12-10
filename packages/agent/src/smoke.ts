/**
 * H4 bundler smoke test: one owner-signed UserOperation through the live Aevum bundler,
 * using the live SimpleAccount v0.7 factory + EntryPoint v0.7. The agent key is read from
 * AGENT_PK (never printed). Usage: AGENT_PK=... tsx src/smoke.ts [--send]
 */
import { formatEther, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { toSimpleSmartAccount } from "permissionless/accounts";
import { ENTRY_POINT_07, SIMPLE_ACCOUNT_FACTORY, keyFromEnv, publicClient, txLink } from "./config";
import { bundlerClient, bundlerFees } from "./userop";

async function main() {
  const send = process.argv.includes("--send");
  const client = publicClient();
  const owner = privateKeyToAccount(keyFromEnv("AGENT_PK"));
  const account = await toSimpleSmartAccount({
    client,
    owner,
    factoryAddress: SIMPLE_ACCOUNT_FACTORY,
    entryPoint: { address: ENTRY_POINT_07, version: "0.7" },
    index: 0n,
  });
  const bal = await client.getBalance({ address: account.address });
  const code = await client.getCode({ address: account.address });
  console.log(JSON.stringify({ owner: owner.address, account: account.address, deployed: !!code && code !== "0x", balance: formatEther(bal) }));
  if (!send) return;
  const bundler = bundlerClient(client, account);
  const fees = await bundlerFees(client);
  const t0 = Date.now();
  // No-op: call the account's own owner with 0 value and empty data.
  const userOpHash: Hex = await bundler.sendUserOperation({
    account,
    calls: [{ to: owner.address, value: 0n, data: "0x" }],
    ...fees,
  });
  console.log(JSON.stringify({ userOpHash }));
  const r = await bundler.waitForUserOperationReceipt({ hash: userOpHash, timeout: 120_000, pollingInterval: 2_000 });
  console.log(
    JSON.stringify({
      success: r.success,
      txHash: r.receipt.transactionHash,
      link: txLink(r.receipt.transactionHash),
      actualGasUsed: r.actualGasUsed.toString(),
      actualGasCost: formatEther(r.actualGasCost),
      txGasUsed: r.receipt.gasUsed.toString(),
      seconds: (Date.now() - t0) / 1000,
      fees: { maxFeePerGas: fees.maxFeePerGas.toString(), maxPriorityFeePerGas: fees.maxPriorityFeePerGas.toString() },
    }),
  );
}

main().catch((e) => {
  console.error("SMOKE FAIL:", e?.shortMessage ?? e?.message ?? e);
  if (e?.details) console.error("details:", e.details);
  process.exit(1);
});
