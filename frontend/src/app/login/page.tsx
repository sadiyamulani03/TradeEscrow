"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useConnect, useAccount } from "wagmi";
import { usePrivy, useLoginWithOAuth, useLoginWithEmail, useWallets, getEmbeddedConnectedWallet, useIdentityToken } from "@privy-io/react-auth";
import { privyEmbeddedConnector } from "@/lib/privy";
import { shortAddr } from "@/lib/format";
import { setPrivyEmbeddedWallet, clearPrivyEmbeddedWallet } from "@/lib/privy";
import { api } from "@/lib/api";
import { useSession } from "@/components/Session";

type Step = "welcome" | "email" | "otp" | "creating" | "ready";

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function authMethodLabel(user: { email?: unknown; google?: unknown; linkedAccounts?: Array<{ type: string }> } | null): string {
  if (!user) return "Privy";
  if (user.google) return "Google";
  if (user.email) return "Email";
  const linked = user.linkedAccounts ?? [];
  if (linked.find((a) => a.type === "google")) return "Google";
  if (linked.find((a) => a.type === "email")) return "Email";
  return "Privy";
}

export default function LoginPage() {
  const router = useRouter();
  const { ready: privyReady, authenticated, user } = usePrivy();
  const { ready: walletsReady, wallets } = useWallets();
  const { initOAuth } = useLoginWithOAuth();
  const { sendCode, loginWithCode } = useLoginWithEmail();
  const { connect: wagmiConnect, connectors: wagmiConnectors, isPending: wagmiPending } = useConnect();
  const { isConnected: acctConnected, address: acctAddress, connector } = useAccount();
  const { identityToken } = useIdentityToken();
  const { signIn } = useSession();
  const [privySessionBound, setPrivySessionBound] = useState(false);

  const [step, setStep] = useState<Step>("welcome");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const connectedRef = useRef(false);

  const handleGoogle = useCallback(async () => {
    setError(null);
    try {
      setBusy(true);
      await initOAuth({ provider: "google", disableSignup: false });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Google sign-in failed. Try again.");
    } finally {
      setBusy(false);
    }
  }, [initOAuth]);

  const handleSendCode = useCallback(async () => {
    setError(null);
    if (!EMAIL_REGEX.test(email)) { setError("Enter a valid email address."); return; }
    try {
      setBusy(true);
      await sendCode({ email, disableSignup: false });
      setStep("otp");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't send the code. Check the email and try again.");
    } finally {
      setBusy(false);
    }
  }, [email, sendCode]);

  const handleVerifyCode = useCallback(async () => {
    setError(null);
    if (!/^\d{6,}$/.test(code)) { setError("Enter the code sent to your email."); return; }
    try {
      setBusy(true);
      await loginWithCode({ code });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Verification failed.";
      if (/expired/i.test(msg)) setError("The code has expired. Request a new one.");
      else if (/incorrect|invalid|wrong/i.test(msg)) setError("Incorrect code. Try again.");
      else setError(msg);
    } finally {
      setBusy(false);
    }
  }, [code, loginWithCode]);

  const injectedConnector = wagmiConnectors.find((c: { id: string }) => c.id === "injected");
  const handleConnectExternal = useCallback(async () => {
    setError(null);
    if (!injectedConnector) {
      setError("No injected wallet (e.g. MetaMask) found in this browser. Install MetaMask, then reload.");
      return;
    }
    setBusy(true);
    try {
      await wagmiConnect({ connector: injectedConnector });
      try {
        await signIn();
      } catch {
        // SIWE session is optional; wallet still works for read-only / public actions.
      }
      router.push("/dashboard");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Wallet connection failed. Try again.");
    } finally {
      setBusy(false);
    }
  }, [injectedConnector, wagmiConnect, signIn, router]);

  const connectedViaPrivy = acctConnected && connector?.id === "privy-embedded";
  const connectedViaExternal = acctConnected && !connectedViaPrivy;
  const address = acctConnected ? (acctAddress ?? null) : null;

  const embeddedWalletExists = getEmbeddedConnectedWallet(wallets) !== null;

  // Persistence: if already connected (via Privy embedded wallet or external
  // wallet like MetaMask), show the ready state immediately instead of the
  // welcome flow.
  useEffect(() => {
    console.debug("[TradeEscrow] login persistence effect", {
      privyReady, authenticated, step,
      walletsReady, embeddedWalletExists,
      connectedViaPrivy, connectedViaExternal,
      userHasGoogle: !!user?.google,
    });
    if (connectedViaPrivy || connectedViaExternal) {
      connectedRef.current = true;
      setStep("ready");
      return;
    }
    // New login: wait for Privy auth, then the embedded wallet
    // (createOnLogin = "users-without-wallets"), register it with wagmi and
    // connect so the rest of the app sees it as the connected account.
    if (!privyReady || !authenticated || step !== "welcome") return;
    const embedded = getEmbeddedConnectedWallet(wallets);
    if (!embedded) {
      console.debug("[TradeEscrow] login persistence: no embedded wallet yet, waiting");
      return;
    }
    setStep("creating");
    setPrivyEmbeddedWallet({ getWallet: () => embedded });
    void (async () => {
      try {
        await wagmiConnect({ connector: privyEmbeddedConnector });
        connectedRef.current = true;
        setStep("ready");
        console.debug("[TradeEscrow] login persistence: wagmiConnect succeeded, step=ready");
      } catch (e) {
        console.debug("[TradeEscrow] login persistence: wagmiConnect failed", e instanceof Error ? e.message : String(e));
        setError(e instanceof Error ? e.message : "Couldn't connect your wallet. Refresh and try again.");
        setStep("welcome");
      }
    })();
  }, [privyReady, authenticated, wallets, step, wagmiConnect, connectedViaPrivy, connectedViaExternal]);

  useEffect(() => {
    if (connectedViaPrivy || connectedViaExternal) connectedRef.current = true;
    return () => {
      if (!connectedRef.current) clearPrivyEmbeddedWallet();
    };
  }, [connectedViaPrivy, connectedViaExternal]);

  // Bind the Privy session to the backend session cookie so protected API
  // routes (e.g. private deal notes) see an authenticated session. The backend
  // verifies the Privy identity token and only mints a cookie for the verified
  // wallet address -- it never trusts an address supplied by the frontend.
  useEffect(() => {
    console.debug("[TradeEscrow] privy session bind effect", {
      step, hasIdentityToken: !!identityToken, privySessionBound, hasAddress: !!address,
    });
    if (step !== "ready" || !identityToken || privySessionBound || !address) return;
    void (async () => {
      try {
        const res = await fetch(`${process.env.NEXT_PUBLIC_BACKEND_URL || ""}/api/auth/privy`, {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ identityToken }),
        });
        console.debug("[TradeEscrow] /api/auth/privy response status", res.status);
        if (res.ok) {
          setPrivySessionBound(true);
        }
      } catch (e) {
        console.debug("[TradeEscrow] /api/auth/privy request failed", e instanceof Error ? e.message : String(e));
      }
    })();
  }, [step, identityToken, privySessionBound, address]);

  const copyAddress = async () => {
    if (!address) return;
    try {
      await navigator.clipboard.writeText(address);
    } catch { setError("Couldn't copy address."); }
  };

  const goDashboard = () => router.push("/dashboard");

  const isGoogleBusy = busy && step === "welcome";
  const isEmailBusy = busy && step === "email";
  const isOtpBusy = busy && step === "otp";
  const isExternalBusy = wagmiPending || busy;

  return (
    <div className="mx-auto max-w-md px-4 py-12 sm:py-20 fade-up">
      <div className="card glass p-8 sm:p-12">
        <div className="flex items-center gap-2 mb-2">
          <span className="text-steel font-semibold tracking-tight">TradeEscrow</span>
        </div>
        <h1 className="display text-3xl sm:text-4xl grad-text mb-2">Welcome back</h1>
        <p className="mb-8 text-steel">Sign in with Google or email to get your embedded Ethereum wallet, or connect your own wallet (MetaMask, etc.).</p>

        {address && step === "ready" && (
          <div className="space-y-3 mb-8">
            <div className="flex flex-col items-center">
              <p className="text-sm text-steel">Your wallet is ready</p>
              <div className="flex items-center gap-2 mt-1">
                <span className="hash font-mono">{address}</span>
                <button className="btn btn-ghost !min-h-8 !py-1.5 px-3 text-xs" onClick={copyAddress} disabled={busy}>
                  {busy ? "…" : "Copy address"}
                </button>
              </div>
              <p className="mt-2 text-xs text-steel">Auth: {connectedViaExternal ? "External wallet (MetaMask, etc.)" : authMethodLabel(user)} · {shortAddr(address)}</p>
            </div>
            <button className="btn btn-primary w-full shimmer" onClick={goDashboard} disabled={busy}>
              {busy ? "Continuing…" : "Continue to dashboard"}
            </button>
          </div>
        )}

        {step === "creating" && (
          <div className="text-center mb-8">
            <p className="text-sm text-steel mb-2">Creating your secure wallet…</p>
            <div className="flex w-full justify-center">
              <span className="inline-block h-3 w-3 rounded-full border-2 border-line border-t-primary animate-spin"></span>
            </div>
            <p className="mt-3 text-xs text-steel">Your embedded Ethereum wallet is being prepared.</p>
          </div>
        )}

        {(step === "welcome" || step === "email") && (
          <div className="space-y-4">
            <button
              className="btn btn-primary w-full shimmer"
              onClick={handleGoogle}
              disabled={isGoogleBusy}
            >
              {isGoogleBusy ? "Redirecting…" : "Continue with Google"}
            </button>
            <p className="text-xs text-steel text-center">or use your email</p>
            <div className="space-y-3">
              <input
                type="email"
                autoComplete="email"
                placeholder="you@gmail.com"
                value={email}
                onChange={(e) => setEmail(e.target.value.trim())}
                className="field"
                aria-invalid={step === "email" && error ? true : undefined}
              />
              <button
                className="btn btn-primary w-full shimmer"
                onClick={handleSendCode}
                disabled={isEmailBusy || !EMAIL_REGEX.test(email)}
              >
                {isEmailBusy ? "Sending…" : "Continue with Email"}
              </button>
            </div>
          </div>
        )}

        {step === "otp" && (
          <div className="space-y-4">
            <p className="text-sm text-steel">We sent a code to <span className="font-semibold">{email}</span>. Enter it below.</p>
            <div className="space-y-3">
              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="123456"
                maxLength={12}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                className="field text-center"
                aria-invalid={step === "otp" && error ? true : undefined}
              />
              <button className="btn btn-primary w-full shimmer" onClick={handleVerifyCode} disabled={isOtpBusy || !/^\d{6,}$/.test(code)}>
                {isOtpBusy ? "Verifying…" : "Verify code"}
              </button>
              <button className="btn btn-ghost w-full text-sm" onClick={() => { setStep("email"); setError(null); }}>
                Use a different email
              </button>
            </div>
          </div>
        )}

        {step === "welcome" && (
          <div className="mt-8 pt-6 border-t border-line">
            <p className="text-xs text-steel text-center mb-3">Or connect your own wallet</p>
            <button
              className="btn btn-ghost w-full shimmer"
              onClick={handleConnectExternal}
              disabled={wagmiPending || busy}
            >
              {wagmiPending ? "Connecting…" : injectedConnector ? "Connect MetaMask / External Wallet" : "No wallet found"}
            </button>
            {!injectedConnector && (
              <p className="text-xs text-steel text-center mt-2">
                Install <a href="https://metamask.io/download/" target="_blank" rel="noreferrer" className="underline">MetaMask</a> to connect an external wallet.
              </p>
            )}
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
