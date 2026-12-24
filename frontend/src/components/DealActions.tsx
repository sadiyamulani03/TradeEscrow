"use client";

import { useState } from "react";
import { useAccount, useChainId } from "wagmi";
import { keccak256, type Abi, type Hex } from "viem";
import { availableActions, previewSplit, rolesOf, type Action, type ActionKey, type DealView } from "@/lib/deal";
import { CHAIN, ESCROW, TOKEN } from "@/lib/chain";
import { escrowAbi, tokenAbi, useNow, useTx } from "@/lib/hooks";
import { formatAmount } from "@/lib/format";

interface Token { decimals: number; symbol: string; balance?: bigint; allowance?: bigint }

const DANGER: ActionKey[] = ["approveGoods", "resolve", "cancel", "dispute"];
const WARN: Partial<Record<ActionKey, string>> = {
  approveGoods: "This pays the exporter immediately and can’t be undone.",
  resolve: "This settles the deal immediately and can’t be undone.",
  cancel: "This closes the deal permanently.",
  dispute: "This pauses payment and hands the decision to the arbiter.",
};

const MAX_FILE_SIZE = 10 * 1024 * 1024;
const ACCEPTED_FILE_TYPES = ["application/pdf", "image/png", "image/jpeg", "image/jpg", "text/plain"];

export function DealActions({ deal, token, escrowAddress, contractAbi }: { deal: DealView; token: Token; escrowAddress?: `0x${string}`; contractAbi?: Abi }) {
  const { address, isConnected } = useAccount();
  const walletChain = useChainId();
  const now = useNow();
  const tx = useTx();
  const [evidence, setEvidence] = useState<Hex | null>(null);
  const [bps, setBps] = useState(5000);
  const [confirming, setConfirming] = useState<ActionKey | null>(null);

  const roles = rolesOf(deal, address);
  const actions = now ? availableActions(deal, address, { now, allowance: token.allowance, balance: token.balance }) : [];
  const wrongChain = isConnected && walletChain !== CHAIN.id;
  const E = { address: (escrowAddress ?? ESCROW)!, abi: contractAbi ?? escrowAbi };
  const escrow = escrowAddress ?? ESCROW;

  async function exec(key: ActionKey) {
    const id = deal.id;
    const E = { address: ESCROW!, abi: escrowAbi };
    setConfirming(null);
    switch (key) {
      case "approveSpend": return tx.run("Allow payment", { address: TOKEN!, abi: tokenAbi, functionName: "approve", args: [escrow, deal.amount] });
      case "fund": return tx.run("Lock payment", { ...E, functionName: "fund", args: [id] });
      case "cancel": return tx.run("Cancel deal", { ...E, functionName: "cancelUnfunded", args: [id] });
      case "markShipped": return tx.run("Mark shipped", { ...E, functionName: "markShipped", args: [id, evidence] });
      case "reclaim": return tx.run("Take refund", { ...E, functionName: "reclaimIfNotShipped", args: [id] });
      case "approveGoods": return tx.run("Approve goods", { ...E, functionName: "approve", args: [id] });
      case "dispute": return tx.run("Raise dispute", { ...E, functionName: "dispute", args: [id] });
      case "claim": return tx.run("Release payment", { ...E, functionName: "claimAfterWindow", args: [id] });
      case "resolve": return tx.run("Rule on dispute", { ...E, functionName: "resolve", args: [id, bps] });
      case "resolveTimeout": return tx.run("Settle 50/50", { ...E, functionName: "resolveTimeout", args: [id] });
    }
  }

  if (["Released", "Reclaimed", "Resolved", "Cancelled"].includes(deal.status)) {
    return <p className="text-steel">This deal is closed. Nothing more can be done on it.</p>;
  }
  if (!isConnected) return <p className="text-steel">Connect your wallet to act on this deal. You’re viewing it as a guest.</p>;
  if (wrongChain) return <p role="alert" className="text-port">Switch your wallet to {CHAIN.name} (banner above) to act on this deal.</p>;

  const visible = actions.filter((a) => a.role === "any" ? true : roles.length > 0);
  return (
    <div className="space-y-5">
      {roles.length === 0 && <p className="text-sm text-steel">You’re viewing this deal as a guest. Only the exporter, importer and arbiter can act on it, except for the time-based actions below.</p>}
      {visible.length === 0 && roles.length > 0 && <p className="text-steel">Nothing to do right now. This deal is waiting on someone else.</p>}

      {visible.map((a) => (
        <div key={a.key} className="space-y-2">
          {a.key === "markShipped" && a.enabled && <EvidenceInput value={evidence} onChange={setEvidence} />}
          {a.key === "resolve" && a.enabled && <SplitSlider deal={deal} token={token} bps={bps} onChange={setBps} />}
          <ActionButton a={a} busy={tx.busy} disabled={(a.key === "markShipped" && !evidence)}
            confirming={confirming === a.key} warn={WARN[a.key]} needsConfirm={DANGER.includes(a.key)}
            onAsk={() => setConfirming(a.key)} onCancel={() => setConfirming(null)} onGo={() => void exec(a.key)}
            phase={tx.phase} />
          {!a.enabled && a.reason && <p className="text-sm text-steel">{a.reason}</p>}
          {a.key === "markShipped" && a.enabled && !evidence && <p className="text-sm text-steel">Add your shipping document or its fingerprint first.</p>}
        </div>
      ))}
      {tx.error && <p role="alert" className="rounded-card border border-port bg-port/10 p-3 text-sm text-port">{tx.error.message}</p>}
    </div>
  );
}

function ActionButton({ a, busy, disabled, confirming, warn, needsConfirm, onAsk, onCancel, onGo, phase }: {
  a: Action; busy: boolean; disabled: boolean; confirming: boolean; warn?: string; needsConfirm: boolean;
  onAsk: () => void; onCancel: () => void; onGo: () => void; phase: string;
}) {
  const danger = a.key === "cancel" || a.key === "dispute";
  if (confirming) {
    return (
      <div className="card border-ink p-3">
        <p className="text-sm">{warn}</p>
        <div className="mt-3 flex gap-2">
          <button className={`btn ${danger ? "btn-danger" : "btn-primary"}`} onClick={onGo}>Yes, {a.label.toLowerCase()}</button>
          <button className="btn btn-ghost" onClick={onCancel}>Go back</button>
        </div>
      </div>
    );
  }
  let label = a.label;
  if (busy) {
    if (phase === "awaiting_wallet") label = "Confirm in your wallet…";
    else if (phase === "submitted" || phase === "confirming") label = "Waiting for the network…";
  }
  return (
    <button className={`btn ${a.key === "cancel" ? "btn-ghost" : danger ? "btn-danger" : "btn-primary"} w-full sm:w-auto`}
      disabled={!a.enabled || busy || disabled} onClick={needsConfirm ? onAsk : onGo}>{label}</button>
  );
}

function EvidenceInput({ value, onChange }: { value: Hex | null; onChange: (h: Hex | null) => void }) {
  const [name, setName] = useState<string | null>(null);
  const [manual, setManual] = useState(false);
  const [text, setText] = useState("");
  const [uploading, setUploading] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);

  async function pick(file: File | undefined) {
    setFileError(null);
    if (!file) return;
    if (file.size === 0) { setFileError("The file is empty. Please choose a non-empty document."); return; }
    if (file.size > MAX_FILE_SIZE) { setFileError(`File is too large (${(file.size / 1024 / 1024).toFixed(1)} MB). Maximum is 10 MB.`); return; }
    if (!ACCEPTED_FILE_TYPES.includes(file.type)) { setFileError(`Unsupported file type "${file.type}". Use PDF, PNG, JPG, or TXT.`); return; }

    setUploading(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      onChange(keccak256(bytes));
      setName(`${file.name} (${(file.size / 1024).toFixed(1)} KB)`);
    } catch {
      setFileError("Could not read the file. Please try again.");
    } finally {
      setUploading(false);
    }
  }
  return (
    <div className="card p-3">
      <p className="heading text-sm">Proof of shipment</p>
      <p className="mt-1 text-sm text-steel">Choose your bill of lading or shipping document. Only its fingerprint (a hash) is recorded on-chain. The file never leaves your browser.</p>
      {!manual ? (
        <div className="mt-3">
          <input type="file" accept={ACCEPTED_FILE_TYPES.join(",")} onChange={(e) => void pick(e.target.files?.[0])} className="block w-full text-sm file:mr-3 file:cursor-pointer file:rounded-card file:border file:border-ink file:bg-transparent file:px-3 file:py-2" aria-label="Shipping document" />
          {uploading && <p className="mt-1 text-sm text-steel">Reading file…</p>}
          {fileError && <p className="mt-1 text-sm text-port" role="alert">{fileError}</p>}
          <button className="mt-2 text-sm underline" onClick={() => { setManual(true); onChange(null); setName(null); setFileError(null); }}>I already have a fingerprint (32-byte hash)</button>
        </div>
      ) : (
        <div className="mt-3">
          <input className="field hash" placeholder="0x… (64 hex characters)" value={text} aria-label="Evidence hash"
            onChange={(e) => { setText(e.target.value.trim()); onChange(/^0x[0-9a-fA-F]{64}$/.test(e.target.value.trim()) && !/^0x0+$/.test(e.target.value.trim()) ? (e.target.value.trim() as Hex) : null); }} />
          <button className="mt-2 text-sm underline" onClick={() => { setManual(false); setText(""); onChange(null); setFileError(null); }}>Upload a file instead</button>
        </div>
      )}
      {value && <p className="mt-2 text-sm"><span className="text-steel">{name ? `${name} → ` : "Fingerprint: "}</span><span className="hash">{value}</span></p>}
    </div>
  );
}

function SplitSlider({ deal, token, bps, onChange }: { deal: DealView; token: Token; bps: number; onChange: (n: number) => void }) {
  const p = previewSplit(deal.amount, bps, deal.feeBps);
  const f = (n: bigint) => `${formatAmount(n, token.decimals)} ${token.symbol}`;
  return (
    <div className="card p-3">
      <label className="heading text-sm" htmlFor="split">How should the money be split?</label>
      <input id="split" type="range" min={0} max={10000} step={100} value={bps} onChange={(e) => onChange(Number(e.target.value))} className="mt-3 w-full accent-teal" />
      <div className="mt-2 flex justify-between text-sm text-steel"><span>All to exporter</span><span>All to importer</span></div>
      <dl className="mt-3 grid grid-cols-[1fr_auto] gap-y-1 text-sm">
        <dt>Importer gets back ({(bps / 100).toFixed(0)}%)</dt><dd className="num font-semibold">{f(p.toImporter)}</dd>
        <dt>Exporter receives ({(100 - bps / 100).toFixed(0)}%, after fee)</dt><dd className="num font-semibold">{f(p.toExporter)}</dd>
        <dt className="text-steel">Platform fee (on exporter’s share)</dt><dd className="num text-steel">{f(p.fee)}</dd>
      </dl>
    </div>
  );
}
