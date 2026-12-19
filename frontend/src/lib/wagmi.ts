import { http } from "wagmi";
import { CHAIN, RPC_URL } from "./chain";

export const wagmiConfig = {
  chains: [CHAIN],
  transports: { [CHAIN.id]: http(RPC_URL) } as Record<number, ReturnType<typeof http>>,
  ssr: true,
};
