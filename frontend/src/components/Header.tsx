"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { ConnectButton } from "./ConnectButton";
import { ThemeToggle } from "./ThemeToggle";
import { CHAIN } from "@/lib/chain";

const NAV = [
  { href: "/dashboard", label: "Dashboard" },
  { href: "/deals/new", label: "New deal" },
  { href: "/activity", label: "Activity" },
  { href: "/identity", label: "Identity & roles" },
  { href: "/settings/notifications", label: "Notifications" },
  { href: "/deals/new-v2", label: "Neutral-arbiter deal" },
];

export function Header() {
  const [menuOpen, setMenuOpen] = useState(false);
  const pathname = usePathname();

  const navLinks = (mobile = false) => NAV.map(({ href, label }) => {
    const active = pathname === href || (href !== "/dashboard" && pathname.startsWith(`${href}/`));
    return (
      <Link
        key={href}
        href={href}
        onClick={() => setMenuOpen(false)}
        aria-current={active ? "page" : undefined}
        className={`rounded-lg px-3 py-2 text-sm font-medium transition-colors hover:bg-sheet/70 ${active ? "text-primary" : "text-ink"} ${mobile ? "block w-full" : ""}`}
      >
        {label}
      </Link>
    );
  });

  return (
    <header className="sticky top-0 z-30 border-b border-line/40 bg-paper/85 backdrop-blur-md">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3">
        <div className="flex min-w-0 items-center gap-5">
          <Link href="/" className="display shrink-0 text-xl grad-text" onClick={() => setMenuOpen(false)}>TradeEscrow</Link>
          <nav className="hidden items-center gap-1 md:flex" aria-label="Main">{navLinks()}</nav>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <span className="hidden rounded-full border border-line px-3 py-1 text-xs text-steel lg:inline">{CHAIN.name} test network</span>
          <ThemeToggle />
          <ConnectButton />
          <button
            type="button"
            className="inline-flex size-11 items-center justify-center rounded-lg border border-line text-ink hover:bg-sheet/70 md:hidden"
            aria-label={menuOpen ? "Close navigation menu" : "Open navigation menu"}
            aria-expanded={menuOpen}
            aria-controls="mobile-navigation"
            onClick={() => setMenuOpen((open) => !open)}
          >
            {menuOpen ? (
              <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
            ) : (
              <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
            )}
          </button>
        </div>
      </div>

      {menuOpen && (
        <nav id="mobile-navigation" className="border-t border-line/50 bg-paper px-4 py-3 shadow-lg md:hidden" aria-label="Mobile main">
          <div className="mx-auto grid max-w-6xl gap-1">
            {navLinks(true)}
            <p className="px-3 pt-2 text-xs text-steel">{CHAIN.name} · Test network</p>
          </div>
        </nav>
      )}
    </header>
  );
}
