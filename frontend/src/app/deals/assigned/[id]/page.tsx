"use client";

import { useParams } from "next/navigation";
import { useAccount, useReadContract } from "wagmi";
import { isHex, zeroAddress, type Abi, type Hex } from "viem";
import escrowV2Json from "@/lib/abi/TradeEscrowV2.json";
import { CHAIN, ESCROW_V2, TOKEN, explorerAddress } from "@/lib/chain";
import { tokenAbi, useMounted, useTokenInfo } from "@/lib/hooks";
import { toDealView } from "@/lib/deal";
import { formatAmount, shortAddr } from "@/lib/format";
import { DealActions } from "@/components/DealActions";
import { ProductTraceability } from "@/components/ProductTraceability";

const abi = escrowV2Json as Abi;

export default function AssignedDealPage() {
  const { id } = useParams<{ id: string }>();
  const mounted = useMounted();
  const { address } = useAccount();
  const token = useTokenInfo();
  const validId = typeof id === "string" && isHex(id, { strict: true }) && id.length === 66;
  const dealRead = useReadContract({ address: ESCROW_V2 ?? undefined, abi, functionName: "getDeal", args: [validId ? id as Hex : `0x${"0".repeat(64)}` as Hex], chainId: CHAIN.id, query: { enabled: !!ESCROW_V2 && validId, refetchInterval: 5000 } });
  const allowanceRead = useReadContract({ address: TOKEN ?? zeroAddress, abi: tokenAbi, functionName: "allowance", args: [address ?? zeroAddress, ESCROW_V2 ?? zeroAddress], chainId: CHAIN.id, query: { enabled: !!address && !!TOKEN && !!ESCROW_V2, refetchInterval: 5000 } });

  if (!mounted) return null;
  if (!ESCROW_V2) return <main className="mx-auto max-w-3xl py-16"><h1 className="display text-3xl">Neutral-assignment escrow is not configured</h1></main>;
  if (!validId) return <main className="mx-auto max-w-3xl py-16"><h1 className="display text-3xl">Invalid deal ID</h1></main>;
  if (dealRead.isLoading) return <main className="mx-auto max-w-3xl py-16"><p className="text-steel">Loading escrow deal…</p></main>;
  if (dealRead.isError || !dealRead.data) return <main className="mx-auto max-w-3xl py-16"><h1 className="display text-3xl">Deal unavailable</h1><p className="mt-3 text-steel">The escrow contract did not return this deal. Check the network and contract address.</p></main>;
  const deal = toDealView(id as Hex, dealRead.data as unknown as Parameters<typeof toDealView>[1]);
  if (deal.status === "None") return <main className="mx-auto max-w-3xl py-16"><h1 className="display text-3xl">Deal not found</h1></main>;
  const amount = formatAmount(deal.amount, token.decimals);
  return <main className="mx-auto max-w-4xl space-y-7 fade-up">
    <header><p className="eyebrow">TradeEscrow · Polygon {CHAIN.name}</p><h1 className="display mt-2 text-4xl">Escrow deal</h1><p className="mt-2 break-all font-mono text-xs text-steel">{deal.id}</p><p className="mt-3 text-sm text-steel">The arbiter was assigned automatically through verifiable randomness. Neither party selected this wallet. Neither party selected this wallet.</p></header>
    <section className="card glass p-5"><div className="flex flex-wrap items-center justify-between gap-3"><h2 className="heading text-xl">Deal status</h2><span className="rounded-full bg-primary/10 px-3 py-1 text-sm font-bold text-primary">{deal.status}</span></div><div className="mt-5 grid gap-4 sm:grid-cols-2"><Info label="Exporter" value={shortAddr(deal.exporter, 8)} /><Info label="Importer" value={shortAddr(deal.importer, 8)} /><Info label="Automatically assigned arbiter" value={shortAddr(deal.arbiter, 8)} /><Info label="Escrow amount" value={`${amount} ${token.symbol}`} /><Info label="Ship by" value={new Date(deal.exportDeadline * 1000).toLocaleString()} /><Info label="Dispute window" value={`${Math.round(deal.disputeWindow / 3600)} hours`} /></div><p className="mt-4 text-xs text-steel">Contract: {explorerAddress(ESCROW_V2) ? <a className="underline" href={explorerAddress(ESCROW_V2)!} target="_blank" rel="noreferrer">View escrow on explorer</a> : ESCROW_V2}</p></section>
    <section className="card glass p-5"><h2 className="heading mb-4 text-xl">Available actions</h2><DealActions deal={deal} token={{ decimals: token.decimals, symbol: token.symbol, balance: token.balance, allowance: allowanceRead.data as bigint | undefined }} escrowAddress={ESCROW_V2} contractAbi={abi} /></section>
    <section className="card glass p-5"><h2 className="heading mb-4 text-xl">Product traceability</h2><p className="mb-4 text-sm text-steel">Register product batches, record shipment checkpoints and share a public tracking link.</p><ProductTraceability deal={deal} /></section>
    <p className="text-xs text-steel">This deal uses automatic arbiter assignment. Earlier deals remain accessible under the original on-chain terms.</p>
  </main>;
}
function Info({ label, value }: { label: string; value: string }) { return <div><p className="text-xs text-steel">{label}</p><p className="mt-1 font-semibold">{value}</p></div>; }
