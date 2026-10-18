"use client";

import { useEffect, useState } from "react";
import { useAccount, useConnect, useDisconnect } from "wagmi";
import { shortAddr } from "@/lib/format";
import { explorerAddress } from "@/lib/chain";
import { useGoogleProfile } from "@/lib/hooks";
import { useSession } from "./Session";

const GOOGLE_ID = "web3auth-google";

export function ConnectButton() {
  const { address, isConnected, connector } = useAccount();
  const { connectors, connect, isPending, error } = useConnect();
  const { disconnect } = useDisconnect();
  const { signOut } = useSession();
  const profile = useGoogleProfile(connector?.id);
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [pendingId, setPendingId] = useState<string | null>(null);
  useEffect(() => setMounted(true), []);

  if (!mounted) return <span className="btn btn-ink opacity-0" aria-hidden>Sign in</span>;

  const google = connectors.find((c) => c.id === GOOGLE_ID);
  const wallets = connectors.filter((c) => c.id !== GOOGLE_ID).filter((c, i, arr) => arr.findIndex((x) => x.name === c.name) === i);
  const noInjected = typeof window !== "undefined" && !("ethereum" in window) && wallets.every((c) => c.id === "injected");

  const go = (c: (typeof connectors)[number]) => { setPendingId(c.id); connect({ connector: c }); setOpen(false); };

  if (isConnected && address) {
    const label = profile?.name || profile?.email || shortAddr(address);
    return (
      <div className="relative">
        <button className="btn btn-ghost" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          {profile?.profileImage && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={profile.profileImage} alt="" className="size-5 rounded-full" referrerPolicy="no-referrer" />
          )}
          <span className={profile ? "" : "num"}>{label}</span>
        </button>
        {open && (
          <div className="card absolute right-0 z-20 mt-2 w-60 p-2 text-sm">
            {profile && <p className="px-3 pb-1 pt-2 hash text-steel">{shortAddr(address, 6)}</p>}
            <button className="block w-full rounded px-3 py-2 text-left hover:bg-paper" onClick={() => navigator.clipboard.writeText(address)}>Copy address</button>
            {explorerAddress(address) && <a className="block rounded px-3 py-2 hover:bg-paper" href={explorerAddress(address)!} target="_blank" rel="noreferrer">View on explorer</a>}
            <button className="block w-full rounded px-3 py-2 text-left hover:bg-paper" onClick={async () => { await signOut(); disconnect(); setOpen(false); }}>
              {profile ? "Sign out" : "Disconnect"}
            </button>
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
          {google && (
            <>
              <button
                className="flex w-full items-center justify-center gap-2 rounded-card border border-line bg-white px-3 py-2.5 font-medium hover:border-ink disabled:opacity-60"
                disabled={isPending}
                onClick={() => go(google)}
              >
                {isPending && pendingId === GOOGLE_ID ? (
                  "Opening Google…"
                ) : (
                  <>
                    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden><path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z"/><path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.99.66-2.25 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.85A11 11 0 0 0 12 23z"/><path fill="#FBBC05" d="M5.84 13.1A6.6 6.6 0 0 1 5.5 12c0-.38.07-.76.13-1.1V8.05H2.18A11 11 0 0 0 1 12c0 1.77.42 3.45 1.18 4.95z"/><path fill="#EA4335" d="M12 5.38c1.62 0 3.07.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1a11 11 0 0 0-9.82 7.05l3.66 2.85C6.71 7.3 9.14 5.38 12 5.38z"/></svg>
                    Continue with Google
                  </>
                )}
              </button>
              <p className="mt-1.5 px-0.5 text-xs text-steel">Creates a wallet for you automatically. No app or extension needed.</p>
              <div className="my-3 flex items-center gap-2 text-xs text-steel"><span className="h-px flex-1 bg-line" /> or use a wallet <span className="h-px flex-1 bg-line" /></div>
            </>
          )}

          {noInjected ? (
            <p className="p-2 text-steel">No wallet found in this browser. Install <a className="font-semibold underline" href="https://metamask.io/download/" target="_blank" rel="noreferrer">MetaMask</a>, then reload{google ? ", or use Google above" : ""}.</p>
          ) : (
            <div className="space-y-1">
              {wallets.map((c) => (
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
