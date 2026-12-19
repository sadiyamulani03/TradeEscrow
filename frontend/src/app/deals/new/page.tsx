"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useAccount, useChainId } from "wagmi";
import { isAddress, parseEventLogs, type Hex } from "viem";
import { CHAIN, DEPLOYED, ESCROW } from "@/lib/chain";
import { escrowAbi, useFeeBps, useMounted, useTokenInfo, useTx } from "@/lib/hooks";
import { formatAmount, parseAmount, shortAddr } from "@/lib/format";
import { dur } from "@/lib/deal";
import { api } from "@/lib/api";

const WINDOWS: Array<[string, number]> = [
  ["5 minutes (for demos)", 300], ["1 hour", 3600], ["1 day", 86_400], ["3 days", 259_200], ["7 days", 604_800], ["14 days", 1_209_600], ["30 days", 2_592_000],
];

const toLocalInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

export default function NewDeal() {
  const mounted = useMounted();
  const router = useRouter();
  const { address, isConnected } = useAccount();
  const walletChain = useChainId();
  const token = useTokenInfo();
  const feeBps = useFeeBps();
  const tx = useTx();

  const [importer, setImporter] = useState("");
  const [arbiter, setArbiter] = useState("");
  const [amountText, setAmountText] = useState("");
  const [shipBy, setShipBy] = useState(() => toLocalInput(new Date(Date.now() + 14 * 86_400_000)));
  const [windowS, setWindowS] = useState(259_200);
  const [touched, setTouched] = useState<Record<string, boolean>>({});

  const amount = parseAmount(amountText, token.decimals);
  const deadlineMs = new Date(shipBy).getTime();
  const errors = useMemo(() => {
    const e: Record<string, string> = {};
    const me = address?.toLowerCase();
    if (!isAddress(importer)) e.importer = "Enter the buyer’s wallet address (starts with 0x, 42 characters).";
    else if (importer.toLowerCase() === me) e.importer = "The buyer must be a different wallet from yours.";
    if (!isAddress(arbiter)) e.arbiter = "Enter the arbiter’s wallet address.";
    else if (arbiter.toLowerCase() === me) e.arbiter = "You can’t be the arbiter of your own deal.";
    else if (isAddress(importer) && arbiter.toLowerCase() === importer.toLowerCase()) e.arbiter = "The arbiter must be different from the buyer.";
    if (amount === null || amount === 0n) e.amount = `Enter an amount above zero with up to ${token.decimals} decimal places.`;
    if (Number.isNaN(deadlineMs) || deadlineMs < Date.now() + 10 * 60_000) e.shipBy = "Pick a ship-by date at least 10 minutes from now.";
    else if (deadlineMs > Date.now() + 365 * 86_400_000) e.shipBy = "The ship-by date can be at most one year away.";
    return e;
  }, [importer, arbiter, amount, deadlineMs, address, token.decimals]);

  if (!mounted) return null;
  const valid = Object.keys(errors).length === 0;
  const wrongChain = isConnected && walletChain !== CHAIN.id;
  const canSubmit = valid && isConnected && !wrongChain && DEPLOYED && !tx.busy;
  const show = (k: string) => (touched[k] && errors[k] ? errors[k] : undefined);
  const fee = amount && amount > 0n ? (amount * BigInt(feeBps)) / 10_000n : 0n;
  const step = !importer || !arbiter ? 1 : !amount ? 2 : 3;

  async function submit() {
    setTouched({ importer: true, arbiter: true, amount: true, shipBy: true });
    if (!canSubmit || amount === null) return;
    const salt = `0x${Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("")}` as Hex;
    const receipt = await tx.run("Open deal", {
      address: ESCROW!, abi: escrowAbi, functionName: "openDeal",
      args: [importer, arbiter, amount, Math.floor(deadlineMs / 1000), windowS, salt],
    });
    if (!receipt) return;
    const log = parseEventLogs({ abi: escrowAbi, logs: receipt.logs, eventName: "DealOpened" })[0] as unknown as { args: { dealId: Hex } } | undefined;
    if (log) {
      // Persist the DealOpened event immediately. The on-chain transaction remains
      // authoritative; if the API is temporarily unavailable, still open the deal
      // page and let the background indexer recover it.
      try {
        await api<{ ok: boolean; dealId: string; inserted: boolean }>("/api/deals/backfill", {
          method: "POST",
          body: JSON.stringify({ txHash: receipt.transactionHash }),
        });
      } catch (error) {
        console.error("Deal is on-chain; immediate database backfill will be retried by the indexer.", error);
      }
      router.push(`/deals/${log.args.dealId}?created=1`);
    }
  }

  return (
    <div className="mx-auto max-w-5xl fade-up">
      <h1 className="display text-4xl">Start a deal</h1>
      <p className="mt-3 text-steel">You’re the exporter. Nothing is locked yet. The buyer funds the deal after you open it.</p>

      <ol className="mt-6 flex gap-2 text-xs font-semibold" aria-label="Progress">
        {["Parties", "Amount & dates", "Review"].map((label, i) => (
          <li key={label} className={`flex items-center gap-2 rounded-full px-3 py-1.5 ${step >= i + 1 ? "bg-primary/10 text-primary" : "bg-line/40 text-steel"}`}>
            <span className={`flex size-4 items-center justify-center rounded-full text-[10px] ${step >= i + 1 ? "bg-primary text-white" : "bg-line text-steel"}`}>{i + 1}</span>
            {label}
          </li>
        ))}
      </ol>

      <div className="mt-6 grid gap-8 lg:grid-cols-[1.4fr_1fr]">
        <form className="space-y-6 rounded-card glass p-6 sm:p-8" onSubmit={(e) => { e.preventDefault(); void submit(); }} noValidate>
          <Field label="Buyer’s wallet (importer)" error={show("importer")} hint="They’ll pay, and approve the goods.">
            <input className="field hash" value={importer} placeholder="0x…" aria-invalid={!!show("importer")} onChange={(e) => setImporter(e.target.value.trim())} onBlur={() => setTouched((t) => ({ ...t, importer: true }))} />
          </Field>
          <Field label="Arbiter’s wallet" error={show("arbiter")} hint="A person or firm you both trust to decide if you disagree. They never hold the money.">
            <input className="field hash" value={arbiter} placeholder="0x…" aria-invalid={!!show("arbiter")} onChange={(e) => setArbiter(e.target.value.trim())} onBlur={() => setTouched((t) => ({ ...t, arbiter: true }))} />
          </Field>
          <Field label={`Amount (${token.symbol})`} error={show("amount")}>
            <input className="field num" inputMode="decimal" value={amountText} placeholder="25,000.00" aria-invalid={!!show("amount")} onChange={(e) => setAmountText(e.target.value)} onBlur={() => setTouched((t) => ({ ...t, amount: true }))} />
          </Field>
          <div className="grid gap-6 sm:grid-cols-2">
            <Field label="Ship by" error={show("shipBy")} hint="After this date, a funded buyer can take a refund.">
              <input type="datetime-local" className="field" value={shipBy} aria-invalid={!!show("shipBy")} onChange={(e) => setShipBy(e.target.value)} onBlur={() => setTouched((t) => ({ ...t, shipBy: true }))} />
            </Field>
            <Field label="Inspection window" hint="How long the buyer has to approve or dispute after you ship.">
              <select className="field" value={windowS} onChange={(e) => setWindowS(Number(e.target.value))}>
                {WINDOWS.map(([l, s]) => <option key={s} value={s}>{l}</option>)}
              </select>
            </Field>
          </div>

          {!isConnected && <p className="text-sm text-steel">Sign in with the button at the top right to continue.</p>}
          {wrongChain && <p role="alert" className="text-sm text-port">Switch your wallet to {CHAIN.name} using the banner above.</p>}
          {tx.error && <p role="alert" className="rounded-card border border-port bg-port/10 p-3 text-sm text-port">{tx.error.message}</p>}

          <button type="submit" className="btn btn-primary shimmer w-full sm:w-auto" disabled={tx.busy || !isConnected || wrongChain || !DEPLOYED}>
            {tx.phase === "awaiting_wallet" ? "Confirm in your wallet…" : tx.phase === "confirming" ? "Opening deal on-chain…" : "Open deal"}
          </button>
        </form>

        <aside className="space-y-4 lg:sticky lg:top-24 lg:self-start">
          <div className="card glass hover-lift p-5" aria-label="Deal preview">
            <h2 className="heading text-sm text-steel">Preview</h2>
            <dl className="mt-3 space-y-2 text-sm">
              <Row label="You (exporter)" value={address ? shortAddr(address) : "—"} />
              <Row label="Buyer" value={isAddress(importer) ? shortAddr(importer) : "—"} />
              <Row label="Arbiter" value={isAddress(arbiter) ? shortAddr(arbiter) : "—"} />
              <Row label="Amount" value={amount ? `${formatAmount(amount, token.decimals)} ${token.symbol}` : "—"} strong />
              <Row label="Ship by" value={!Number.isNaN(deadlineMs) ? new Date(deadlineMs).toLocaleDateString() : "—"} />
              <Row label="Inspection window" value={dur(windowS)} />
            </dl>
          </div>
          <div className="card p-5 text-sm" aria-label="What this deal means">
            <h2 className="heading text-sm">What you’re agreeing to</h2>
            <ul className="mt-2 list-disc space-y-1.5 pl-5 text-steel">
              <li>If you ship before the date and the buyer approves, you’re paid right away, minus a {(feeBps / 100).toFixed(2)}% fee{amount ? ` (${formatAmount(fee, token.decimals)} ${token.symbol})` : ""}.</li>
              <li>If the buyer doesn’t respond within {dur(windowS)} of shipping, you can release the payment to yourself.</li>
              <li>If you don’t ship in time, the buyer gets everything back. No fee.</li>
              <li>If you disagree, the arbiter decides a split. If they stay silent, it’s 50/50.</li>
            </ul>
          </div>
        </aside>
      </div>
    </div>
  );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-steel">{label}</dt>
      <dd className={`hash text-right ${strong ? "num font-semibold text-ink" : ""}`}>{value}</dd>
    </div>
  );
}

function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="heading text-[0.9375rem]">{label}</span>
      <div className="mt-1.5">{children}</div>
      {error ? <span role="alert" className="mt-1 block text-sm text-port">{error}</span> : hint ? <span className="mt-1 block text-sm text-steel">{hint}</span> : null}
    </label>
  );
}
