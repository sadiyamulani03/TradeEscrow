"use client";

import { useState } from "react";
import { useAccount, useSignMessage } from "wagmi";
import { createSiweMessage } from "viem/siwe";
import { CHAIN_ID } from "@/lib/chain";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api";
import { IdentityRegistrySync } from "@/components/IdentityRegistrySync";
import { ArbiterProfileSetup } from "@/components/ArbiterProfileSetup";
import { ArbiterConflictManager } from "@/components/ArbiterConflictManager";
import { IdentityReviewerAdmin } from "@/components/IdentityReviewerAdmin";

type Role = "importer" | "exporter" | "arbiter";
type Identity = {
  did: string;
  status: "pending" | "verified" | "suspended" | "revoked";
  createdAt: number;
  verifiedAt: number | null;
  wallets: Array<{ address: string; linkedAt: number; verifiedAt: number }>;
  roles: Array<{ role: Role; status: string; issuedAt: number | null; expiresAt: number | null }>;
};
type PendingReview = { credentialId: number; did: string; role: Role; createdAt: number; issuer: string; expiresAt: number | null };

const date = (seconds: number | null) => seconds ? new Date(seconds * 1000).toLocaleDateString() : "—";

export default function IdentityPage() {
  const { address, isConnected } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const client = useQueryClient();
  const [proof, setProof] = useState("");
  const [linkingWallet, setLinkingWallet] = useState(false);
  const [reviewReason, setReviewReason] = useState<Record<number, string>>({});
  const [notice, setNotice] = useState("");

  const appConfig = useQuery({
    queryKey: ["app-config"],
    retry: false,
    queryFn: () => api<{ identity?: { proofingConfigured: boolean; reviewersConfigured: boolean; registryConfigured: boolean; registryAddress: string | null } }>("/api/config"),
  });
  const identity = useQuery({
    queryKey: ["identity", address],
    enabled: !!address,
    retry: false,
    queryFn: () => api<{ identity: Identity; didDocumentUrl: string | null }>("/api/identity/me"),
  });
  const reviews = useQuery({
    queryKey: ["identity-reviews", address],
    enabled: !!address,
    retry: false,
    queryFn: async () => (await api<{ reviews: PendingReview[] }>("/api/identity/reviews/pending")).reviews,
  });

  const verify = useMutation({
    mutationFn: () => api<{ identity: { did: string; status: string; queuedRoles: number } }>("/api/identity/verify", {
      method: "POST", body: JSON.stringify({ proof: proof.trim() }),
    }),
    onSuccess: async (result) => {
      setProof("");
      setNotice(`Identity verified. ${result.identity.queuedRoles} role credential(s) entered the review queue.`);
      await client.invalidateQueries({ queryKey: ["identity", address] });
      await client.invalidateQueries({ queryKey: ["identity-reviews"] });
    },
    onError: (error: Error) => setNotice(error.message),
  });

  async function linkCurrentWallet() {
    if (!address || !identity.data) return;
    setLinkingWallet(true);
    setNotice("");
    try {
      const { nonce } = await api<{ nonce: string }>("/api/auth/nonce", { method: "POST" });
      const message = createSiweMessage({
        address,
        chainId: CHAIN_ID,
        domain: window.location.host,
        nonce,
        uri: window.location.origin,
        version: "1",
        statement: "Link this wallet to my existing verified TradeEscrow identity. This does not move funds.",
        issuedAt: new Date(),
      });
      const signature = await signMessageAsync({ message });
      await api("/api/identity/wallets", {
        method: "POST",
        body: JSON.stringify({ message, signature }),
      });
      setNotice("Wallet linked to your existing verified identity.");
      await client.invalidateQueries({ queryKey: ["identity"] });
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Wallet linking failed.");
    } finally {
      setLinkingWallet(false);
    }
  }

  const review = useMutation({
    mutationFn: ({ id, decision, providerExpiresAt }: { id: number; decision: "approved" | "rejected"; providerExpiresAt: number | null }) => api("/api/identity/roles/" + id + "/review", {
      method: "POST",
      body: JSON.stringify({
        decision,
        reason: reviewReason[id] ?? "",
        ...(decision === "approved" ? { expiresAt: Math.min(Math.floor(Date.now() / 1000) + 365 * 86400, providerExpiresAt ?? Number.MAX_SAFE_INTEGER) } : {}),
      }),
    }),
    onSuccess: async () => {
      setNotice("Credential review saved.");
      await client.invalidateQueries({ queryKey: ["identity-reviews"] });
      await client.invalidateQueries({ queryKey: ["identity"] });
    },
    onError: (error: Error) => setNotice(error.message),
  });

  const isMissing = identity.error instanceof ApiError && identity.error.status === 404;
  const isReviewerDenied = reviews.error instanceof ApiError && reviews.error.status === 403;
  const providerReady = appConfig.data?.identity?.proofingConfigured === true;
  const canSubmit = providerReady && proof.trim().length > 0 && !verify.isPending;

  if (!isConnected || !address) {
    return <main className="mx-auto max-w-3xl py-16 text-center"><h1 className="display text-4xl">Identity & roles</h1><p className="mt-3 text-steel">Connect and sign in with your wallet to manage your TradeEscrow identity.</p></main>;
  }

  return <main className="mx-auto max-w-4xl space-y-7 fade-up">
    <header>
      <p className="eyebrow">Verified identity registry</p>
      <h1 className="display mt-2 text-4xl">Identity & roles</h1>
      <p className="mt-3 max-w-2xl text-steel">A person has one verified DID and may hold multiple separately reviewed roles: importer, exporter and arbiter. A wallet is an access credential, not a person’s identity.</p>
    </header>

    <section className="card glass space-y-4 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="heading text-xl">Your identity</h2>
        <span className="rounded-full border border-line px-3 py-1 text-xs">{identity.isLoading ? "Loading…" : identity.data?.identity.status ?? (isMissing ? "Not registered" : "Unavailable")}</span>
      </div>
      {identity.data?.identity ? <>
        <div><p className="text-xs text-steel">Provider-derived DID identifier</p><p className="hash mt-1 break-all text-sm">{identity.data.identity.did}</p><p className="mt-1 text-xs text-steel">Public DID document: {identity.data.didDocumentUrl ? <a className="underline" href={identity.data.didDocumentUrl} target="_blank" rel="noreferrer">Resolve DID document</a> : "not configured"}.</p></div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-card bg-sheet p-3"><p className="text-xs text-steel">Created</p><p className="mt-1 font-medium">{date(identity.data.identity.createdAt)}</p></div>
          <div className="rounded-card bg-sheet p-3"><p className="text-xs text-steel">Verified</p><p className="mt-1 font-medium">{date(identity.data.identity.verifiedAt)}</p></div>
        </div>
        <div><h3 className="font-semibold">Linked wallets</h3><ul className="mt-2 space-y-2">{identity.data.identity.wallets.map((wallet) => <li key={wallet.address} className="rounded-card bg-sheet p-3"><p className="hash break-all text-sm">{wallet.address}</p><p className="mt-1 text-xs text-steel">Linked {date(wallet.linkedAt)}</p></li>)}</ul></div>
        <div className="rounded-card border border-line p-4">
          <h3 className="font-semibold">Link another wallet</h3>
          <p className="mt-1 text-sm text-steel">Keep your current verified wallet signed in to TradeEscrow. Switch your wallet connection to the new wallet, then sign the one-time SIWE message below. The backend verifies that signature and prevents a wallet from belonging to two identities.</p>
          <button className="btn btn-ghost mt-3" disabled={linkingWallet || !address || identity.data.identity.wallets.some((wallet) => wallet.address.toLowerCase() === address.toLowerCase())} onClick={linkCurrentWallet}>{linkingWallet ? "Waiting for wallet signature…" : "Link currently connected wallet"}</button>
        </div>
        <div><h3 className="font-semibold">Role credentials</h3>{identity.data.identity.roles.length ? <ul className="mt-2 grid gap-2 sm:grid-cols-3">{identity.data.identity.roles.map((role, index) => <li key={role.role + role.status + index} className="rounded-card border border-line p-3"><p className="font-semibold capitalize">{role.role}</p><p className="mt-1 text-sm text-steel">{role.status}</p><p className="mt-1 text-xs text-steel">Expires {date(role.expiresAt)}</p></li>)}</ul> : <p className="mt-2 text-sm text-steel">No role credentials have been issued by the proofing provider.</p>}</div>
      </> : identity.isLoading ? <p className="text-sm text-steel">Loading identity record…</p> : isMissing ? <p className="text-sm text-steel">No identity is linked to this wallet yet. Complete trusted identity proofing below to create one. You cannot choose or invent your own DID.</p> : <p role="alert" className="text-sm text-port">{identity.error?.message ?? "Could not load identity."}</p>}
    </section>

    <section className="card glass space-y-4 p-5">
      <div><h2 className="heading text-xl">Verify identity</h2><p className="mt-1 text-sm text-steel">Paste the signed proof issued by the configured identity-proofing provider. The server verifies it and derives the DID from the provider’s stable subject identifier. Do not paste identity documents or sensitive personal data here.</p></div>
      <textarea className="field min-h-28" value={proof} onChange={(event) => setProof(event.target.value)} maxLength={8000} placeholder="Provider-issued proof token" aria-label="Provider-issued identity proof" />
      <button className="btn btn-primary" disabled={!canSubmit} onClick={() => verify.mutate()}>{verify.isPending ? "Verifying…" : "Verify and register identity"}</button>
      {!providerReady && <p role="status" className="text-xs text-steel">Trusted identity proofing is not configured on the backend. DID registration is disabled until the provider gateway and its server-side credentials are configured. No demo or self-asserted identity can be created.</p>}
      {appConfig.data?.identity?.reviewersConfigured === false && <p className="text-xs text-steel">Independent role review is currently disabled because no reviewer wallets are configured.</p>}
      {appConfig.isError && <p className="text-xs text-port">Could not load identity provider readiness from the backend.</p>}
    </section>

    <section className="card glass space-y-4 p-5">
      <div><h2 className="heading text-xl">Independent role review</h2><p className="mt-1 text-sm text-steel">Only wallets configured as identity reviewers can see and decide this queue. Every decision requires a reason and is recorded in the audit log.</p></div>
      {isReviewerDenied ? <p className="text-sm text-steel">This wallet is not an authorized reviewer. Role applications are reviewed by the configured independent reviewer group.</p>
        : reviews.isLoading ? <p className="text-sm text-steel">Checking reviewer access…</p>
        : reviews.isError ? <p role="alert" className="text-sm text-port">{reviews.error.message}</p>
        : reviews.data?.length ? <ul className="space-y-4">{reviews.data.map((item) => <li key={item.credentialId} className="rounded-card border border-line p-4">
          <div className="flex flex-wrap justify-between gap-2"><p className="font-semibold capitalize">{item.role} credential · #{item.credentialId}</p><p className="text-xs text-steel">{date(item.createdAt)}</p></div>
          <p className="hash mt-2 break-all text-xs">{item.did}</p><p className="mt-1 text-xs text-steel">Issuer: {item.issuer}</p>
          <label className="mt-3 block text-sm">Review reason<textarea className="field mt-1 min-h-20" value={reviewReason[item.credentialId] ?? ""} onChange={(event) => setReviewReason((prev) => ({ ...prev, [item.credentialId]: event.target.value }))} /></label>
          <div className="mt-3 flex gap-2"><button className="btn btn-primary" disabled={(reviewReason[item.credentialId] ?? "").trim().length < 8 || review.isPending} onClick={() => review.mutate({ id: item.credentialId, decision: "approved", providerExpiresAt: item.expiresAt })}>Approve (up to 1 year)</button><button className="btn btn-ghost" disabled={(reviewReason[item.credentialId] ?? "").trim().length < 8 || review.isPending} onClick={() => review.mutate({ id: item.credentialId, decision: "rejected", providerExpiresAt: item.expiresAt })}>Reject</button></div>
        </li>)}</ul> : <p className="text-sm text-steel">No pending role reviews.</p>}
    </section>
    <IdentityRegistrySync />
    <ArbiterProfileSetup />
    <ArbiterConflictManager />
    <IdentityReviewerAdmin />
    {notice && <p role="status" className="rounded-card border border-line p-3 text-sm">{notice}</p>}
    <section className="card glass p-4">
      <h2 className="heading text-lg">V2 on-chain registry</h2>
      <p className="mt-2 text-sm text-steel">{appConfig.data?.identity?.registryConfigured ? `Registry configured: ${appConfig.data.identity.registryAddress}` : "The V2 identity registry address is not configured on the backend yet."}</p>
      <p className="mt-1 text-xs text-steel">Off-chain role approval does not automatically register a DID or role on-chain. V2 deal eligibility remains disabled until the approved identity and role commitments are registered in the deployed registry.</p>
    </section>
  </main>;
}
