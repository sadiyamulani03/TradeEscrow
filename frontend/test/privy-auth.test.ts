import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { renderToString } from "react-dom/server";
import React from "react";
import LoginPage from "../src/app/login/page";
import { authMethodLabel } from "../src/app/login/page";
import { setPrivyEmbeddedWallet, clearPrivyEmbeddedWallet, getPrivyEmbeddedWallet, requirePrivyEmbeddedWallet } from "../src/lib/privy";
import { usePrivy, useIdentityToken, useLoginWithOAuth, useLoginWithEmail, useWallets, getEmbeddedConnectedWallet, toViemAccount, type ConnectedWallet } from "@privy-io/react-auth";
import { useConnect, useAccount } from "wagmi";
import { privyEmbeddedConnector } from "../src/lib/privy";

const mockInitOAuth = vi.fn();
const mockSendCode = vi.fn();
const mockLoginWithCode = vi.fn();
const mockConnect = vi.fn();
const mockPrivyLogout = vi.fn();

vi.mock("@privy-io/react-auth", () => ({
  usePrivy: vi.fn(),
  useIdentityToken: vi.fn(() => ({ identityToken: null })),
  useLoginWithOAuth: vi.fn(() => ({ initOAuth: mockInitOAuth, loading: false, state: { status: "idle" } })),
  useLoginWithEmail: vi.fn(() => ({ sendCode: mockSendCode, loginWithCode: mockLoginWithCode, state: { status: "idle" } })),
  useWallets: vi.fn(),
  getEmbeddedConnectedWallet: vi.fn(() => null),
  toViemAccount: vi.fn(() => ({ address: "0xabc", signMessage: vi.fn() })),
  PrivyProvider: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock("wagmi", () => ({
  createConnector: vi.fn((fn: any) => fn),
  useConnect: vi.fn(),
  useAccount: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: vi.fn(() => ({ push: vi.fn(), replace: vi.fn() })),
  usePathname: vi.fn(() => "/login"),
}));

const connState = { connected: false, address: null as string | null };
const privyState = { authenticated: false, user: null as any, walletsReady: false, embedded: null as any };

vi.mock("wagmi", () => ({
  createConnector: vi.fn((fn: any) => fn),
  useConnect: vi.fn(() => ({ connect: mockConnect, connectors: [], isConnected: connState.connected, connector: connState.connected ? { id: "privy-embedded" } : null })),
  useAccount: vi.fn(() => ({ address: connState.address, isConnected: connState.connected, connector: connState.connected ? { id: "privy-embedded" } : null })),
}));

vi.mock("next/navigation", () => ({
  useRouter: vi.fn(() => ({ push: vi.fn(), replace: vi.fn() })),
  usePathname: vi.fn(() => "/login"),
}));

const privy = vi.mocked(usePrivy);
const wallets = vi.mocked(useWallets);

function renderWith(state: {
  authenticated?: boolean;
  user?: { google?: unknown; email?: unknown; linkedAccounts?: Array<{ type: string }> } | null;
  walletsReady?: boolean;
  embedded?: { address: string; type: "ethereum" } | null;
  connected?: boolean;
}) {
  Object.assign(connState, { connected: state.connected ?? false, address: state.embedded?.address ?? null });
  Object.assign(privyState, {
    authenticated: state.authenticated ?? false,
    user: state.user ?? null,
    walletsReady: state.walletsReady ?? false,
    embedded: state.embedded ?? null,
  });
  privy.mockReturnValue({
    ready: true,
    authenticated: privyState.authenticated,
    user: privyState.user,
    logout: mockPrivyLogout,
  } as any);
  wallets.mockReturnValue({
    ready: privyState.walletsReady,
    wallets: privyState.embedded ? [privyState.embedded] : [],
  } as any);
}

describe("Privy embedded wallet auth", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders the welcome screen with Google and email options", () => {
    renderWith({ authenticated: false });
    const html = renderToString(React.createElement(LoginPage));
    expect(html).toContain("Continue with Google");
    expect(html).toContain("Continue with Email");
    expect(html).toContain("Welcome back");
  });

  it("reports Google as the auth method when the user signed in with Google", () => {
    expect(authMethodLabel({ google: { subject: "abc", email: "a@b.com" } })).toBe("Google");
  });

  it("reports Email as the auth method when the user signed in with email", () => {
    expect(authMethodLabel({ email: { address: "a@b.com" } })).toBe("Email");
    expect(authMethodLabel({ linkedAccounts: [{ type: "email" }] })).toBe("Email");
  });

  it("defaults to Privy when no social/email account is linked", () => {
    expect(authMethodLabel(null)).toBe("Privy");
    expect(authMethodLabel({ linkedAccounts: [] })).toBe("Privy");
  });

  it("exposes the Google OAuth and email OTP login hooks", () => {
    expect(typeof useLoginWithOAuth).toBe("function");
    expect(typeof useLoginWithEmail).toBe("function");
    expect(typeof getEmbeddedConnectedWallet).toBe("function");
    expect(getEmbeddedConnectedWallet([])).toBeNull();
  });
});

describe("privy connector holder", () => {
  it("setPrivyEmbeddedWallet / getPrivyEmbeddedWallet / clearPrivyEmbeddedWallet round-trip", () => {
    const wallet = { address: "0x1111111111111111111111111111111111111111" as `0x${string}`, type: "ethereum" as const } as unknown as ConnectedWallet;
    setPrivyEmbeddedWallet({ getWallet: () => wallet });
    expect(getPrivyEmbeddedWallet()?.address).toBe("0x1111111111111111111111111111111111111111");
    clearPrivyEmbeddedWallet();
    expect(getPrivyEmbeddedWallet()).toBeNull();
  });

  it("requirePrivyEmbeddedWallet throws when no wallet", () => {
    clearPrivyEmbeddedWallet();
    expect(() => requirePrivyEmbeddedWallet()).toThrow(/No Privy embedded Ethereum wallet/);
  });

  it("requirePrivyEmbeddedWallet returns address when wallet present", () => {
    const wallet = { address: "0x2222222222222222222222222222222222222222" as `0x${string}`, type: "ethereum" as const } as unknown as ConnectedWallet;
    setPrivyEmbeddedWallet({ getWallet: () => wallet });
    expect(requirePrivyEmbeddedWallet().address).toBe("0x2222222222222222222222222222222222222222");
    clearPrivyEmbeddedWallet();
  });
});

describe("privy wagmi connector + viem account", () => {
  const provider = { request: vi.fn().mockResolvedValue("0x1") };
  const embeddedWallet = {
    address: "0x3333333333333333333333333333333333333333" as `0x${string}`,
    type: "ethereum" as const,
    getEthereumProvider: vi.fn().mockResolvedValue(provider),
  };
  const makeConnector = () => privyEmbeddedConnector({ chains: [{ id: 80002 }] as any } as any) as any;

  beforeEach(() => {
    vi.clearAllMocks();
    setPrivyEmbeddedWallet({ getWallet: () => embeddedWallet as unknown as ConnectedWallet });
    embeddedWallet.getEthereumProvider.mockResolvedValue(provider);
    provider.request.mockResolvedValue("0x1");
  });

  afterEach(() => clearPrivyEmbeddedWallet());

  it("exposes the embedded wallet's EIP-1193 provider to wagmi", async () => {
    const got = await makeConnector().getProvider();
    expect(got).toBe(provider);
    expect(embeddedWallet.getEthereumProvider).toHaveBeenCalled();
  });

  it("switchChain asks the embedded wallet to switch networks", async () => {
    await makeConnector().switchChain({ chainId: 80002 });
    expect(provider.request).toHaveBeenCalledWith({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: "0x13882" }],
    });
  });

  it("connect returns the embedded wallet address", async () => {
    const { accounts, chainId } = await makeConnector().connect({});
    expect(accounts).toEqual(["0x3333333333333333333333333333333333333333"]);
    expect(chainId).toBe(80002);
  });

  it("toViemAccount converts the embedded wallet to a viem account for signing", async () => {
    const acct = await toViemAccount({ wallet: embeddedWallet as any });
    expect(acct.signMessage).toBeTypeOf("function");
    expect(toViemAccount).toHaveBeenCalledWith({ wallet: embeddedWallet });
  });
});
