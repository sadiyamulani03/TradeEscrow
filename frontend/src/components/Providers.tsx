"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { WagmiProvider, useAccount, useConnect, useDisconnect, http } from "wagmi";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createAppKit } from "@reown/appkit/react";
import { useAppKit } from "@reown/appkit/react";
import {
  getWagmiAdapter,
  appkitConfigured,
  metadata,
  networks,
  projectId,
} from "@/config/appkit";
import { CHAIN } from "@/lib/chain";
import { ToastProvider } from "./Toast";
import { SessionProvider } from "./Session";

/** Wagmi connectors used when AppKit is not configured (no Reown Project ID). */
import { injected, coinbaseWallet, walletConnect } from "wagmi/connectors";
import { createConfig } from "wagmi";

const WALLETCONNECT_PROJECT_ID =
  process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID || null;

const fallbackConnectors = [
  injected(),
  coinbaseWallet({ appName: "TradeEscrow" }),
  ...(WALLETCONNECT_PROJECT_ID
    ? [
        walletConnect({
          projectId: WALLETCONNECT_PROJECT_ID,
          showQrModal: true,
        }),
      ]
    : []),
];

const fallbackConfig = createConfig({
  chains: [CHAIN],
  connectors: fallbackConnectors,
  transports: {
    [CHAIN.id]: http(
      process.env.NEXT_PUBLIC_RPC_URL || CHAIN.rpcUrls.default.http[0]!
    ),
  } as Record<number, ReturnType<typeof http>>,
  ssr: true,
});

/** Context that provides a logout function. Always available. */
interface AppKitCtxValue {
  logout: () => void;
  open: () => void;
  isConnected: boolean;
  address: string | null;
}
const AppKitCtx = createContext<AppKitCtxValue | null>(null);

/** Always calls useAppKit() at the top level. Only rendered inside the AppKit
 * provider when configured, so consumers can safely use the context. */
function AppKitCtxProvider({ children }: { children: ReactNode }) {
  const appKit = useAppKit();
  const { disconnect } = useDisconnect();
  const { address, isConnected } = useAccount();

  const logout = useCallback(() => {
    try {
      disconnect();
    } catch {
      /* best effort */
    }
  }, [disconnect]);

  const open = useCallback(() => {
    try {
      appKit.open?.();
    } catch {
      /* best effort */
    }
  }, [appKit]);

  return (
    <AppKitCtx.Provider value={{ logout, open, isConnected, address: address ?? null }}>
      {children}
    </AppKitCtx.Provider>
  );
}

export function Providers({ children }: { children: ReactNode }) {
  const [qc] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { staleTime: 2_000, retry: 1, refetchOnWindowFocus: true },
        },
      })
  );
  const [isAppKitInitialized, setIsAppKitInitialized] = useState(false);

  const adapter = getWagmiAdapter();
  const wagmiConfig = adapter?.wagmiConfig ?? fallbackConfig;

  // Initialize AppKit (client-side only). createAppKit must complete before
  // useAppKit is called, otherwise SSR prerendering fails with
  // "Please call createAppKit before using useAppKit hook". AppKitCtxProvider
  // is only rendered after initialization is marked complete.
  useEffect(() => {
    if (!appkitConfigured || !adapter) return;
    try {
      createAppKit({
        adapters: [adapter],
        projectId: projectId!,
        networks,
        metadata,
        features: {
          analytics: false,
          email: true,
          socials: ["google"],
        },
      });
      setIsAppKitInitialized(true);
    } catch {
      // AppKit initialization failed; leave isAppKitInitialized false so the
      // fallback (no AppKit hooks) is used. External wallets still work.
    }
  }, [adapter, appkitConfigured, projectId, networks]);

  if (!appkitConfigured) {
    // No configured Reown Project ID: show a clear configuration error instead of
    // rendering AppKit hooks. External wallets still work via fallback config.
    return (
      <WagmiProvider config={fallbackConfig}>
        <QueryClientProvider client={qc}>
          <div className="mx-auto max-w-md px-6 py-12 text-center text-steel">
            <h2 className="text-lg font-medium">TradeEscrow is not configured</h2>
            <p className="mt-2 text-sm">
              Set <code>NEXT_PUBLIC_REOWN_PROJECT_ID</code> to enable Reown AppKit
              login (Google / Email OTP) and embedded Ethereum wallets.
            </p>
          </div>
        </QueryClientProvider>
      </WagmiProvider>
    );
  }

  return (
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={qc}>
        {appkitConfigured && isAppKitInitialized ? (
          <AppKitCtxProvider>
            <ToastProvider>
              <SessionProvider>{children}</SessionProvider>
            </ToastProvider>
          </AppKitCtxProvider>
        ) : (
          <ToastProvider>
            <SessionProvider>{children}</SessionProvider>
          </ToastProvider>
        )}
      </QueryClientProvider>
    </WagmiProvider>
  );
}

export function useAppKitCtx() {
  return useContext(AppKitCtx);
}
