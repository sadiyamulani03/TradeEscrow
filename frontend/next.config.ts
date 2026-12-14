import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { NextConfig } from "next";

// Single source of truth for addresses is deployments/<chainId>.json (written by `npm run deploy:*`).
// Explicit NEXT_PUBLIC_* env vars win, so a host (Vercel) can override without touching the repo.
const chainId = process.env.NEXT_PUBLIC_CHAIN_ID ?? "80002";
const file = join(process.cwd(), "src", "deployments", `${chainId}.json`);
const parsed = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, string | boolean>) : null;
const dep = parsed && parsed.deployed === true ? (parsed as Record<string, string>) : null; // placeholder files (deployed:false) are ignored

const backend = process.env.BACKEND_URL;

const config: NextConfig = {
  reactStrictMode: true,
  env: {
    NEXT_PUBLIC_CHAIN_ID: chainId,
    NEXT_PUBLIC_ESCROW_ADDRESS: process.env.NEXT_PUBLIC_ESCROW_ADDRESS ?? dep?.escrow ?? "",
    NEXT_PUBLIC_TOKEN_ADDRESS: process.env.NEXT_PUBLIC_TOKEN_ADDRESS ?? dep?.token ?? "",
    NEXT_PUBLIC_EXPLORER_URL: process.env.NEXT_PUBLIC_EXPLORER_URL ?? dep?.explorer ?? "",
  },
  // Same-origin proxy: the session cookie stays first-party (SameSite=Lax) and the backend URL is not exposed.
  async rewrites() {
    if (!backend) return [];
    return [{ source: "/api/:path*", destination: `${backend}/api/:path*` }];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
};
export default config;
