import Link from "next/link";
import { Stamp } from "@/components/Stamp";

const OUTCOMES: Array<[string, string]> = [
  ["The goods arrive and the buyer approves", "The exporter is paid immediately."],
  ["The buyer says nothing", "When the inspection window ends, anyone can release the payment to the exporter."],
  ["Nothing ships by the deadline", "The buyer takes a full refund. No fee."],
  ["They disagree", "The deal’s assigned arbiter resolves the dispute under the escrow contract rules."],
];

const STEPS = [
  ["Exporter opens a deal", "Sets the buyer, amount and ship-by date. Eligible V2 deals request neutral arbiter assignment."],
  ["Importer locks payment", "The stablecoin moves into the contract. Neither side holds it."],
  ["Exporter ships and records proof", "A fingerprint of the shipping document is stored on-chain."],
  ["Importer approves", "The contract pays the exporter in the same transaction."],
];

export default function Home() {
  return (
    <div className="space-y-20">
      <section className="relative grid items-center gap-10 pt-4 lg:grid-cols-[1.15fr_1fr]">
        <div className="pointer-events-none absolute -inset-x-6 -top-6 -z-10 h-[28rem] rounded-3xl opacity-40" style={{ backgroundImage: "url('/images/hero-map.jpg')", backgroundSize: 'cover', backgroundPosition: 'center', maskImage: 'radial-gradient(ellipse at center, black 30%, transparent 75%)', WebkitMaskImage: 'radial-gradient(ellipse at center, black 30%, transparent 75%)' }} aria-hidden />
        <div>
          <h1 className="display text-[2.6rem] sm:text-6xl grad-text">Ship first or pay first? Neither.</h1>
          <p className="mt-6 max-w-xl text-lg text-steel">
            TradeEscrow locks the buyer’s stablecoin in a smart contract. It pays the exporter once the goods are accepted, refunds the buyer if nothing ships, and calls in an arbiter if the two disagree. No bank, and no middleman holding the money.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link href="/deals/new" className="btn btn-primary shimmer">Start a deal</Link>
            <Link href="/dashboard" className="btn btn-ghost">Open the dashboard</Link>
            <Link href="/deals/new-v2" className="btn btn-ghost">Neutral-arbiter deal</Link>
          </div>
        </div>

        {/* A sample manifest: the stamp is the memorable thing on this page. */}
        <div className="card glass hover-lift relative mx-auto w-full max-w-md overflow-hidden fade-up" aria-label="Example deal">
          <div className="flex items-baseline justify-between border-b border-line px-5 py-3">
            <span className="heading text-sm">Example deal</span>
            <span className="hash text-steel">0x7f3a…c91e</span>
          </div>
          <dl className="grid grid-cols-[6.5rem_1fr] gap-x-3 gap-y-2 px-5 py-4 text-sm">
            <dt className="text-steel">Exporter</dt><dd className="hash">0x7099…79C8</dd>
            <dt className="text-steel">Importer</dt><dd className="hash">0x3C44…93BC</dd>
            <dt className="text-steel">Arbiter</dt><dd className="hash">0x90F7…b906</dd>
            <dt className="text-steel">Amount</dt><dd className="num font-semibold">25,000.00 mDDSC</dd>
            <dt className="text-steel">Ship by</dt><dd>14 Dec 2026</dd>
          </dl>
          <div className="perforation" aria-hidden />
          <div className="flex items-center justify-between px-5 py-6">
            <span className="max-w-[11rem] text-sm text-steel">Payment is locked. The exporter can ship.</span>
            <Stamp status="Funded" />
          </div>
        </div>
      </section>

      <section aria-labelledby="steps">
        <h2 id="steps" className="heading text-2xl heading-underline">A deal, start to finish</h2>
        <ol className="mt-6 grid gap-px overflow-hidden rounded-card border border-line bg-line sm:grid-cols-2 lg:grid-cols-4">
          {STEPS.map(([t, d], i) => (
            <li key={t} className="bg-sheet p-5">
              <span className="num text-sm font-semibold text-teal-deep">Step {i + 1}</span>
              <h3 className="heading mt-1 text-lg">{t}</h3>
              <p className="mt-2 text-sm text-steel">{d}</p>
            </li>
          ))}
        </ol>
      </section>

      <section aria-labelledby="ends" className="grid gap-8 lg:grid-cols-[1fr_1.4fr]">
        <div>
          <h2 id="ends" className="heading text-2xl heading-underline">What if something goes wrong?</h2>
          <p className="mt-3 max-w-sm text-steel">Every way a deal can end is written into the contract, with a deadline. Nobody has to trust anybody’s goodwill.</p>
        </div>
        <dl className="divide-y divide-line border-y border-line">
          {OUTCOMES.map(([when, then]) => (
            <div key={when} className="grid gap-1 py-4 sm:grid-cols-[1fr_1.2fr] sm:gap-6">
              <dt className="heading">{when}</dt>
              <dd className="text-steel">{then}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section aria-labelledby="custody" className="grid gap-8 lg:grid-cols-[1fr_1.4fr]">
        <h2 id="custody" className="heading text-2xl heading-underline">Nobody can move the money</h2>
        <div className="space-y-4 text-steel">
          <p>Funds sit in the contract, not with us, not on our server, and not in this website. The only way money leaves is one of the four endings above, and each one is a transaction signed by the person the rules allow.</p>
          <p>The contract owner can pause <em>new</em> deals and adjust the fee for <em>new</em> deals, capped at 3%. There is no function that touches money already in a deal.</p>
        </div>
      </section>

      <section aria-labelledby="honest" className="card p-6">
        <h2 id="honest" className="heading text-xl">What this is, and isn’t</h2>
        <ul className="mt-3 list-disc space-y-1 pl-5 text-steel">
          <li>A working prototype on a test network. The mDDSC token is a free mock with no value.</li>
          <li>Legacy V1 deals retain their originally recorded arbiter. The separate V2 workflow requests neutral assignment from an eligible, verified arbiter pool.</li>
          <li>The contracts haven’t been professionally audited. Don’t use real money.</li>
        </ul>
      </section>
    </div>
  );
}
