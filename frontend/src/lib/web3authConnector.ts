import { createConnector } from "wagmi";
import { AUTH_CONNECTION, WALLET_CONNECTORS } from "@web3auth/no-modal";
import type { EIP1193Provider, EIP1193RequestFn, EIP1193EventMap } from "viem";

interface Web3AuthEIP1193Provider {
  request: EIP1193RequestFn;
  on<event extends keyof EIP1193EventMap>(event: event, listener: EIP1193EventMap[event]): void;
  removeListener<event extends keyof EIP1193EventMap>(event: event, listener: EIP1193EventMap[event]): void;
}
import { getWeb3Auth, initWeb3Auth, WEB3AUTH_ENABLED } from "./web3auth";

const asAccounts = (a: unknown): readonly `0x${string}`[] => (a as string[]).map((x) => x as `0x${string}`);

let storedProvider: Web3AuthEIP1193Provider | null = null;

/**
 * Wraps Web3Auth's "Continue with Google" flow as one more wagmi connector, so the rest of the
 * app (useAccount, useWriteContract, etc.) treats a Google-signed-in wallet exactly like any
 * other connected wallet. It never touches, and is never touched by, the other wagmi connectors.
 */
export function googleConnector() {
  return createConnector<Web3AuthEIP1193Provider>((config) => ({
    id: "web3auth-google",
    name: "Google",
    type: "web3auth",
    icon: "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'><path fill='%234285F4' d='M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z'/><path fill='%2334A853' d='M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.99.66-2.25 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.85A11 11 0 0 0 12 23z'/><path fill='%23FBBC05' d='M5.84 13.1A6.6 6.6 0 0 1 5.5 12c0-.38.07-.76.13-1.1V8.05H2.18A11 11 0 0 0 1 12c0 1.77.42 3.45 1.18 4.95z'/><path fill='%23EA4335' d='M12 5.38c1.62 0 3.07.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1a11 11 0 0 0-9.82 7.05l3.66 2.85C6.71 7.3 9.14 5.38 12 5.38z'/></svg>",

    async connect<withCapabilities extends boolean = false>(
      _parameters?: { chainId?: number; isReconnecting?: boolean; withCapabilities?: withCapabilities | boolean },
    ) {
      const w = await initWeb3Auth();
      console.log("[web3auth] connect: connected=", w.connected, "provider=", !!w.provider);
      let provider: Web3AuthEIP1193Provider | null = null;
      if (!w.connected) {
        try {
          await w.connectTo(WALLET_CONNECTORS.AUTH, { authConnection: AUTH_CONNECTION.GOOGLE });
        } catch (e: any) {
          const msg = e instanceof Error ? e.message : String(e);
          const extra = e?.code !== undefined ? ` (code=${e.code})` : "";
          throw new Error(`Google sign-in failed: ${msg}${extra}`);
        }
        // Web3Auth populates w.provider asynchronously after connectTo resolves; poll for up to 30s.
        for (let i = 0; i < 60; i++) {
          provider = w.provider as unknown as Web3AuthEIP1193Provider | null;
          if (provider) break;
          await new Promise((r) => setTimeout(r, 500));
        }
      } else {
        provider = w.provider as unknown as Web3AuthEIP1193Provider | null;
      }
      console.log("[web3auth] connect: after poll provider=", !!provider);
      if (!provider) {
        const w2 = getWeb3Auth();
        throw new Error(
          `Google auth succeeded but Web3Auth exposed no Ethereum provider (connected=${w2.connected}, provider=${!!w2.provider}). ` +
            "Likely cause: the Web3Auth project's configured chains don't include this chain (Polygon Amoy 80002), or Google login isn't enabled in the Web3Auth dashboard. " +
            "Check Web3Auth dashboard → Plug and Play project → Connections → Google, and ensure the chain is whitelisted with an RPC URL.",
        );
      }
      storedProvider = provider;
      const [accounts, chainIdHex] = await Promise.all([
        provider.request({ method: "eth_accounts" }) as Promise<string[]>,
        provider.request({ method: "eth_chainId" }) as Promise<string>,
      ]);
      const chainId = Number(chainIdHex);
      config.emitter.emit("connect", { accounts: asAccounts(accounts), chainId });
      // withCapabilities is never requested by this app; the cast below matches the `false` branch of the connector interface.
      return { accounts: asAccounts(accounts), chainId } as never;
    },

    async disconnect() {
      const w = getWeb3Auth();
      if (w.connected) await w.logout();
      storedProvider = null;
      config.emitter.emit("disconnect");
    },

    async getAccounts() {
      const provider = await this.getProvider();
      return asAccounts(await provider.request({ method: "eth_accounts" }));
    },

    async getChainId() {
      const provider = await this.getProvider();
      return Number(await provider.request({ method: "eth_chainId" }));
    },

    async getProvider() {
      if (storedProvider) return storedProvider;
      const w = getWeb3Auth();
      if (!w.provider) throw new Error("Not connected with Google yet");
      storedProvider = w.provider as unknown as Web3AuthEIP1193Provider;
      return storedProvider;
    },

    async isAuthorized() {
      if (!WEB3AUTH_ENABLED) return false;
      try {
        const w = await initWeb3Auth();
        return w.connected;
      } catch {
        return false;
      }
    },

    onAccountsChanged(accounts) {
      if (accounts.length === 0) config.emitter.emit("disconnect");
      else config.emitter.emit("change", { accounts: asAccounts(accounts) });
    },
    onChainChanged(chainId) {
      config.emitter.emit("change", { chainId: Number(chainId) });
    },
    onDisconnect() {
      config.emitter.emit("disconnect");
    },
  }));
}
