/**
 * ERC-4337 v0.7 plumbing for NettAccount (format: work/USEROP-FORMAT.md).
 * REUSE: packing, userOpHash, gas estimation and receipt polling -> viem/account-abstraction (MIT).
 * Own code here is only the NettAccount wiring: owner and session keys both sign a plain 65-byte personal_sign.
 */
import {
  decodeFunctionData,
  encodeFunctionData,
  http,
  type Address,
  type Chain,
  type Hex,
  type LocalAccount,
  type PublicClient,
  type Transport,
} from "viem";
import {
  createBundlerClient,
  entryPoint07Abi,
  getUserOperationHash,
  toSmartAccount,
  type SmartAccount,
  type UserOperationReceipt,
} from "viem/account-abstraction";
import { nettAccountAbi, nettAccountFactoryAbi } from "./abi";
import { BUNDLER_URL, ENTRY_POINT_07, GAS_PRICE } from "./config";

export type SignMode = "owner" | "session";

const DUMMY_ECDSA: Hex = `0x${"ff".repeat(64)}1c`;

export function bundlerClient(client: PublicClient<Transport, Chain>, account?: SmartAccount) {
  return createBundlerClient({ client, account, transport: http(BUNDLER_URL) });
}

/** rundler wants priority >= its rundler_maxPriorityFeePerGas; Aevum base fee is tiny, gas price 1 gwei. */
export async function bundlerFees(_client?: unknown): Promise<{ maxFeePerGas: bigint; maxPriorityFeePerGas: bigint }> {
  let suggested = 20_000n;
  try {
    const res = await fetch(BUNDLER_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "rundler_maxPriorityFeePerGas", params: [] }),
    });
    const j = (await res.json()) as { result?: Hex };
    if (j.result) suggested = BigInt(j.result);
  } catch {
    /* keep default */
  }
  const maxPriorityFeePerGas = suggested * 2n;
  return { maxPriorityFeePerGas, maxFeePerGas: GAS_PRICE + maxPriorityFeePerGas };
}

export interface NettAccountArgs {
  client: PublicClient<Transport, Chain>;
  /** Key that signs: the account owner (mode owner) or the session key (mode session). */
  signer: LocalAccount;
  mode: SignMode;
  /** Known account address; otherwise derived from factory.getAddress(owner, salt). */
  address?: Address;
  factory?: Address;
  owner?: Address;
  salt?: bigint;
}

/** viem SmartAccount for NettAccount with owner or session signatures. */
export async function toNettAccount(a: NettAccountArgs): Promise<SmartAccount> {
  const { client, signer, mode, factory, salt = 0n } = a;
  const owner = a.owner ?? (mode === "owner" ? signer.address : undefined);
  let address = a.address;
  if (!address) {
    if (!factory || !owner) throw new Error("NettAccount: need address, or factory + owner");
    address = (await client.readContract({ address: factory, abi: nettAccountFactoryAbi, functionName: "getAddress", args: [owner, salt] })) as Address;
  }
  // NettAccount recovers the signer from a plain 65-byte ECDSA signature (owner or session key alike).
  const wrap = (sig: Hex): Hex => sig;

  return toSmartAccount({
    client,
    entryPoint: { abi: entryPoint07Abi, address: ENTRY_POINT_07, version: "0.7" },
    async getAddress() {
      return address!;
    },
    async encodeCalls(calls) {
      if (calls.length === 1) {
        const c = calls[0]!;
        return encodeFunctionData({ abi: nettAccountAbi, functionName: "execute", args: [c.to, c.value ?? 0n, c.data ?? "0x"] });
      }
      if (mode === "session") throw new Error("session key may send one settle call only");
      return encodeFunctionData({
        abi: nettAccountAbi,
        functionName: "executeBatch",
        args: [calls.map((c) => c.to), calls.map((c) => c.value ?? 0n), calls.map((c) => c.data ?? "0x")],
      });
    },
    async decodeCalls(data) {
      const d = decodeFunctionData({ abi: nettAccountAbi, data });
      if (d.functionName === "execute") {
        const [to, value, fn] = d.args as [Address, bigint, Hex];
        return [{ to, value, data: fn }];
      }
      if (d.functionName === "executeBatch") {
        const [to, value, fn] = d.args as [Address[], bigint[], Hex[]];
        return to.map((t, i) => ({ to: t, value: value[i]!, data: fn[i]! }));
      }
      throw new Error("not an execute call");
    },
    async getFactoryArgs() {
      const code = await client.getCode({ address: address! });
      if ((code && code !== "0x") || !factory || !owner) return { factory: undefined, factoryData: undefined };
      return { factory, factoryData: encodeFunctionData({ abi: nettAccountFactoryAbi, functionName: "createAccount", args: [owner, salt] }) };
    },
    async getStubSignature() {
      return wrap(DUMMY_ECDSA);
    },
    async signMessage({ message }) {
      return wrap(await signer.signMessage({ message }));
    },
    async signTypedData(td) {
      return wrap(await signer.signTypedData(td as Parameters<LocalAccount["signTypedData"]>[0]));
    },
    async signUserOperation(op) {
      const { chainId = client.chain.id, ...userOperation } = op;
      const hash = getUserOperationHash({
        chainId,
        entryPointAddress: ENTRY_POINT_07,
        entryPointVersion: "0.7",
        userOperation: { ...userOperation, sender: address! },
      });
      return wrap(await signer.signMessage({ message: { raw: hash } }));
    },
  });
}

export interface SendResult {
  userOpHash: Hex;
  txHash: Hex;
  success: boolean;
  actualGasUsed: bigint;
  receipt: UserOperationReceipt;
  resubmitted: boolean;
}

/**
 * Send one call as a UserOperation and wait for it. Idempotent retry: before resubmitting after
 * a timeout or transport error, check (1) the receipt of the previous userOpHash and
 * (2) `alreadyDone()` (e.g. InvoiceBook.status == Settled). Never sends a second op if either says done.
 */
export async function sendCall(opts: {
  client: PublicClient<Transport, Chain>;
  account: SmartAccount;
  to: Address;
  data: Hex;
  alreadyDone?: () => Promise<boolean>;
  attempts?: number;
  timeoutMs?: number;
}): Promise<SendResult> {
  const { client, account, to, data, alreadyDone, attempts = 2, timeoutMs = 120_000 } = opts;
  const bundler = bundlerClient(client, account);
  let last: Hex | undefined;
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    if (last) {
      const prev = await bundler.getUserOperationReceipt({ hash: last }).catch(() => undefined);
      if (prev) return toResult(last, prev, i > 0);
      if (alreadyDone && (await alreadyDone())) throw new Error("already settled on chain by an earlier attempt; not resubmitting");
    }
    try {
      const fees = await bundlerFees();
      last = await bundler.sendUserOperation({ account, calls: [{ to, data, value: 0n }], ...fees });
      const r = await bundler.waitForUserOperationReceipt({ hash: last, timeout: timeoutMs, pollingInterval: 2_000 });
      return toResult(last, r, i > 0);
    } catch (e) {
      lastErr = e;
      // Validation / revert errors are final: retrying would fail the same way.
      if (!isTransient(e)) throw e;
    }
  }
  throw lastErr;
}

function toResult(userOpHash: Hex, r: UserOperationReceipt, resubmitted: boolean): SendResult {
  return { userOpHash, txHash: r.receipt.transactionHash, success: r.success, actualGasUsed: r.actualGasUsed, receipt: r, resubmitted };
}

export function isTransient(e: unknown): boolean {
  const m = String((e as { message?: string })?.message ?? e);
  return /timed? ?out|WaitForUserOperationReceiptTimeout|fetch failed|ECONNRESET|socket|503|502|replacement underpriced/i.test(m);
}

/** EntryPoint nonce for a nonce key (key 0 by default); the value already carries the key in its top 192 bits. */
export async function entryPointNonce(client: PublicClient<Transport, Chain>, sender: Address, key = 0n): Promise<bigint> {
  return client.readContract({ address: ENTRY_POINT_07, abi: entryPoint07Abi, functionName: "getNonce", args: [sender, key] });
}
