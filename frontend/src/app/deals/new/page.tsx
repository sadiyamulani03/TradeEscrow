"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useAccount, useChainId, usePublicClient } from "wagmi";
import { isAddress, keccak256, parseEventLogs, toBytes, type Abi, type Hex } from "viem";
import { useQuery } from "@tanstack/react-query";
import escrowV2Json from "@/lib/abi/TradeEscrowV2.json";
import { CHAIN, ESCROW_V2, IDENTITY_ARBITER_REGISTRY, TOKEN, TRACEABILITY_ANCHOR } from "@/lib/chain";
import { useMounted, useTokenInfo, useTx } from "@/lib/hooks";
import { parseAmount } from "@/lib/format";
import { dur } from "@/lib/deal";

const abi = escrowV2Json as Abi;
const toLocalInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

export default function NewDealPage() {
  const mounted = useMounted();
  const router = useRouter();
  const { address, isConnected } = useAccount();
  const chainId = useChainId();
  const client = usePublicClient({ chainId: CHAIN.id });
  const token = useTokenInfo();
  const tx = useTx();
  const [importer, setImporter] = useState("");
  const [amountText, setAmountText] = useState("");
  const [shipBy, setShipBy] = useState(() => toLocalInput(new Date(Date.now() + 14 * 86_400_000)));
  const [windowS, setWindowS] = useState(259_200);
  const [skills, setSkills] = useState("");
  const [request, setRequest] = useState<{ id: string; block: bigint } | null>(null);
  const [selectionFailed, setSelectionFailed] = useState(false);
  const amount = parseAmount(amountText, token.decimals);
  const deadline = Math.floor(new Date(shipBy).getTime() / 1000);
  const errors = useMemo(() => {
    const e: string[] = [];
    if (!isAddress(importer)) e.push("Enter a valid importer wallet address.");
    else if (importer.toLowerCase() === address?.toLowerCase()) e.push("The importer must be a different wallet.");
    if (!amount || amount <= 0n) e.push("Enter an amount above zero.");
    if (!Number.isFinite(deadline) || deadline < Math.floor(Date.now() / 1000) + 600) e.push("Choose a ship-by date at least 10 minutes away.");
    if (deadline > Math.floor(Date.now() / 1000) + 365 * 86_400) e.push("The ship-by date can be at most one year away.");
    return e;
  }, [importer, address, amount, deadline]);
  const wrongChain = isConnected && chainId !== CHAIN.id;

  const selection = useQuery({
    queryKey: ["tradeescrow-selection", ESCROW_V2, request?.id, request?.block.toString()],
    enabled: !!request && !!client && !!ESCROW_V2,
    refetchInterval: 8_000,
    queryFn: async () => {
      const logs = await client!.getLogs({ address: ESCROW_V2!, fromBlock: request!.block, toBlock: "latest" });
      const parsed = parseEventLogs({ abi, logs, strict: false }) as unknown as Array<{ eventName: string; args: { requestId?: bigint; dealId?: Hex; arbiter?: string } }>;
      const matching = parsed.find((log) => log.args.requestId?.toString() === request!.id && ["DealOpened", "DealSelectionFailed"].includes(log.eventName));
      if (matching?.eventName === "DealSelectionFailed") return { kind: "failed" as const };
      if (matching?.eventName === "DealOpened" && matching.args.dealId) return { kind: "opened" as const, dealId: matching.args.dealId, arbiter: matching.args.arbiter };
      return null;
    },
  });

  useEffect(() => {
    if (selection.data?.kind === "opened") router.replace(`/deals/assigned/${selection.data.dealId}`);
    if (selection.data?.kind === "failed") { setRequest(null); setSelectionFailed(true); }
  }, [selection.data, router]);
  if (!mounted) return null;
  if (!ESCROW_V2 || !TOKEN || !IDENTITY_ARBITER_REGISTRY || !TRACEABILITY_ANCHOR) return <main className="mx-auto max-w-2xl py-16"><h1 className="display text-3xl">TradeEscrow is not fully configured</h1><p className="mt-3 text-steel">Deal creation stays disabled until the escrow, payment token, identity/arbiter registry and traceability anchor are configured in the existing deployment.</p></main>;

  async function submit() {
    if (!address || !amount || errors.length || !client || !ESCROW_V2) return;
    const salt = `0x${Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("")}` as Hex;
    const requiredSkills = skills.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean).map((s) => keccak256(toBytes(s)));
    const receipt = await tx.run("Request escrow and neutral arbiter selection", {
      address: ESCROW_V2, abi, functionName: "requestDeal",
      args: [importer, amount, deadline, windowS, salt, requiredSkills],
    });
    if (!receipt) return;
    const parsed = parseEventLogs({ abi, logs: receipt.logs, eventName: "DealSelectionRequested", strict: false }) as unknown as Array<{ args: { requestId: bigint } }>;
    const event = parsed[0];
    if (!event) { tx.reset(); return; }
    setSelectionFailed(false);
    setRequest({ id: event.args.requestId.toString(), block: receipt.blockNumber });
  }

  async function cancel() {
    if (!request || !ESCROW_V2) return;
    const receipt = await tx.run("Cancel pending selection", { address: ESCROW_V2, abi, functionName: "cancelPendingDeal", args: [BigInt(request.id)] });
    if (receipt) setRequest(null);
  }

  return <main className="mx-auto max-w-3xl space-y-7 fade-up">
    <header><p className="eyebrow">Verified identity · Neutral assignment</p><h1 className="display mt-2 text-4xl">Create an escrow deal</h1><p className="mt-3 max-w-2xl text-steel">No party chooses the arbiter. TradeEscrow checks the approved identity roles and requests verifiable randomness from Chainlink VRF to select an eligible arbiter.</p></header>
    <section className="card glass space-y-4 p-5">
      <label className="block text-sm">Importer wallet<input className="field mt-1" value={importer} onChange={(e) => setImporter(e.target.value)} placeholder="0x…" /></label>
      <label className="block text-sm">Escrow amount (mDDSC)<input className="field mt-1" value={amountText} onChange={(e) => setAmountText(e.target.value)} inputMode="decimal" placeholder="100.00" /></label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-sm">Ship by<input className="field mt-1" type="datetime-local" value={shipBy} onChange={(e) => setShipBy(e.target.value)} /></label>
        <label className="block text-sm">Dispute window<select className="field mt-1" value={windowS} onChange={(e) => setWindowS(Number(e.target.value))}><option value={3600}>1 hour</option><option value={86400}>1 day</option><option value={259200}>3 days</option><option value={604800}>7 days</option><option value={1209600}>14 days</option><option value={2592000}>30 days</option></select></label>
      </div>
      <label className="block text-sm">Required arbiter skills (optional, comma-separated)<input className="field mt-1" value={skills} onChange={(e) => setSkills(e.target.value)} placeholder="electronics, textiles, customs" /><span className="mt-1 block text-xs text-steel">Skills are hashed before submission. The arbiter is selected only from the verified, available pool matching these skills.</span></label>
      {errors.map((e) => <p key={e} className="text-sm text-port">{e}</p>)}
      {wrongChain && <p role="alert" className="text-sm text-port">Switch to {CHAIN.name} before continuing.</p>}
      {!isConnected && <p className="text-sm text-steel">Connect your wallet to request a deal.</p>}
      <button className="btn btn-primary" disabled={!isConnected || wrongChain || errors.length > 0 || tx.busy || !!request} onClick={() => void submit()}>{tx.busy ? tx.statusMessage : "Request deal and automatic arbiter selection"}</button>
      {tx.error && <p role="alert" className="text-sm text-port">{tx.error.message}</p>}
    </section>
    {selectionFailed && <section className="card border border-port/30 p-4"><p className="text-sm font-semibold">No deal was created because the selection request was invalidated.</p><p className="mt-1 text-sm text-steel">Check that the arbiter pool still has eligible members and that the deal deadline has not expired, then submit a new request.</p></section>}
    {request && <section className="card border border-primary/30 p-5"><p className="eyebrow">VRF selection pending</p><h2 className="heading mt-2 text-xl">Your request is on-chain</h2><p className="mt-2 text-sm text-steel">Request ID: <span className="hash">{request.id}</span></p><p className="mt-3 text-sm">Waiting for Chainlink VRF to return randomness and the escrow to create the deal. Keep this page open; you can cancel while selection is pending.</p><p className="mt-2 text-xs text-steel">The exporter and importer cannot select, nominate or replace the arbiter.</p>{selection.isError && <p role="alert" className="mt-2 text-sm text-port">Could not check selection status. The on-chain request remains pending; refresh to retry.</p>}<button className="btn btn-ghost mt-4" disabled={tx.busy} onClick={() => void cancel()}>Cancel pending request</button></section>}
    <p className="text-xs text-steel">This flow requires an approved exporter credential for your wallet, an approved importer credential for the other party, and at least one eligible arbiter in the configured registry.</p>
    <p className="text-xs text-steel">{dur(windowS)} dispute window · Chain {CHAIN.id} · {TOKEN ? "mDDSC token configured" : "token not configured"}</p>
  </main>;
}
