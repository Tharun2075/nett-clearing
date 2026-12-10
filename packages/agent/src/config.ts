import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, http, type Address, type Hex, type PublicClient, type Transport, type Chain } from "viem";
import { aevumTestnet, aevumFork, TUSD8_ADDRESS } from "@aevum-kit/aevum";

/** Live Aevum facts (SPEC "Chain (verified)"). */
export const ENTRY_POINT_07: Address = "0x0000000071727De22E5E9d8BAf0edAc6f37da032";
export const SIMPLE_ACCOUNT_FACTORY: Address = "0x05421d7B82bb1Eab471C31Ba516a7359506fc243";
export const BUNDLER_URL = process.env.NETT_BUNDLER_URL ?? "https://bundler.qday.info";
export const RPC_URL = process.env.NETT_RPC_URL ?? "https://rpc-test.qday.info";
export const EXPLORER = "https://explorer-test.qday.info";
export const TUSD8: Address = (process.env.NETT_TUSD8 as Address | undefined) ?? TUSD8_ADDRESS;
/** Legacy gas price used for plain EOA transactions. */
export const GAS_PRICE = 1_000_000_000n;

export const chain = process.env.NETT_RPC_URL?.includes("127.0.0.1:8555") ? aevumFork : aevumTestnet;

export function txLink(hash: Hex | string): string {
  return `${EXPLORER}/tx/${hash}`;
}
export function addressLink(a: Address | string): string {
  return `${EXPLORER}/address/${a}`;
}

export type Client = PublicClient<Transport, Chain>;
export function publicClient(): Client {
  return createPublicClient({ chain, transport: http(RPC_URL, { retryCount: 3, timeout: 20_000 }) }) as Client;
}

/** Repo root (build/nett). */
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

export interface Deployments {
  chainId: number;
  deployBlock: number | string;
  contracts: {
    BusinessRegistry: Address;
    InvoiceBook: Address;
    ClearingHouse: Address;
    NettAccountFactory?: Address;
    [k: string]: Address | undefined;
  };
  /** Optional: business id label -> { id, account, signer }. */
  businesses?: Record<string, { id: Hex; account: Address; signer?: Address; owner?: Address }>;
  [k: string]: unknown;
}

/** deployments/aevum.json is the single source of addresses (SPEC). */
export function loadDeployments(path = process.env.NETT_DEPLOYMENTS ?? resolve(REPO_ROOT, "deployments/aevum.json")): Deployments {
  if (!existsSync(path)) {
    throw new Error(`No deployments file at ${path}. Deploy the contracts first (make deploy-aevum).`);
  }
  const raw = JSON.parse(readFileSync(path, "utf8"));
  // Accept both { contracts: {...} } and a flat { BusinessRegistry: "0x..", ... } layout.
  const contracts = { ...(raw.contracts ?? raw.addresses ?? raw) };
  // aevum.json uses camelCase keys (businessRegistry); the agent uses the contract names.
  for (const [k, v] of Object.entries(contracts)) {
    const pascal = k.charAt(0).toUpperCase() + k.slice(1);
    if (!(pascal in contracts)) contracts[pascal] = v;
  }
  for (const k of ["BusinessRegistry", "InvoiceBook", "ClearingHouse"]) {
    const v = contracts[k];
    const addr = typeof v === "string" ? v : v?.address;
    if (!addr) throw new Error(`deployments/aevum.json is missing ${k}`);
    contracts[k] = addr;
  }
  for (const [k, v] of Object.entries(contracts)) {
    if (v && typeof v === "object" && "address" in (v as object)) contracts[k] = (v as { address: Address }).address;
  }
  return { ...raw, chainId: raw.chainId ?? chain.id, deployBlock: raw.deployBlock ?? raw.startBlock ?? 0, contracts };
}

/** Read a private key from an env var. Never logged, never written to disk. */
export function keyFromEnv(name: string): Hex {
  const v = process.env[name];
  if (!v) throw new Error(`Set ${name} (e.g. ${name}=$(secret-get aevum-testnet agent)). The key is never printed or stored.`);
  return (v.startsWith("0x") ? v : `0x${v}`) as Hex;
}
