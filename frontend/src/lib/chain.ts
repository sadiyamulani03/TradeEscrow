import { baseSepolia, foundry, polygonAmoy, sepolia } from "viem/chains";
import type { Chain } from "viem";

const SUPPORTED: Record<number, Chain> = {
  [polygonAmoy.id]: polygonAmoy,
  [sepolia.id]: sepolia,
  [baseSepolia.id]: baseSepolia,
  [foundry.id]: foundry,
};

export const CHAIN_ID = Number(process.env.NEXT_PUBLIC_CHAIN_ID ?? 80002);
export const CHAIN: Chain = SUPPORTED[CHAIN_ID] ?? polygonAmoy;

const addr = (v: string | undefined) => (v && /^0x[0-9a-fA-F]{40}$/.test(v) ? (v as `0x${string}`) : null);
export const ESCROW = addr(process.env.NEXT_PUBLIC_ESCROW_ADDRESS);
export const TOKEN = addr(process.env.NEXT_PUBLIC_TOKEN_ADDRESS);
export const DEPLOYED = ESCROW !== null && TOKEN !== null;

export const RPC_URL = process.env.NEXT_PUBLIC_RPC_URL || CHAIN.rpcUrls.default.http[0]!;
export const EXPLORER = (process.env.NEXT_PUBLIC_EXPLORER_URL || CHAIN.blockExplorers?.default.url || "").replace(/\/$/, "");
export const GAS_SYMBOL = CHAIN.nativeCurrency.symbol;
export const FAUCET_URL: string | null = CHAIN.id === polygonAmoy.id ? "https://faucet.polygon.technology/" : null;

export const explorerTx = (hash: string) => (EXPLORER ? `${EXPLORER}/tx/${hash}` : null);
export const explorerAddress = (a: string) => (EXPLORER ? `${EXPLORER}/address/${a}` : null);
