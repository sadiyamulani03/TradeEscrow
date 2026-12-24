import type { Metadata } from "next";
import type { ReactNode } from "react";
import "@fontsource-variable/inter";
import "./globals.css";
import { Providers } from "@/components/Providers";
import { Header } from "@/components/Header";
import { NetworkGuard } from "@/components/NetworkGuard";
import { SiteBackground } from "@/components/SiteBackground";
import { themeBootScript } from "@/lib/themeScript";

export const metadata: Metadata = {
  title: { default: "TradeEscrow: pay and ship without trusting a middleman", template: "%s · TradeEscrow" },
  description: "Non-custodial stablecoin escrow for cross-border trade. Funds are held by a smart contract and released only when the goods are accepted.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Runs before paint so the page never flashes the wrong theme. */}
        <script dangerouslySetInnerHTML={{ __html: themeBootScript }} />
        {/* Register the push notification service worker. */}
        <script dangerouslySetInnerHTML={{
          __html: `
            if ("serviceWorker" in navigator) {
              navigator.serviceWorker.register("/sw.js").catch(() => {});
            }
          `,
        }} />
      </head>
      <body>
        <SiteBackground />
        <Providers>
          <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:bg-sheet focus:p-2">Skip to content</a>
          <Header />
          <NetworkGuard />
          <main id="main" className="mx-auto min-h-[70vh] max-w-6xl px-4 py-8">{children}</main>
          <footer className="border-t border-line/40 bg-paper/60 backdrop-blur-md">
            <div className="mx-auto max-w-6xl px-4 py-5 text-sm text-steel">
              Test-network demo. The mDDSC token has no value and anyone can mint it. Contracts are unaudited. Do not use real funds.
            </div>
          </footer>
        </Providers>
      </body>
    </html>
  );
}
