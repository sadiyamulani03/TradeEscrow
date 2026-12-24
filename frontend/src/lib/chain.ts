import { baseSepolia, foundry, polygonAmoy, sepolia } from "viem/chains";
import type { Chain } from "viem";

const SUPPORTED: Record<number, Chain> = {
  [polygonAmoy.id]: polygonAmoy,
  [sepolia.id]: sepolia,
  [baseSepolia.id]: baseSepolia,
  [foundry.id]: foundry,
};

/** Detect env vars that were accidentally set to base64-encoded JSON (e.g. in
 * the Vercel dashboard) instead of plain-text values. Returns the fallback so
 * the app keeps working. */
function envOrFallback<T>(raw: string | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    // atob is available in browsers; Buffer is available in Node.js (SSR).
    const decoded = typeof atob === "function" ? atob(raw) : Buffer.from(raw, "base64").toString("utf8");
    if (decoded.trim().startsWith("{") || decoded.trim().startsWith("[")) {
      return fallback;
    }
  } catch {
    // Not valid base64; treat as a plain-text value.
  }
  return raw as unknown as T;
}

export const CHAIN_ID = Number(envOrFallback(process.env.NEXT_PUBLIC_CHAIN_ID, "80002"));
export const CHAIN: Chain = SUPPORTED[CHAIN_ID] ?? polygonAmoy;

const addr = (v: string | undefined) => (v && /^0x[0-9a-fA-F]{40}$/.test(v) ? (v as `0x${string}`) : null);
export const ESCROW = addr(process.env.NEXT_PUBLIC_ESCROW_ADDRESS);
export const TOKEN = addr(process.env.NEXT_PUBLIC_TOKEN_ADDRESS);
export const TRACEABILITY_ANCHOR = addr(process.env.NEXT_PUBLIC_TRACEABILITY_ANCHOR_ADDRESS);
export const IDENTITY_ARBITER_REGISTRY = addr(process.env.NEXT_PUBLIC_IDENTITY_ARBITER_REGISTRY_ADDRESS);
export const ESCROW_V2 = addr(process.env.NEXT_PUBLIC_ESCROW_V2_ADDRESS);
export const DEPLOYED = ESCROW !== null && TOKEN !== null;

export const RPC_URL = envOrFallback(process.env.NEXT_PUBLIC_RPC_URL, CHAIN.rpcUrls.default.http[0]!);
export const EXPLORER = (envOrFallback(process.env.NEXT_PUBLIC_EXPLORER_URL, CHAIN.blockExplorers?.default.url || "") || "").replace(/\/$/, "");
export const GAS_SYMBOL = CHAIN.nativeCurrency.symbol;
export const FAUCET_URL: string | null = CHAIN.id === polygonAmoy.id ? "https://faucet.polygon.technology/" : null;

export const explorerTx = (hash: string) => (EXPLORER ? `${EXPLORER}/tx/${hash}` : null);
export const explorerAddress = (a: string) => (EXPLORER ? `${EXPLORER}/address/${a}` : null);
