"use client";

import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { useAccount, useSignMessage } from "wagmi";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createSiweMessage } from "viem/siwe";
import { api, ApiError } from "@/lib/api";
import { CHAIN_ID } from "@/lib/chain";
import { decodeError } from "@/lib/errors";

interface SessionCtx { address: string | null; signedIn: boolean; busy: boolean; error: string | null; signIn: () => Promise<void>; signOut: () => Promise<void> }
const Ctx = createContext<SessionCtx>({ address: null, signedIn: false, busy: false, error: null, signIn: async () => {}, signOut: async () => {} });
export const useSession = () => useContext(Ctx);

/** Wallet sign-in (SIWE). Only needed for private deal notes; everything else is public chain data. */
export function SessionProvider({ children }: { children: ReactNode }) {
  const { address: wallet } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const me = useQuery({
    queryKey: ["me"],
    queryFn: async () => {
      try { return (await api<{ address: string }>("/api/auth/me")).address; }
      catch (e) { if (e instanceof ApiError && e.status === 401) return null; throw e; }
    },
    retry: false,
  });

  const signIn = useCallback(async () => {
    if (!wallet) return;
    setBusy(true); setError(null);
    try {
      const { nonce } = await api<{ nonce: string }>("/api/auth/nonce", { method: "POST" });
      const message = createSiweMessage({
        address: wallet, chainId: CHAIN_ID, domain: window.location.host, nonce, uri: window.location.origin, version: "1",
        statement: "Sign in to TradeEscrow to view and edit private notes on your deals. This does not move any funds.",
        issuedAt: new Date(),
      });
      const signature = await signMessageAsync({ message });
      await api("/api/auth/verify", { method: "POST", body: JSON.stringify({ message, signature }) });
      await qc.invalidateQueries({ queryKey: ["me"] });
      await qc.invalidateQueries({ queryKey: ["meta"] });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : decodeError(e));
    } finally { setBusy(false); }
  }, [wallet, signMessageAsync, qc]);

  const signOut = useCallback(async () => {
    await api("/api/auth/logout", { method: "POST" }).catch(() => {});
    await qc.invalidateQueries({ queryKey: ["me"] });
    await qc.invalidateQueries({ queryKey: ["meta"] });
  }, [qc]);

  // A session only counts if it belongs to the wallet that is connected right now.
  const address = me.data && wallet && me.data.toLowerCase() === wallet.toLowerCase() ? me.data : null;
  return <Ctx.Provider value={{ address, signedIn: !!address, busy, error, signIn, signOut }}>{children}</Ctx.Provider>;
}
