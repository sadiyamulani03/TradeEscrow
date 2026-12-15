"use client";

import { createContext, useCallback, useContext, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { WagmiProvider } from "wagmi";
import { useAccount, useConnect } from "wagmi";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PrivyProvider, usePrivy, useWallets, getEmbeddedConnectedWallet } from "@privy-io/react-auth";
import { wagmiConfig } from "@/lib/wagmi";
import { CHAIN } from "@/lib/chain";
import { setPrivyEmbeddedWallet, clearPrivyEmbeddedWallet, privyEmbeddedConnector } from "@/lib/privy";
import { ToastProvider } from "./Toast";
import { SessionProvider } from "./Session";

const PRIVY_APP_ID = process.env.NEXT_PUBLIC_PRIVY_APP_ID;

/** Detect a common misconfiguration where NEXT_PUBLIC_PRIVY_APP_ID is set to a
 * base64-encoded JSON blob instead of a plain-text Privy App ID. Privy would
 * throw during client initialization, crashing the whole page. Return false so
 * the app falls back to running without embedded wallets. */
function isMisconfiguredPrivyAppId(value: string | undefined): boolean {
  if (!value) return false;
  try {
    // atob is available in browsers; Buffer is available in Node.js (SSR).
    const decoded = typeof atob === "function" ? atob(value) : Buffer.from(value, "base64").toString("utf8");
    return decoded.trim().startsWith("{") || decoded.trim().startsWith("[");
  } catch {
    return false;
  }
}

const privyEnabled = PRIVY_APP_ID && !isMisconfiguredPrivyAppId(PRIVY_APP_ID);

/** Context that provides a Privy logout function. Always available (null when
 * Privy is not configured), so ConnectButton can use useContext without
 * violating the Rules of Hooks. */
interface PrivyCtxValue {
  logout: () => void;
}
const PrivyCtx = createContext<PrivyCtxValue | null>(null);

/** Always calls usePrivy() at the top level. Only rendered inside PrivyProvider
 * when Privy is configured, so usePrivy never throws. Provides a logout
 * function to consumers via context. */
function PrivyCtxProvider({ children }: { children: ReactNode }) {
  const privy = usePrivy();
  const logout = useCallback(() => {
    try { privy.logout(); } catch { /* best effort */ }
  }, [privy]);
  return <PrivyCtx.Provider value={{ logout }}>{children}</PrivyCtx.Provider>;
}

/**
 * Bridges Privy authentication + embedded wallet into wagmi.
 *
 * Once Privy reports an authenticated user with a ready embedded Ethereum wallet,
 * the wallet is registered with the wagmi connector and `useConnect` is called so
 * the rest of the app (`useAccount`, `useTx`, ...) sees the embedded wallet as the
 * connected account -- exactly like a MetaMask connection, but with no extension.
 */
function PrivyWalletBridge() {
  const { ready: privyReady, authenticated } = usePrivy();
  const { ready: walletsReady, wallets } = useWallets();
  const { connect, connectAsync } = useConnect();
  const { isConnected, connector } = useAccount();

  const connectedViaPrivy = isConnected && connector?.id === "privy-embedded";
  const connectedViaOther = isConnected && !connectedViaPrivy;

  useEffect(() => {
    console.debug("[TradeEscrow] PrivyWalletBridge effect", {
      privyReady, authenticated, walletsReady,
      connectedViaPrivy, connectedViaOther,
      embeddedWalletExists: getEmbeddedConnectedWallet(wallets) !== null,
    });
    if (!privyReady || !authenticated || !walletsReady) return;
    // Don't auto-connect the Privy embedded wallet if the user already has an
    // external wallet (MetaMask, etc.) connected -- that would replace it.
    if (connectedViaOther) return;
    const embedded = getEmbeddedConnectedWallet(wallets);
    if (!embedded) {
      console.debug("[TradeEscrow] PrivyWalletBridge: no embedded wallet yet, waiting");
      return;
    }
    setPrivyEmbeddedWallet({ getWallet: () => embedded });

    if (!connectedViaPrivy) {
      console.debug("[TradeEscrow] PrivyWalletBridge: attempting connectAsync");
      connectAsync({ connector: privyEmbeddedConnector }).then(() => {
        console.debug("[TradeEscrow] PrivyWalletBridge: connectAsync succeeded");
      }).catch((err: unknown) => {
        // Swallow transient connect errors (e.g. user not yet fully provisioned);
        // the wallet is still advertised to wagmi and will connect on retry.
        console.debug("[TradeEscrow] PrivyWalletBridge: connectAsync failed", (err as Error)?.message ?? err);
      });
    }
  }, [privyReady, authenticated, walletsReady, wallets, connectedViaPrivy, connectedViaOther, connect]);

  useEffect(() => {
    return () => clearPrivyEmbeddedWallet();
  }, []);

  return null;
}

export function Providers({ children }: { children: ReactNode }) {
  const [qc] = useState(() => new QueryClient({ defaultOptions: { queries: { staleTime: 2_000, retry: 1, refetchOnWindowFocus: true } } }));

  const privyConfig = PRIVY_APP_ID
    ? {
        embeddedWallets: {
          ethereum: { createOnLogin: "users-without-wallets" as const },
        },
        supportedChains: [CHAIN],
        defaultChain: CHAIN,
      }
    : undefined;

  // PrivyProvider must always be mounted so every component calling a Privy hook
  // (usePrivy, useWallets, useLoginWithOAuth, useLoginWithEmail, ...) renders
  // inside a valid Privy context. Mounting it during SSR is intentional: it only
  // provides the React context; the IndexedDB-backed embedded-wallet client is
  // initialized lazily by Privy on the client, never during server rendering.
  // WagmiProvider (ssr: true) stays SSR-compatible and wraps PrivyProvider.
  if (!privyEnabled) {
    // No configured Privy App ID: show a clear configuration error instead of
    // rendering Privy hooks, which would throw at runtime.
    return (
      <WagmiProvider config={wagmiConfig}>
        <QueryClientProvider client={qc}>
          <div className="mx-auto max-w-md px-6 py-12 text-center text-steel">
            <h2 className="text-lg font-medium">TradeEscrow is not configured</h2>
            <p className="mt-2 text-sm">
              Set <code>NEXT_PUBLIC_PRIVY_APP_ID</code> to enable Privy login
              (Google / Email OTP) and embedded Ethereum wallets.
            </p>
          </div>
        </QueryClientProvider>
      </WagmiProvider>
    );
  }

  return (
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={qc}>
        <PrivyProvider appId={PRIVY_APP_ID!} config={privyConfig}>
          <PrivyCtxProvider>
            <ToastProvider>
              <SessionProvider>
                <PrivyWalletBridge />
                {children}
              </SessionProvider>
            </ToastProvider>
          </PrivyCtxProvider>
        </PrivyProvider>
      </QueryClientProvider>
    </WagmiProvider>
  );
}

export function usePrivyCtx() {
  return useContext(PrivyCtx);
}
