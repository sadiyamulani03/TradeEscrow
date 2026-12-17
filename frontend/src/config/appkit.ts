import { WagmiAdapter } from "@reown/appkit-adapter-wagmi";
import { polygonAmoy, type AppKitNetwork } from "@reown/appkit/networks";

export const projectId = process.env.NEXT_PUBLIC_REOWN_PROJECT_ID ?? null;
export const networks: [AppKitNetwork, ...AppKitNetwork[]] = [polygonAmoy];

const appUrl =
  process.env.NEXT_PUBLIC_APP_URL ??
  (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : null) ??
  (process.env.NODE_ENV === "production"
    ? "https://tradeescrow-dapp.vercel.app"
    : "http://localhost:3000");

export const metadata = {
  name: "TradeEscrow",
  description:
    "Non-custodial stablecoin trade escrow for cross-border exports (Polygon Amoy)",
  // Reown uses this metadata during social/email wallet onboarding. Never send
  // production users through an OAuth flow branded with localhost metadata.
  url: appUrl,
  icons: [`${appUrl}/favicon.svg`],
};

let wagmiAdapterInstance: WagmiAdapter | null = null;

export function getWagmiAdapter(): WagmiAdapter | null {
  if (!projectId) return null;
  if (!wagmiAdapterInstance) {
    wagmiAdapterInstance = new WagmiAdapter({
      ssr: true,
      projectId,
      networks,
    });
  }
  return wagmiAdapterInstance;
}

export const wagmiConfig = getWagmiAdapter()?.wagmiConfig ?? null;

export const appkitConfigured = !!projectId;
