import { CHAIN_NAMESPACES, Web3AuthNoModal, WEB3AUTH_NETWORK, authConnector, type CustomChainConfig } from "@web3auth/no-modal";
import { CHAIN, EXPLORER, RPC_URL } from "./chain";

/**
 * Optional "Continue with Google" sign-in, powered by Web3Auth. It creates a wallet for the
 * person from their Google account (an "embedded" wallet: Web3Auth and the person's device each
 * hold a key share, so neither Web3Auth nor this app can move funds alone). Entirely separate
 * from, and additional to, connecting an existing wallet like MetaMask.
 *
 * Needs a free Client ID from https://dashboard.web3auth.io (Plug and Play project, Sapphire
 * Devnet network to match the constant below). Until NEXT_PUBLIC_WEB3AUTH_CLIENT_ID is set, this
 * stays switched off and the rest of the app is unaffected.
 */
export const WEB3AUTH_CLIENT_ID = process.env.NEXT_PUBLIC_WEB3AUTH_CLIENT_ID || null;
export const WEB3AUTH_ENABLED = !!WEB3AUTH_CLIENT_ID;

const web3AuthChain: CustomChainConfig = {
  chainNamespace: CHAIN_NAMESPACES.EIP155,
  chainId: `0x${CHAIN.id.toString(16)}`,
  rpcTarget: RPC_URL,
  displayName: CHAIN.name,
  ticker: CHAIN.nativeCurrency.symbol,
  tickerName: CHAIN.nativeCurrency.name,
  blockExplorerUrl: EXPLORER || "",
  decimals: CHAIN.nativeCurrency.decimals,
  logo: "",
};

let instance: Web3AuthNoModal | null = null;

/** One shared instance for the whole app (Web3Auth keeps its own session state; a second instance would fight the first over it). */
export function getWeb3Auth(): Web3AuthNoModal {
  if (!WEB3AUTH_CLIENT_ID) throw new Error("NEXT_PUBLIC_WEB3AUTH_CLIENT_ID is not set");
  if (!instance) {
    instance = new Web3AuthNoModal({
      clientId: WEB3AUTH_CLIENT_ID,
      // Sapphire Devnet is Web3Auth's free tier, meant for exactly this kind of test-network app.
      web3AuthNetwork: WEB3AUTH_NETWORK.SAPPHIRE_DEVNET,
      chains: [web3AuthChain],
      defaultChainId: web3AuthChain.chainId,
      // Only the Auth connector (social/email login). External wallets (MetaMask, etc.) are
      // handled by our own wagmi connectors in lib/wagmi.ts, so we don't add them here too.
      connectors: [authConnector()],
    });
  }
  return instance;
}

let ready: Promise<Web3AuthNoModal> | null = null;

/** Initialises Web3Auth at most once, the first time anything needs it. Times out after 15s so a failed load doesn't leave the connect spinner spinning forever. */
export function initWeb3Auth(): Promise<Web3AuthNoModal> {
  if (!ready) {
    const w = getWeb3Auth();
    const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Web3Auth init timed out")), 15_000));
    ready = Promise.race([w.init().then(() => w), timeout]);
  }
  return ready;
}

export interface GoogleProfile {
  name: string | null;
  email: string | null;
  profileImage: string | null;
}

/** Best-effort profile for a friendlier header ("Signed in as Priya"). Never throws. */
export async function getGoogleProfile(): Promise<GoogleProfile | null> {
  try {
    const w = getWeb3Auth();
    if (!w.connected) return null;
    const info = (await w.getUserInfo()) as { name?: string; email?: string; profileImage?: string } | undefined;
    if (!info) return null;
    return { name: info.name ?? null, email: info.email ?? null, profileImage: info.profileImage ?? null };
  } catch {
    return null;
  }
}
