import raw from "./onchain-attack.json";
import { isHash } from "./nett";

export interface OnchainAttack { txHash: string; reason: string; link: string }

/** The mined, reverted attack tx (written by the agent side into onchain-attack.json). Null while that file is empty. */
export function onchainAttack(): OnchainAttack | null {
  const r = (raw ?? {}) as Partial<Record<keyof OnchainAttack, unknown>>;
  const txHash = typeof r.txHash === "string" ? r.txHash : "";
  if (!isHash(txHash)) return null;
  return { txHash, reason: typeof r.reason === "string" ? r.reason : "", link: typeof r.link === "string" ? r.link : "" };
}
