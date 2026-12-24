"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { useAccount, useBalance } from "wagmi";
import { useQuery } from "@tanstack/react-query";
import type { Hex } from "viem";
import { api, type ApiDeal, type ApiStats } from "@/lib/api";
import { toDealView, rolesOf, yourMove, nextDeadline, type DealView, type Role } from "@/lib/deal";
import { formatAmount, shortAddr } from "@/lib/format";
import { CHAIN, DEPLOYED, ESCROW, ESCROW_V2, FAUCET_URL, GAS_SYMBOL, TOKEN } from "@/lib/chain";
import { tokenAbi, useMounted, useNow, useTokenInfo, useTx } from "@/lib/hooks";
import { Stamp } from "@/components/Stamp";
import { Countdown } from "@/components/Countdown";
import { SkeletonRows } from "@/components/Skeleton";

type Filter = "all" | Role;
const FILTERS: Array<[Filter, string]> = [["all", "All my deals"], ["exporter", "As exporter"], ["importer", "As importer"], ["arbiter", "As arbiter"]];

export default function Dashboard() {
  const mounted = useMounted();
  const { address, isConnected } = useAccount();
  const now = useNow();
  const token = useTokenInfo();
  const [filter, setFilter] = useState<Filter>("all");
  const [onlyMine, setOnlyMine] = useState(false);
  const [query, setQuery] = useState("");

  const deals = useQuery({
    queryKey: ["deals", address],
    enabled: !!address,
    refetchInterval: 6000,
    queryFn: () => api<{ total: number; deals: ApiDeal[] }>(`/api/deals?address=${address}&limit=100`),
  });
  const stats = useQuery({ queryKey: ["stats"], refetchInterval: 15000, queryFn: () => api<ApiStats>("/api/stats") });
  const gas = useBalance({ address, query: { enabled: !!address } });

  const apiDeals = deals.data?.deals ?? [];
  const contractByDeal = new Map(apiDeals.map((d) => [d.id, d.contractAddress?.toLowerCase() ?? null]));
  const views: DealView[] = apiDeals.map((d) => toDealView(d.id as Hex, { ...d, status: d.status as never, amount: d.amount }));
  const ctx = { now, balance: token.balance, allowance: token.allowance };
  const q = query.trim().toLowerCase();
  const rows = useMemo(
    () =>
      views
        .filter((d) => filter === "all" || rolesOf(d, address).includes(filter))
        .filter((d) => !onlyMine || yourMove(d, address, ctx) !== null)
        .filter((d) => !q || d.id.toLowerCase().includes(q) || d.exporter.includes(q) || d.importer.includes(q) || d.arbiter.includes(q)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [views, filter, onlyMine, q, address, now, token.allowance, token.balance],
  );
  const waiting = views.filter((d) => yourMove(d, address, ctx) !== null).length;
  const lowGas = gas.data !== undefined && gas.data.value === 0n;

  if (!mounted) return null;
  if (!isConnected || !address) {
    return (
      <div className="mx-auto max-w-xl py-16 text-center fade-up">
        <h1 className="display text-4xl">Your deals</h1>
        <p className="mt-4 text-steel">Sign in to see the deals you’re part of and the action each one is waiting for.</p>
        <p className="mt-2 text-sm text-steel">Use the “Sign in” button at the top right — with Google, or any wallet.</p>
      </div>
    );
  }

  return (
    <div className="space-y-8 fade-up">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="display text-4xl">Your deals</h1>
          <p className="mt-2 text-steel">
            {waiting > 0 ? <><strong className="text-ink">{waiting}</strong> {waiting === 1 ? "deal is" : "deals are"} waiting for you.</> : "Nothing is waiting on you right now."}
          </p>
        </div>
        <Link href="/deals/new" className="btn btn-primary shimmer">Start a deal</Link>
      </div>

      <div className="grid gap-4 md:grid-cols-[1.2fr_1fr]">
        <WalletCard balance={token.balance} decimals={token.decimals} symbol={token.symbol} address={address} lowGas={lowGas} />
        <div className="card glass hover-lift grid sm:grid-cols-3 divide-x divide-line p-4 text-sm" aria-label="Network totals">
          <Stat label="In escrow now" value={stats.data ? formatAmount(BigInt(stats.data.lockedAmount), stats.data.tokenDecimals) : "–"} />
          <Stat label="Settled" value={stats.data ? formatAmount(BigInt(stats.data.settledAmount), stats.data.tokenDecimals) : "–"} />
          <Stat label="Deals" value={stats.data ? String(stats.data.totalDeals) : "–"} />
        </div>
      </div>

      <section aria-label="Deals">
        <div className="flex flex-wrap items-center gap-2 border-b border-line pb-3">
          {FILTERS.map(([k, label]) => (
            <button key={k} onClick={() => setFilter(k)} aria-pressed={filter === k}
              className={`rounded-card border px-3 py-1.5 text-sm font-medium transition-colors ${filter === k ? "border-primary bg-primary text-white" : "border-line bg-sheet hover:border-ink"}`}>{label}</button>
          ))}
          <div className="relative ml-auto">
            <svg className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-steel" width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden><circle cx="11" cy="11" r="7" stroke="currentColor" strokeWidth="2" /><path d="M21 21l-4-4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by deal id or address" aria-label="Search deals" className="field !min-h-9 w-full sm:w-56 py-1.5 pl-8 text-sm" />
          </div>
          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <input type="checkbox" checked={onlyMine} onChange={(e) => setOnlyMine(e.target.checked)} className="size-4 accent-teal" />
            Only waiting on me
          </label>
        </div>

        {deals.isLoading && <SkeletonRows />}
        {deals.isError && (
          <p role="alert" className="py-10 text-port">
            Couldn’t load the deal list from the server. The deals themselves are safe on-chain; open one by its link to act on it, or retry in a moment.
          </p>
        )}
        {!deals.isLoading && !deals.isError && rows.length === 0 && (
          <div className="py-14 text-center">
            <div className="mx-auto mb-4 flex size-14 items-center justify-center rounded-full bg-primary/10 text-primary">
              <svg width="26" height="26" viewBox="0 0 24 24" fill="none" aria-hidden><path d="M3 7l9-4 9 4-9 4-9-4z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" /><path d="M3 7v10l9 4 9-4V7" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" /></svg>
            </div>
            <p className="heading text-xl">{views.length === 0 ? "No deals for this wallet yet" : "No deals match"}</p>
            <p className="mx-auto mt-2 max-w-md text-steel">
              {views.length === 0 ? "Open a deal as an exporter, or ask your exporter to send you a deal link." : "Try another filter or search term."}
            </p>
            {views.length === 0 && <Link href="/deals/new" className="btn btn-primary mt-5">Start a deal</Link>}
          </div>
        )}

        <ul className="divide-y divide-line">
          {rows.map((d) => {
            const roles = rolesOf(d, address);
            const move = yourMove(d, address, ctx);
            const dl = nextDeadline(d, now);
            const other = roles.includes("exporter") ? d.importer : d.exporter;
            return (
              <li key={d.id}>
                <Link href={contractByDeal.get(d.id) && contractByDeal.get(d.id) === ESCROW_V2?.toLowerCase() ? `/deals/assigned/${d.id}` : `/deals/${d.id}`} className="grid items-start gap-x-4 gap-y-2 rounded-card py-4 transition-colors hover:bg-sheet/60 sm:items-center sm:grid-cols-[9rem_7rem_minmax(10rem,1fr)_9rem_minmax(9rem,10rem)] sm:px-2">
                  <span className="sm:justify-self-start"><Stamp status={d.status} size="sm" /></span>
                  <span className="hash text-steel">{d.id.slice(0, 8)}…{d.id.slice(-4)}</span>
                  <span className="text-sm">
                    <span className="font-semibold">{roles.map((r) => r[0]!.toUpperCase() + r.slice(1)).join(" + ")}</span>
                    <span className="text-steel"> · with {shortAddr(other)}</span>
                  </span>
                  <span className="num font-semibold sm:text-right">{formatAmount(d.amount, token.decimals)} <span className="font-normal text-steel">{token.symbol}</span></span>
                  <span className="text-sm text-steel sm:text-right">
                    {move ? <span className="font-semibold text-teal-deep">Your move: {move.label}</span>
                      : dl && !dl.passed ? <>{dl.label} <Countdown to={dl.at} /></> : null}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="px-3 first:pl-0">
      <div className="text-steel">{label}</div>
      <div className="num mt-1 text-lg font-semibold">{value}</div>
    </div>
  );
}

function WalletCard({ balance, decimals, symbol, address, lowGas }: { balance?: bigint; decimals: number; symbol: string; address: string; lowGas: boolean }) {
  const tx = useTx();
  const mint = () => tx.run("Get test mDDSC", { address: TOKEN!, abi: tokenAbi, functionName: "mint", args: [address, 1_000n * 10n ** BigInt(decimals)] });
  return (
    <div className="card glass hover-lift p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-sm text-steel">Your balance</div>
          <div className="num text-2xl font-semibold">{balance === undefined ? "–" : formatAmount(balance, decimals)} <span className="text-base font-normal text-steel">{symbol}</span></div>
        </div>
        <button className="btn btn-ghost" disabled={!DEPLOYED || tx.busy} onClick={mint}>
          {tx.phase === "awaiting_wallet" ? "Confirm in your wallet…" : tx.phase === "confirming" ? "Adding…" : "Get 1,000 test mDDSC"}
        </button>
      </div>
      {tx.error && <p role="alert" className="mt-2 text-sm text-port">{tx.error.message}</p>}
      {lowGas && (
        <p role="alert" className="mt-3 rounded-card bg-buoy/20 p-2 text-sm">
          You have no {GAS_SYMBOL} to pay network fees on {CHAIN.name}.{" "}
          {FAUCET_URL ? <a className="font-semibold underline" href={FAUCET_URL} target="_blank" rel="noreferrer">Get free test {GAS_SYMBOL}</a> : "Get some from a faucet."}
        </p>
      )}
      {ESCROW && <p className="mt-3 text-xs text-steel">Escrow contract <span className="hash">{shortAddr(ESCROW, 6)}</span></p>}
    </div>
  );
}
