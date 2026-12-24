"use client";

import { useParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";

type PublicTrace = { product: { name: string; description: string | null; quantity: number; unit: string; originCountry: string | null; createdAt: number }; anchor: { registered: boolean; latestHash: string | null; checkpointCount: number; matchesOffchain: boolean; unavailable?: boolean } | null; checkpoints: Array<{ type: string; eventAt: number; receivedAt: number; location: string | null; countryCode: string | null; evidenceHash: string | null; checkpointHash: string; previousHash: string | null }> };
const title = (s: string) => s.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase());

export default function PublicTrackingPage() {
  const { token } = useParams<{ token: string }>();
  const valid = /^[a-f0-9]{64}$/.test(token ?? "");
  const trace = useQuery({ queryKey: ["public-trace", token], enabled: valid, queryFn: () => api<PublicTrace>(`/api/track/${token}`) });
  if (!valid) return <main className="mx-auto max-w-3xl px-4 py-16"><h1 className="display text-3xl">Invalid tracking link</h1></main>;
  if (trace.isLoading) return <main className="mx-auto max-w-3xl px-4 py-16"><p className="text-steel">Loading product journey…</p></main>;
  if (trace.isError || !trace.data) return <main className="mx-auto max-w-3xl px-4 py-16"><h1 className="display text-3xl">Tracking record unavailable</h1><p className="mt-3 text-steel">This tracking link may be invalid or the product has no public tracking record.</p></main>;
  const { product, checkpoints, anchor } = trace.data;
  return <main className="mx-auto max-w-3xl space-y-8 px-4 py-12 fade-up">
    <div><p className="text-xs font-bold uppercase tracking-widest text-primary">TradeEscrow · Public tracking</p><h1 className="display mt-2 text-4xl">{product.name}</h1><p className="mt-2 text-steel">{product.quantity} {product.unit}{product.originCountry ? ` · Origin ${product.originCountry}` : ""}</p>{product.description && <p className="mt-3">{product.description}</p>}</div>
    {anchor && <section className="card p-4"><h2 className="heading">On-chain integrity</h2><p className="mt-2 text-sm">{anchor.unavailable ? "The on-chain anchor could not be reached." : !anchor.registered ? "This product has not been registered with the configured on-chain anchor." : anchor.matchesOffchain ? `Verified: ${anchor.checkpointCount} checkpoint commitments match the on-chain hash-chain head.` : "Integrity mismatch: the off-chain record and on-chain commitment do not currently match."}</p>{anchor.latestHash && <p className="mt-2 break-all font-mono text-[10px] text-steel">On-chain latest hash: {anchor.latestHash}</p>}</section>}
    <section className="card p-5"><h2 className="heading text-xl">Product journey</h2>{checkpoints.length === 0 ? <p className="mt-4 text-sm text-steel">No public checkpoints have been shared yet.</p> : <ol className="mt-5 space-y-5">{checkpoints.map((c, i) => <li key={`${c.checkpointHash}-${i}`} className="relative border-l-2 border-primary/30 pb-1 pl-5"><span className="absolute -left-[7px] top-1 size-3 rounded-full border-2 border-paper bg-primary" /><h3 className="heading">{title(c.type)}</h3><p className="mt-1 text-sm text-steel">{[c.location, c.countryCode].filter(Boolean).join(" · ") || "Location not provided"}</p><time className="text-xs text-steel" dateTime={new Date(c.eventAt * 1000).toISOString()}>{new Date(c.eventAt * 1000).toLocaleString()}</time><p className="mt-2 break-all font-mono text-[10px] text-steel">Checkpoint SHA-256: {c.checkpointHash}</p><p className="mt-1 text-[11px] text-steel">{c.previousHash ? `Previous checkpoint: ${c.previousHash}` : "First checkpoint"}</p></li>)}</ol>}</section>
    <p className="text-xs text-steel">This page shows only checkpoints marked public by authorized deal participants. When the anchor is configured, the integrity panel compares the on-chain hash-chain head and checkpoint count with the complete off-chain record. Documents and private checkpoint details remain off-chain.</p>
  </main>;
}
