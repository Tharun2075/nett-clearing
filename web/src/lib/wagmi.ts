import { createConfig, http } from "wagmi";
import { injected } from "wagmi/connectors";
import { chain, RPC_URL } from "./nett";

// Read-only pages never need this; a wallet is only used for Revoke / Renew.
export const wagmiConfig = createConfig({
  chains: [chain],
  connectors: [injected()],
  transports: { [chain.id]: http(RPC_URL) },
  ssr: true,
});
