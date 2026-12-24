"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import type { Hex } from "viem";
import { api, type ApiDeal, type ApiStats } from "@/lib/api";
import { toDealView, STATUS, type StatusName } from "@/lib/deal";
import { formatAmount, fmtDateTime, shortAddr } from "@/lib/format";
import { useMounted } from "@/lib/hooks";
import { ESCROW_V2 } from "@/lib/chain";
import { Stamp } from "@/components/Stamp";
import { SkeletonRows } from "@/components/Skeleton";

const BAR_COLOR: Partial<Record<StatusName, string>> = {
  Unfunded: "bg-steel/40", Funded: "bg-teal", Shipped: "bg-harbor", Released: "bg-leaf",
  Reclaimed: "bg-steel/40", Disputed: "bg-buoy", Resolved: "bg-primary", Cancelled: "bg-steel/20",
};

/** A public, no-sign-in view of what's happening on the network right now — the "nothing to hide" page. */
export default function Activity() {
  const mounted = useMounted();
  const stats = useQuery({ queryKey: ["stats"], refetchInterval: 10_000, queryFn: () => api<ApiStats>("/api/stats") });
  const recent = useQuery({
    queryKey: ["deals", "all"], refetchInterval: 8_000,
    queryFn: () => api<{ total: number; deals: ApiDeal[] }>("/api/deals?limit=25"),
  });
  if (!mounted) return null;

  const total = stats.data?.totalDeals ?? 0;
  const byStatus = stats.data?.byStatus ?? {};

  return (
    <div className="space-y-8 fade-up">
      <div>
        <h1 className="display text-4xl">Network activity</h1>
        <p className="mt-2 max-w-xl text-steel">Every deal below is public on-chain data — the same thing you'd see reading the contract directly. Nothing here is edited by us.</p>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard label="Total deals" value={stats.data ? String(total) : "–"} />
        <StatCard label="Locked right now" value={stats.data ? `${formatAmount(BigInt(stats.data.lockedAmount), stats.data.tokenDecimals)} mDDSC` : "–"} />
        <StatCard label="Settled all-time" value={stats.data ? `${formatAmount(BigInt(stats.data.settledAmount), stats.data.tokenDecimals)} mDDSC` : "–"} />
      </div>

      {total > 0 && (
        <section className="card glass p-5" aria-label="Deals by status">
          <h2 className="heading text-sm text-steel">By status</h2>
          <div className="mt-3 flex h-3 overflow-hidden rounded-full bg-line/40">
            {STATUS.filter((s) => s !== "None").map((s) => {
              const n = byStatus[s] ?? 0;
              if (!n) return null;
              return <div key={s} title={`${s}: ${n}`} className={BAR_COLOR[s]} style={{ width: `${(n / total) * 100}%` }} />;
            })}
          </div>
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-steel">
            {STATUS.filter((s) => s !== "None" && byStatus[s]).map((s) => (
              <span key={s} className="inline-flex items-center gap-1.5"><span className={`size-2 rounded-full ${BAR_COLOR[s]}`} />{s} ({byStatus[s]})</span>
            ))}
          </div>
        </section>
      )}

      <section aria-label="Recent deals">
        <h2 className="heading mb-3 text-lg">Most recent</h2>
        {recent.isLoading && <SkeletonRows rows={6} />}
        {recent.isError && <p role="alert" className="text-port">Couldn’t load recent activity. Try again shortly.</p>}
        {!recent.isLoading && !recent.isError && (recent.data?.deals.length ?? 0) === 0 && (
          <p className="text-steel">No deals have been opened on this network yet. <Link href="/deals/new" className="underline">Start the first one</Link>.</p>
        )}
        <ul className="divide-y divide-line">
          {(recent.data?.deals ?? []).map((d) => {
            const view = toDealView(d.id as Hex, { ...d, status: d.status as never, amount: d.amount });
            return (
              <li key={d.id}>
                <Link href={d.contractAddress?.toLowerCase() === ESCROW_V2?.toLowerCase() ? `/deals/assigned/${d.id}` : `/deals/${d.id}`} className="grid items-center gap-x-4 gap-y-1 rounded-card py-3.5 transition-colors hover:bg-sheet/60 sm:grid-cols-[10rem_1fr_9rem_10rem_8rem] sm:px-2">
                  <span className="hash text-steel">{d.id.slice(0, 10)}…{d.id.slice(-4)}</span>
                  <span className="text-sm text-steel">{shortAddr(view.exporter)} → {shortAddr(view.importer)}</span>
                  <span className="num font-semibold sm:text-right">{formatAmount(view.amount, stats.data?.tokenDecimals ?? 2)}</span>
                  <span className="text-sm text-steel">{fmtDateTime(d.updatedAt)}</span>
                  <span className="sm:text-right"><Stamp status={view.status} size="sm" /></span>
                </Link>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="card glass hover-lift p-5">
      <div className="text-sm text-steel">{label}</div>
      <div className="num mt-1 text-2xl font-semibold">{value}</div>
    </div>
  );
}
