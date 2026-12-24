"use client";

import { useParams, useSearchParams } from "next/navigation";
import Link from "next/link";
import { useAccount } from "wagmi";
import { useReadContract } from "wagmi";
import type { Hex } from "viem";
import { CHAIN, DEPLOYED, ESCROW, explorerAddress } from "@/lib/chain";
import { escrowAbi, useChanged, useMounted, useNow, useTokenInfo } from "@/lib/hooks";
import { nextDeadline, rolesOf, toDealView, dur } from "@/lib/deal";
import { formatAmount, fmtDateTime, shortHash } from "@/lib/format";
import { Stamp } from "@/components/Stamp";
import { Countdown } from "@/components/Countdown";
import { DealActions } from "@/components/DealActions";
import { Notes, Party, ShareLink, Timeline } from "@/components/DealParts";
import { ProductTraceability } from "@/components/ProductTraceability";
import { useEffect, useRef } from "react";
import confetti from "canvas-confetti";

export default function DealPage() {
  const mounted = useMounted();
  const { id } = useParams<{ id: string }>();
  const created = useSearchParams().get("created") === "1";
  const { address } = useAccount();
  const now = useNow();
  const token = useTokenInfo();
  const valid = /^0x[0-9a-fA-F]{64}$/.test(id ?? "");

  const read = useReadContract({
    address: ESCROW ?? undefined, abi: escrowAbi, functionName: "getDeal", args: [id as Hex], chainId: CHAIN.id,
    query: { enabled: DEPLOYED && valid, refetchInterval: 4000 },
  });
  const raw = read.data as Record<string, unknown> | undefined;
  const deal = raw ? toDealView(id as Hex, raw as never) : null;
  const changed = useChanged(deal?.status);

  const celebrated = useRef(false);
  useEffect(() => {
    if (!deal) return;
    const success = deal.status === "Released" || (deal.status === "Resolved" && changed);
    if (success && changed && !celebrated.current) {
      celebrated.current = true;
      const colors = ["#533afd", "#0e7c76", "#d97706"];
      void confetti({ particleCount: 90, spread: 70, origin: { y: 0.3 }, colors, disableForReducedMotion: true });
    }
  }, [deal, changed]);

  if (!mounted) return null;
  if (!valid) return <Missing title="That isn’t a valid deal link" text="A deal id is 66 characters starting with 0x. Check the link you were sent." />;
  if (!DEPLOYED) return <Missing title="Contracts not deployed" text={`The escrow contracts aren’t deployed on ${CHAIN.name} yet.`} />;
  if (read.isLoading) return <p className="py-16 text-center text-steel">Reading the deal from {CHAIN.name}…</p>;
  if (read.isError) return <Missing title="Couldn’t read the deal" text="The network didn’t respond. Check your connection and refresh." />;
  if (!deal || deal.status === "None") return <Missing title="Deal not found" text={`No deal with this id exists on ${CHAIN.name}. If you were sent this link, check that your wallet is on the same network.`} />;

  const roles = rolesOf(deal, address);
  const dl = now ? nextDeadline(deal, now) : null;
  const tok = { decimals: token.decimals, symbol: token.symbol };
  const feePct = (deal.feeBps / 100).toFixed(2);

  return (
    <div className="space-y-8 fade-up">
      <Link href="/dashboard" className="text-sm text-steel underline">← Your deals</Link>
      <button
        className="btn btn-ghost no-print"
        onClick={() => window.print()}
        title="Export deal as PDF"
      >
        Export as PDF
      </button>

      <header className="flex flex-col items-start gap-4">
        <div className="flex flex-col items-start gap-4">
          <Stamp status={deal.status} animate={changed} />
          <div>
            <h1 className="display text-4xl num">{formatAmount(deal.amount, token.decimals)} <span className="text-2xl text-steel">{token.symbol}</span></h1>
            <p className="mt-2 hash text-steel" title={deal.id}>{shortHash(deal.id)}</p>
            {dl && (
              <p className="mt-3">
                <span className="text-steel">{dl.label}: </span>
                <strong>{fmtDateTime(dl.at)}</strong>
                <span className="text-steel"> · {dl.passed ? "passed" : <>in <Countdown to={dl.at} /></>}</span>
              </p>
            )}
          </div>
        </div>
      </header>

      <div className="print-section">
        {created && deal.status === "Unfunded" && roles.includes("exporter") && <ShareLink id={deal.id} />}

        <div className="grid gap-8 lg:grid-cols-[1.25fr_1fr]">
          <div className="space-y-8">
            <section className="card glass hover-lift p-5" aria-labelledby="act-h">
              <h2 id="act-h" className="heading text-lg">What happens next</h2>
              <div className="mt-4"><DealActions deal={deal} token={{ ...tok, balance: token.balance, allowance: token.allowance }} /></div>
            </section>

            {!created && deal.status === "Unfunded" && roles.includes("exporter") && <ShareLink id={deal.id} />}

            <section aria-labelledby="hist-h">
              <h2 id="hist-h" className="heading text-lg">History</h2>
              <div className="mt-4"><Timeline id={deal.id} tok={tok} /></div>
            </section>

            <section aria-labelledby="trace-h">
              <h2 id="trace-h" className="heading text-lg">Product traceability</h2>
              <p className="mt-1 text-sm text-steel">Register product batches, record shipment checkpoints and share a public tracking link with a QR code.</p>
              <div className="mt-4"><ProductTraceability deal={deal} /></div>
            </section>
          </div>

          <div className="space-y-6 print-break">
            <section className="card glass p-5" aria-labelledby="parties-h">
              <h2 id="parties-h" className="heading text-lg">Parties</h2>
              <dl className="mt-2 divide-y divide-line">
                <Party role="exporter" addr={deal.exporter} you={roles.includes("exporter")} />
                <Party role="importer" addr={deal.importer} you={roles.includes("importer")} />
                <Party role="arbiter" addr={deal.arbiter} you={roles.includes("arbiter")} />
              </dl>
            </section>

            <section className="card glass p-5" aria-labelledby="terms-h">
              <h2 id="terms-h" className="heading text-lg">Terms</h2>
              <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
                <dt className="text-steel">Ship by</dt><dd>{fmtDateTime(deal.exportDeadline)}</dd>
                <dt className="text-steel">Inspection window</dt><dd>{dur(deal.disputeWindow)} after shipping</dd>
                <dt className="text-steel">Fee</dt><dd>{feePct}%, charged to the exporter only on payout. Refunds are free.</dd>
                {deal.evidenceHash && (<><dt className="text-steel">Shipping proof</dt><dd className="hash">{deal.evidenceHash}</dd></>)}
                <dt className="text-steel">Contract</dt>
                <dd>{ESCROW && explorerAddress(ESCROW) ? <a className="underline" href={explorerAddress(ESCROW)!} target="_blank" rel="noreferrer">View on explorer</a> : "–"}</dd>
              </dl>
            </section>

            <Notes deal={deal} isParticipant={roles.length > 0} />
          </div>
        </div>
      </div>
    </div>
  );
}

function Missing({ title, text }: { title: string; text: string }) {
  return (
    <div className="mx-auto max-w-lg py-16 text-center">
      <h1 className="display text-3xl">{title}</h1>
      <p className="mt-3 text-steel">{text}</p>
      <Link href="/dashboard" className="btn btn-ghost mt-6">Go to your deals</Link>
    </div>
  );
}
