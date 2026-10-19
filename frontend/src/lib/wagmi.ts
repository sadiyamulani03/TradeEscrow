import { createConfig, http } from "wagmi";
import { coinbaseWallet, injected, walletConnect } from "wagmi/connectors";
import { CHAIN, RPC_URL } from "./chain";
import { googleConnector } from "./web3authConnector";
import { WEB3AUTH_ENABLED } from "./web3auth";

// A WalletConnect project ID is free from https://cloud.reown.com and lets phone wallets
// connect by QR code. Without one, WalletConnect is simply left out of the picker below.
const WALLETCONNECT_PROJECT_ID = process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID || null;

export const connectors = [
  injected(), // any installed EIP-6963 wallet (MetaMask, Rabby, Brave, mobile in-app browsers, ...)
  coinbaseWallet({ appName: "TradeEscrow" }),
  ...(WALLETCONNECT_PROJECT_ID ? [walletConnect({ projectId: WALLETCONNECT_PROJECT_ID, showQrModal: true })] : []),
  ...(WEB3AUTH_ENABLED ? [googleConnector()] : []),
];

export const wagmiConfig = createConfig({
  chains: [CHAIN],
  connectors,
  transports: { [CHAIN.id]: http(RPC_URL) } as Record<number, ReturnType<typeof http>>,
  ssr: true,
});
