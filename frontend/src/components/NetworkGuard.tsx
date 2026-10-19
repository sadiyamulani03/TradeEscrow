"use client";

import { useAccount, useChainId, useSwitchChain } from "wagmi";
import { CHAIN, DEPLOYED } from "@/lib/chain";

/** Banner shown when the wallet is on the wrong network or the contracts aren't deployed on this chain. */
export function NetworkGuard() {
  const { isConnected, chainId: walletChain } = useAccount();
  const { switchChain, isPending, error } = useSwitchChain();
  useChainId();
  return (
    <>
      {!DEPLOYED && (
        <div role="alert" className="border-b border-buoy bg-buoy/20 px-4 py-2 text-center text-sm">
          The escrow contracts aren’t deployed on {CHAIN.name} yet, so deals can’t be opened. Deploy them first (docs/DEPLOYMENT.md).
        </div>
      )}
      {isConnected && walletChain !== CHAIN.id && (
        <div role="alert" className="flex flex-wrap items-center justify-center gap-3 border-b border-port bg-port/10 px-4 py-2 text-sm">
          <span>Your wallet is on a different network. TradeEscrow runs on {CHAIN.name}.</span>
          <button className="btn btn-danger !min-h-8 !py-1" disabled={isPending} onClick={() => switchChain({ chainId: CHAIN.id })}>
            {isPending ? "Switching…" : `Switch to ${CHAIN.name}`}
          </button>
          {error && <span className="text-port">Couldn’t switch: {error.message.split("\n")[0]}</span>}
        </div>
      )}
    </>
  );
}
