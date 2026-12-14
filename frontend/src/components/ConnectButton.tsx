"use client";

import { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import { useAccount, useConnect, useDisconnect } from "wagmi";
import { shortAddr } from "@/lib/format";
import { explorerAddress } from "@/lib/chain";
import { useSession } from "./Session";
import { clearPrivyEmbeddedWallet } from "@/lib/privy";
import { usePrivyCtx } from "./Providers";

export function ConnectButton() {
  const router = useRouter();
  const { address, isConnected, connector } = useAccount();
  const { isPending } = useConnect();
  const { disconnect } = useDisconnect();
  const { signOut } = useSession();
  const privyCtx = usePrivyCtx();
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  // All hooks must be called before any conditional return to avoid React
  // Error #310 (Rules of Hooks violation).
  const handleDisconnect = useCallback(async () => {
    await signOut();
    disconnect();
    privyCtx?.logout();
    clearPrivyEmbeddedWallet();
  }, [signOut, disconnect, privyCtx]);

  if (!mounted) return <span className="btn btn-ink opacity-0" aria-hidden>Sign in</span>;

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
      <button className="btn btn-ink" disabled={isPending} onClick={() => router.push("/login")}>
        {isPending ? "Checking wallet…" : "Sign in"}
      </button>
    </div>
  );
}
