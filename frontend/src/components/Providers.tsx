"use client";

import { useEffect, useState, type ReactNode } from "react";
import { WagmiProvider } from "wagmi";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { wagmiConfig } from "@/lib/wagmi";
import { initWeb3Auth, WEB3AUTH_ENABLED } from "@/lib/web3auth";
import { ToastProvider } from "./Toast";
import { SessionProvider } from "./Session";

export function Providers({ children }: { children: ReactNode }) {
  const [qc] = useState(() => new QueryClient({ defaultOptions: { queries: { staleTime: 2_000, retry: 1, refetchOnWindowFocus: true } } }));
  useEffect(() => {
    if (WEB3AUTH_ENABLED) {
      void initWeb3Auth().catch(() => {});
    }
  }, []);
  return (
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={qc}>
        <ToastProvider>
          <SessionProvider>{children}</SessionProvider>
        </ToastProvider>
      </QueryClientProvider>
    </WagmiProvider>
  );
}
