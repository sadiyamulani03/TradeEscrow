import { WagmiAdapter } from "@reown/appkit-adapter-wagmi";
import { polygonAmoy, type AppKitNetwork } from "@reown/appkit/networks";

export const projectId = process.env.NEXT_PUBLIC_REOWN_PROJECT_ID ?? null;
export const networks: [AppKitNetwork, ...AppKitNetwork[]] = [polygonAmoy];

export const metadata = {
  name: "TradeEscrow",
  description:
    "Non-custodial stablecoin trade escrow for cross-border exports (Polygon Amoy)",
  url:
    process.env.NEXT_PUBLIC_VERCEL_URL
      ? `https://${process.env.NEXT_PUBLIC_VERCEL_URL}`
      : "http://localhost:3000",
  icons: [],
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
