"use client";

import { useEffect, useState, useCallback } from "react";
import { useAccount, useConnect, useDisconnect } from "wagmi";
import { shortAddr } from "@/lib/format";
import { explorerAddress } from "@/lib/chain";
import { useSession } from "./Session";
import { clearPrivyEmbeddedWallet } from "@/lib/privy";
import { usePrivyCtx } from "./Providers";

export function ConnectButton() {
  const { address, isConnected, connector } = useAccount();
  const { connectors, connect, isPending, error } = useConnect();
  const { disconnect } = useDisconnect();
  const { signOut } = useSession();
  const privyCtx = usePrivyCtx();
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [pendingId, setPendingId] = useState<string | null>(null);
  useEffect(() => setMounted(true), []);

  // All hooks must be called before any conditional return to avoid React
  // Error #310 (Rules of Hooks violation).
  const handleDisconnect = useCallback(async () => {
    await signOut();
    disconnect();
    privyCtx?.logout();
    clearPrivyEmbeddedWallet();
    setOpen(false);
  }, [signOut, disconnect, privyCtx]);

  if (!mounted) return <span className="btn btn-ink opacity-0" aria-hidden>Sign in</span>;

  const wallets = connectors.filter((c, i, arr) => arr.findIndex((x) => x.name === c.name) === i);
  // The Privy embedded wallet is connected via the dedicated login page, not
  // through this wallet picker, so keep it out of the injected-wallet list.
  const nonPrivy = wallets.filter((c) => c.id !== "privy-embedded");
  const noInjected = typeof window !== "undefined" && !("ethereum" in window) && nonPrivy.every((c) => c.id !== "injected");

  const go = (c: (typeof connectors)[number]) => { setPendingId(c.id); connect({ connector: c }); setOpen(false); };

  if (isConnected && address) {
    return (
      <div className="relative">
        <button className="btn btn-ghost" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          <span className="num">{shortAddr(address)}</span>
        </button>
        {open && (
          <div className="card absolute right-0 z-20 mt-2 w-60 p-2 text-sm">
            <p className="px-3 pb-1 pt-2 hash text-steel">{shortAddr(address, 6)}</p>
            <p className="px-3 pt-1 pb-2 text-xs text-steel">{connector?.id === "privy-embedded" ? "Privy embedded wallet" : "Connected wallet"}</p>
            <button className="block w-full rounded px-3 py-2 text-left hover:bg-paper" onClick={() => navigator.clipboard.writeText(address)}>Copy address</button>
            {explorerAddress(address) && <a className="block rounded px-3 py-2 hover:bg-paper" href={explorerAddress(address)!} target="_blank" rel="noreferrer">View on explorer</a>}
            <button className="block w-full rounded px-3 py-2 text-left hover:bg-paper" onClick={handleDisconnect}>Disconnect</button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="relative">
      <button className="btn btn-ink" disabled={isPending} onClick={() => setOpen((o) => !o)}>
        {isPending ? "Check your wallet…" : "Sign in"}
      </button>
      {open && (
        <div className="card absolute right-0 z-20 w-72 p-3 text-sm" onMouseLeave={() => setOpen(false)}>
          {noInjected ? (
            <p className="p-2 text-steel">No wallet found in this browser. Sign in with Google or Email above, or install <a className="font-semibold underline" href="https://metamask.io/download/" target="_blank" rel="noreferrer">MetaMask</a>, then reload.</p>
          ) : (
            <div className="space-y-1">
              {nonPrivy.map((c) => (
                <button key={c.uid} className="flex w-full items-center justify-between rounded-card px-3 py-2 text-left hover:bg-paper disabled:opacity-60" disabled={isPending} onClick={() => go(c)}>
                  <span>{c.name}</span>
                  {isPending && pendingId === c.id && <span className="text-xs text-steel">Connecting…</span>}
                </button>
              ))}
            </div>
          )}
          {error && <p role="alert" className="mt-2 px-1 text-sm text-port">Couldn’t connect: {error.message.split("\n")[0]}</p>}
        </div>
      )}
    </div>
  );
}
