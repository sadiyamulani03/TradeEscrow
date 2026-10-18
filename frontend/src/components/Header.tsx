import Link from "next/link";
import { ConnectButton } from "./ConnectButton";
import { ThemeToggle } from "./ThemeToggle";
import { CHAIN } from "@/lib/chain";

export function Header() {
  return (
    <header className="sticky top-0 z-30 border-b border-line/40 bg-paper/60 backdrop-blur-md">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-6 gap-y-3 px-4 py-3">
        <div className="flex items-center gap-6">
          <Link href="/" className="display text-xl grad-text">TradeEscrow</Link>
          <nav className="flex gap-5 text-[0.9375rem] font-medium" aria-label="Main">
            <Link href="/dashboard" className="hover:underline">Dashboard</Link>
            <Link href="/deals/new" className="hover:underline">New deal</Link>
            <Link href="/activity" className="hover:underline">Activity</Link>
          </nav>
        </div>
        <div className="flex items-center gap-2 sm:gap-3">
          <span className="hidden rounded-full border border-line px-3 py-1 text-xs text-steel sm:inline">{CHAIN.name} test network</span>
          <ThemeToggle />
          <ConnectButton />
        </div>
      </div>
    </header>
  );
}
