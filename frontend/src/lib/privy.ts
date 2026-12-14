"use client";

import { createConnector } from "wagmi";
import { numberToHex, type Address, type Chain } from "viem";
import type { ConnectedWallet } from "@privy-io/react-auth";

/**
 * Minimal wagmi connector that bridges a Privy embedded Ethereum wallet into the
 * existing wagmi architecture so `useAccount`, `useWriteContract` / `useTx`,
 * `usePublicClient`, `useSwitchChain`, etc. keep working unchanged.
 *
 * The connector does NOT authenticate the user -- that is handled by Privy
 * (`PrivyProvider` + the login page). It only exposes an already-created Privy
 * embedded wallet to wagmi as a regular connected account.
 *
 * A React bridge (`PrivyWalletBridge`) calls `setPrivyEmbeddedWallet` once the
 * Privy embedded wallet is ready, so this connector can surface it.
 */

interface EmbeddedWalletHolder {
  getWallet: () => ConnectedWallet | null;
}

let holder: EmbeddedWalletHolder | null = null;

/** Called by `PrivyWalletBridge` once a Privy embedded wallet is available. */
export function setPrivyEmbeddedWallet(holderValue: EmbeddedWalletHolder | null) {
  holder = holderValue;
}

/** Clears the holder on logout so the connector stops advertising a wallet. */
export function clearPrivyEmbeddedWallet() {
  holder = null;
}

export function getPrivyEmbeddedWallet(): ConnectedWallet | null {
  return holder?.getWallet() ?? null;
}

/** The wagmi connector instance added to the wagmi config. */
export const privyEmbeddedConnector = createConnector((config) => ({
  id: "privy-embedded",
  name: "Privy Embedded Wallet",
  type: "injected" as const,

  async connect({ chainId }: { chainId?: number; isReconnecting?: boolean; withCapabilities?: any } | undefined = {}): Promise<{ accounts: readonly Address[]; chainId: number }> {
    const wallet = holder?.getWallet();
    if (!wallet || wallet.type !== "ethereum") {
      throw new Error("No Privy embedded Ethereum wallet available. Log in with Google or Email first.");
    }
    const address = wallet.address as Address;
    const targetChainId = chainId ?? config.chains[0].id;
    return {
      accounts: [address] as readonly Address[],
      chainId: targetChainId,
    };
  },

  async disconnect() {
    // Privy session is managed by PrivyProvider/logout, not by wagmi disconnect.
    // wagmi-side: just forget the account.
  },

  async getAccounts() {
    const wallet = holder?.getWallet();
    return wallet && wallet.type === "ethereum" ? [wallet.address as Address] : [];
  },

  async getProvider() {
    const wallet = holder?.getWallet();
    if (!wallet || wallet.type !== "ethereum") {
      throw new Error("No Privy embedded Ethereum wallet available.");
    }
    return wallet.getEthereumProvider();
  },

  async getChainId() {
    const wallet = holder?.getWallet();
    if (!wallet || wallet.type !== "ethereum") {
      throw new Error("No Privy embedded Ethereum wallet available.");
    }
    const provider = await wallet.getEthereumProvider();
    const hex = await provider.request({ method: "eth_chainId" });
    return Number(hex);
  },

  async switchChain({ chainId }: { chainId: number }): Promise<Chain> {
    const wallet = holder?.getWallet();
    if (!wallet || wallet.type !== "ethereum") {
      throw new Error("No Privy embedded Ethereum wallet available.");
    }
    const provider = await wallet.getEthereumProvider();
    await provider.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: numberToHex(chainId) }],
    });
    return config.chains[0];
  },

  onAccountsChanged: () => {},
  onChainChanged: () => {},
  onDisconnect: () => {},

  async isAuthorized() {
    return !!holder?.getWallet();
  },
}));

/**
 * Returns the Privy embedded wallet address if one is registered, throwing a
 * user-friendly error otherwise. Used by the login page before auto-connecting.
 */
export function requirePrivyEmbeddedWallet(): { address: `0x${string}` } {
  const wallet = holder?.getWallet();
  if (!wallet || wallet.type !== "ethereum") {
    throw new Error("No Privy embedded Ethereum wallet available yet. Keep the page open while the wallet is created.");
  }
  return { address: wallet.address as Address };
}
