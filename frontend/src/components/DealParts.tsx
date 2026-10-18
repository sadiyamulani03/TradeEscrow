"use client";

import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { QRCodeSVG } from "qrcode.react";
import { api, ApiError, type ApiTimelineEvent } from "@/lib/api";
import { formatAmount, fmtDateTime, shortAddr, shortHash } from "@/lib/format";
import { explorerAddress, explorerTx } from "@/lib/chain";
import type { DealView, Role } from "@/lib/deal";
import { useSession } from "./Session";

interface Tok { decimals: number; symbol: string }

export function Party({ role, addr, you }: { role: Role; addr: string; you: boolean }) {
  const href = explorerAddress(addr);
  return (
    <div className="flex items-baseline justify-between gap-3 py-2">
      <dt className="w-20 shrink-0 text-steel">{role[0]!.toUpperCase() + role.slice(1)}</dt>
      <dd className="flex min-w-0 flex-1 items-center gap-2">
        {href ? <a className="hash underline-offset-2 hover:underline" href={href} target="_blank" rel="noreferrer" title={addr}>{shortAddr(addr, 6)}</a> : <span className="hash" title={addr}>{shortAddr(addr, 6)}</span>}
        {you && <span className="rounded-full bg-teal px-2 py-0.5 text-xs font-semibold text-white">You</span>}
      </dd>
    </div>
  );
}

function describe(e: ApiTimelineEvent, t: Tok): string {
  const f = (v?: string) => `${formatAmount(BigInt(v ?? "0"), t.decimals)} ${t.symbol}`;
  const a = e.args;
  switch (e.event) {
    case "DealOpened": return `Exporter opened the deal for ${f(a.amount)}`;
    case "DealFunded": return `Importer locked ${f(a.amount)} in escrow`;
    case "DealShipped": return `Exporter marked the goods shipped (proof ${shortHash(a.evidenceHash ?? "")})`;
    case "DealReleased": return `Payment released: ${f(a.toExporter)} to the exporter, ${f(a.fee)} fee`;
    case "DealReclaimed": return `Nothing shipped in time: ${f(a.toImporter)} refunded to the importer`;
    case "DealDisputed": return "A dispute was raised";
    case "DealResolved": return a.byTimeout === "true"
      ? `Arbiter didn’t rule in time. Split 50/50: ${f(a.toImporter)} to importer, ${f(a.toExporter)} to exporter`
      : `Arbiter ruled: ${f(a.toImporter)} to importer, ${f(a.toExporter)} to exporter`;
    case "DealCancelled": return "Deal cancelled before funding";
    default: return e.event;
  }
}

export function Timeline({ id, tok }: { id: string; tok: Tok }) {
  const q = useQuery({
    queryKey: ["timeline", id], refetchInterval: 6000, retry: false,
    queryFn: () => api<{ timeline: ApiTimelineEvent[]; inSync: boolean | null }>(`/api/deals/${id}`),
  });
  if (q.isLoading) return <p className="text-sm text-steel">Loading history…</p>;
  if (q.isError) {
    const waiting = q.error instanceof ApiError && q.error.status === 404;
    return <p className="text-sm text-steel">{waiting ? "History will appear once the server has seen this deal on-chain (usually under a minute)." : "History is unavailable right now. The status shown is read directly from the chain."}</p>;
  }
  return (
    <ol className="relative space-y-4 border-l-2 border-line pl-5">
      {q.data!.timeline.map((e) => (
        <li key={`${e.blockNumber}-${e.event}-${e.txHash}`} className="relative">
          <span className="absolute -left-[1.62rem] top-1.5 size-2.5 rounded-full border-2 border-ink bg-sheet" aria-hidden />
          <p>{describe(e, tok)}</p>
          <p className="text-sm text-steel">
            {fmtDateTime(e.time)}
            {explorerTx(e.txHash) && <> · <a className="underline" href={explorerTx(e.txHash)!} target="_blank" rel="noreferrer">transaction</a></>}
          </p>
        </li>
      ))}
    </ol>
  );
}

export function ShareLink({ id }: { id: string }) {
  const [url, setUrl] = useState("");
  const [copied, setCopied] = useState(false);
  useEffect(() => setUrl(`${window.location.origin}/deals/${id}`), [id]);
  return (
    <div className="card p-4">
      <h3 className="heading">Send this deal to your buyer</h3>
      <p className="mt-1 text-sm text-steel">They open the link, connect their wallet, and lock the payment.</p>
      <div className="mt-3 flex flex-wrap items-start gap-4">
        {url && <div className="rounded-card border border-line bg-white p-2"><QRCodeSVG value={url} size={112} /></div>}
        <div className="min-w-0 flex-1">
          <input readOnly className="field hash" value={url} aria-label="Deal link" onFocus={(e) => e.currentTarget.select()} />
          <button className="btn btn-ghost mt-2" onClick={async () => { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 2000); }}>{copied ? "Copied" : "Copy link"}</button>
        </div>
      </div>
    </div>
  );
}

interface Meta { title: string | null; goods: string | null; invoiceRef: string | null; notes: string | null }

export function Notes({ deal, isParticipant }: { deal: DealView; isParticipant: boolean }) {
  const { signedIn, signIn, busy, error } = useSession();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["meta", deal.id], enabled: signedIn && isParticipant, retry: false,
    queryFn: () => api<{ meta: Meta | null }>(`/api/deals/${deal.id}/meta`),
  });
  const [form, setForm] = useState<Meta>({ title: "", goods: "", invoiceRef: "", notes: "" });
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { if (q.data?.meta) setForm({ title: q.data.meta.title ?? "", goods: q.data.meta.goods ?? "", invoiceRef: q.data.meta.invoiceRef ?? "", notes: q.data.meta.notes ?? "" }); }, [q.data]);

  if (!isParticipant) return null;
  return (
    <section className="card p-4" aria-labelledby="notes-h">
      <h3 id="notes-h" className="heading">Private notes</h3>
      <p className="mt-1 text-sm text-steel">Visible only to the exporter, importer and arbiter after they sign in with their wallet. Stored off-chain.</p>
      {!signedIn ? (
        <div className="mt-3">
          <button className="btn btn-ghost" disabled={busy} onClick={() => void signIn()}>{busy ? "Check your wallet…" : "Sign in to view or edit"}</button>
          <p className="mt-2 text-xs text-steel">Signing a message is free and doesn’t move funds.</p>
          {error && <p role="alert" className="mt-2 text-sm text-port">{error}</p>}
        </div>
      ) : (
        <form className="mt-3 space-y-3" onSubmit={async (e) => {
          e.preventDefault(); setErr(null); setSaved(false);
          try {
            await api(`/api/deals/${deal.id}/meta`, { method: "PUT", body: JSON.stringify({ title: form.title ?? "", goods: form.goods ?? "", invoiceRef: form.invoiceRef ?? "", notes: form.notes ?? "" }) });
            setSaved(true); await qc.invalidateQueries({ queryKey: ["meta", deal.id] });
          } catch (x) { setErr(x instanceof ApiError ? x.message : "Couldn’t save notes."); }
        }}>
          <input className="field" placeholder="Title (e.g. Basmati rice, 20 ft container)" maxLength={120} value={form.title ?? ""} onChange={(e) => setForm({ ...form, title: e.target.value })} aria-label="Title" />
          <input className="field" placeholder="Invoice or PO reference" maxLength={80} value={form.invoiceRef ?? ""} onChange={(e) => setForm({ ...form, invoiceRef: e.target.value })} aria-label="Invoice reference" />
          <textarea className="field" rows={2} placeholder="Goods description" maxLength={2000} value={form.goods ?? ""} onChange={(e) => setForm({ ...form, goods: e.target.value })} aria-label="Goods" />
          <textarea className="field" rows={3} placeholder="Notes for the other parties or the arbiter" maxLength={2000} value={form.notes ?? ""} onChange={(e) => setForm({ ...form, notes: e.target.value })} aria-label="Notes" />
          <div className="flex items-center gap-3">
            <button className="btn btn-ink" type="submit">Save notes</button>
            {saved && <span role="status" className="text-sm text-teal-deep">Saved</span>}
            {err && <span role="alert" className="text-sm text-port">{err}</span>}
          </div>
        </form>
      )}
    </section>
  );
}
