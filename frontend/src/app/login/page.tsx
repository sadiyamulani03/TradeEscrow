"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useAccount, useSignMessage } from "wagmi";
import { createSiweMessage } from "viem/siwe";
import { api } from "@/lib/api";
import { useQueryClient } from "@tanstack/react-query";
import { CHAIN_ID } from "@/lib/chain";
import { decodeError } from "@/lib/errors";
import { useAppKitCtx } from "@/components/Providers";

type Step = "welcome" | "ready";

export default function LoginPage() {
  const router = useRouter();
  const qc = useQueryClient();
  const { address: walletAddress, isConnected } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const appKitCtx = useAppKitCtx();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const [step, setStep] = useState<Step>("welcome");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const siweAttemptedForRef = useRef<string | null>(null);

  const handleConnect = useCallback(async () => {
    setError(null);
    setBusy(true);
    try {
      // Open the Reown AppKit modal. It handles Google social login, email OTP,
      // embedded wallet creation, and external wallet (MetaMask, injected,
      // WalletConnect) connections inside the modal.
      if (appKitCtx?.open) {
        appKitCtx.open();
      } else {
        router.push("/");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't open the connection modal.");
    } finally {
      setBusy(false);
    }
  }, [appKitCtx, router]);

  // Persistence: if a wallet is already connected (via AppKit embedded wallet or
  // external wallet), show the ready state immediately.
  useEffect(() => {
    if (!mounted) return;
    if (isConnected && walletAddress) setStep("ready");
    else setStep("welcome");
  }, [mounted, isConnected, walletAddress]);

  // After the wallet is connected via AppKit, bind it to the backend session via SIWE.
  useEffect(() => {
    if (!mounted || !isConnected || !walletAddress) {
      siweAttemptedForRef.current = null;
      return;
    }

    const walletKey = walletAddress.toLowerCase();
    if (siweAttemptedForRef.current === walletKey) return;
    // Mark before starting so React Strict Mode and rerenders cannot open
    // multiple signature prompts for the same connected account.
    siweAttemptedForRef.current = walletKey;

    const runSiwe = async () => {
      setBusy(true);
      setError(null);
      try {
        const { nonce } = await api<{ nonce: string }>("/api/auth/nonce", { method: "POST" });
        const message = createSiweMessage({
          address: walletAddress,
          chainId: CHAIN_ID,
          domain: window.location.host,
          nonce,
          uri: window.location.origin,
          version: "1",
          statement: "Sign in to TradeEscrow to view and edit private notes on your deals. This does not move any funds.",
          issuedAt: new Date(),
        });
        const signature = await signMessageAsync({ message });
        await api("/api/auth/verify", {
          method: "POST",
          body: JSON.stringify({ message, signature }),
        });
        await qc.invalidateQueries({ queryKey: ["me"] });
        await qc.invalidateQueries({ queryKey: ["meta"] });
      } catch (e) {
        // SIWE session is optional; wallet still works for read-only / public actions.
        setError(e instanceof Error ? e.message : decodeError(e));
      } finally {
        setBusy(false);
        setStep("ready");
      }
    };

    void runSiwe();
  }, [mounted, isConnected, walletAddress, signMessageAsync, qc]);

  const copyAddress = useCallback(async () => {
    if (!walletAddress) return;
    try {
      await navigator.clipboard.writeText(walletAddress);
    } catch {
      setError("Couldn't copy address.");
    }
  }, [walletAddress]);

  const goDashboard = () => router.push("/dashboard");

  const isBusy = busy;

  if (!mounted) return null;

  return (
    <div className="mx-auto max-w-md px-4 py-12 sm:py-20 fade-up">
      <div className="card glass p-8 sm:p-12">
        <div className="flex items-center gap-2 mb-2">
          <span className="text-steel font-semibold tracking-tight">TradeEscrow</span>
        </div>
        <h1 className="display text-3xl sm:text-4xl grad-text mb-2">Welcome back</h1>
        <p className="mb-8 text-steel">
          Sign in with Google or email to get an embedded Ethereum wallet, or connect your own
          wallet (MetaMask, WalletConnect, or any injected wallet).
        </p>

        {isConnected && walletAddress && step === "ready" && (
          <div className="space-y-3 mb-8">
            <div className="flex flex-col items-center">
              <p className="text-sm text-steel">Your wallet is ready</p>
              <div className="flex items-center gap-2 mt-1">
                <span className="hash font-mono">{walletAddress}</span>
                <button
                  className="btn btn-ghost !min-h-8 !py-1.5 px-3 text-xs"
                  onClick={copyAddress}
                  disabled={isBusy}
                >
                  {isBusy ? "…" : "Copy address"}
                </button>
              </div>
              <p className="mt-2 text-xs text-steel">
                Connected · {shortAddr(walletAddress)}
              </p>
            </div>
            <button className="btn btn-primary w-full shimmer" onClick={goDashboard} disabled={isBusy}>
              {isBusy ? "Signing in…" : "Continue to dashboard"}
            </button>
          </div>
        )}

        {(step === "welcome") && (
          <div className="space-y-4">
            <button
              className="btn btn-primary w-full shimmer"
              onClick={handleConnect}
              disabled={isBusy}
            >
              {isBusy ? "Opening…" : "Connect with Reown AppKit"}
            </button>
            <p className="text-xs text-steel text-center">
              The modal lets you sign in with Google, email OTP, or connect MetaMask and other
              wallets.
            </p>
          </div>
        )}

        {error && (
          <div role="alert" className="mt-6 rounded-card border border-port bg-port/10 p-3 text-sm text-port">
            {error}
          </div>
        )}
      </div>
      <p className="mt-8 text-center text-xs text-steel">
        TradeEscrow runs on Polygon Amoy (chain 80002). Test tokens only — no real funds.
      </p>
    </div>
  );
}

function shortAddr(addr: string, len = 6): string {
  return `${addr.slice(0, 2 + len)}…${addr.slice(-len)}`;
}
