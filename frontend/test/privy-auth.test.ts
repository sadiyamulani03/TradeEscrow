import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { bindPrivySession, authMethodLabel, MAX_BINDING_RETRIES } from "../src/lib/auth";

const mockFetch = vi.fn();

vi.stubGlobal("fetch", mockFetch);

vi.mock("@privy-io/react-auth", () => ({
  usePrivy: vi.fn(),
  useIdentityToken: vi.fn(() => ({ identityToken: null })),
  useLoginWithOAuth: vi.fn(() => ({ initOAuth: vi.fn(), loading: false, state: { status: "idle" } })),
  useLoginWithEmail: vi.fn(() => ({ sendCode: vi.fn(), loginWithCode: vi.fn(), state: { status: "idle" } })),
  useWallets: vi.fn(),
  getEmbeddedConnectedWallet: vi.fn(() => null),
  toViemAccount: vi.fn(() => ({ address: "0xabc", signMessage: vi.fn() })),
  PrivyProvider: ({ children }: { children: React.ReactNode }) => children,
}));

describe("authMethodLabel", () => {
  it("reports Google", () => {
    expect(authMethodLabel({ google: { subject: "abc" } })).toBe("Google");
  });
  it("reports Email", () => {
    expect(authMethodLabel({ email: { address: "a@b.com" } })).toBe("Email");
  });
  it("defaults to Privy", () => {
    expect(authMethodLabel(null)).toBe("Privy");
  });
});

describe("bindPrivySession", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("calls fetch with identity token when token is available", async () => {
    mockFetch.mockResolvedValue(new Response(null, { status: 200 }));
    let navigateCalled = false;
    let invalidateCalledWith: string[][] = [];
    let onBoundCalled = false;
    let onFailureCalled = false;

    await bindPrivySession(
      "mock-token-456",
      "https://api.example.com",
      async (key) => { invalidateCalledWith.push(key); },
      (path) => { navigateCalled = true; },
      () => { onBoundCalled = true; },
      () => { onFailureCalled = true; },
    );

    expect(mockFetch).toHaveBeenCalledWith(
      expect.stringContaining("/api/auth/privy"),
      expect.objectContaining({
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ identityToken: "mock-token-456" }),
      }),
    );
    expect(navigateCalled).toBe(true);
    expect(onBoundCalled).toBe(true);
    expect(onFailureCalled).toBe(false);
    expect(invalidateCalledWith).toEqual([["me"], ["meta"]]);
  });

  it("does not call fetch when identityToken is null", async () => {
    mockFetch.mockResolvedValue(new Response(null, { status: 200 }));
    let onBoundCalled = false;
    let onFailureCalled = false;

    await bindPrivySession(
      null,
      "https://api.example.com",
      async () => { },
      () => { },
      () => { onBoundCalled = true; },
      () => { onFailureCalled = true; },
    );

    expect(mockFetch).not.toHaveBeenCalled();
    expect(onBoundCalled).toBe(false);
    expect(onFailureCalled).toBe(false);
  });

  it("does not call fetch when identityToken is empty string", async () => {
    mockFetch.mockResolvedValue(new Response(null, { status: 200 }));
    let onBoundCalled = false;

    await bindPrivySession(
      "",
      "https://api.example.com",
      async () => { },
      () => { },
      () => { onBoundCalled = true; },
      () => { },
    );

    expect(mockFetch).not.toHaveBeenCalled();
    expect(onBoundCalled).toBe(false);
  });

  it("calls onFailure when getLogs returns non-ok status", async () => {
    mockFetch.mockResolvedValue(new Response(null, { status: 401 }));
    let onFailureCalled = false;
    let onBoundCalled = false;

    await bindPrivySession(
      "mock-token-fail",
      "https://api.example.com",
      async () => { },
      () => { },
      () => { onBoundCalled = true; },
      () => { onFailureCalled = true; },
    );

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(onFailureCalled).toBe(true);
    expect(onBoundCalled).toBe(false);
  });

  it("calls onFailure when fetch throws (network failure)", async () => {
    mockFetch.mockRejectedValue(new Error("network error"));
    let onFailureCalled = false;
    let onBoundCalled = false;

    await bindPrivySession(
      "mock-token-network-fail",
      "https://api.example.com",
      async () => { },
      () => { },
      () => { onBoundCalled = true; },
      () => { onFailureCalled = true; },
    );

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(onFailureCalled).toBe(true);
    expect(onBoundCalled).toBe(false);
  });

  it("treats AbortError as cancellation, not failure", async () => {
    const controller = new AbortController();
    controller.abort();
    let onFailureCalled = false;
    let onBoundCalled = false;

    await bindPrivySession(
      "mock-token-abort",
      "https://api.example.com",
      async () => { },
      () => { },
      () => { onBoundCalled = true; },
      () => { onFailureCalled = true; },
      controller.signal,
    );

    expect(mockFetch).not.toHaveBeenCalled();
    expect(onFailureCalled).toBe(false);
    expect(onBoundCalled).toBe(false);
  });

  it("retries correctly when getLogs fails then succeeds", async () => {
    mockFetch
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    let navigateCalled = false;
    let onBoundCalled = false;
    let onFailureCalled = false;

    // First attempt fails
    await bindPrivySession(
      "mock-token-retry",
      "https://api.example.com",
      async () => { },
      () => { },
      () => { onBoundCalled = true; },
      () => { onFailureCalled = true; },
    );
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(onFailureCalled).toBe(true);

    // Second attempt succeeds
    await bindPrivySession(
      "mock-token-retry",
      "https://api.example.com",
      async () => { },
      (path) => { navigateCalled = true; },
      () => { onBoundCalled = true; },
      () => { },
    );
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(navigateCalled).toBe(true);
    expect(onBoundCalled).toBe(true);
    expect(onFailureCalled).toBe(true);
  });

  it("stops retrying after MAX_BINDING_RETRIES attempts", async () => {
    mockFetch.mockResolvedValue(new Response(null, { status: 401 }));
    let failureCount = 0;
    let successCalled = false;

    for (let attempt = 0; attempt <= MAX_BINDING_RETRIES; attempt++) {
      await bindPrivySession(
        "mock-token-retry",
        "https://api.example.com",
        async () => { },
        () => { },
        () => { successCalled = true; },
        () => { failureCount++; },
      );
    }

    expect(mockFetch).toHaveBeenCalledTimes(MAX_BINDING_RETRIES + 1);
    expect(failureCount).toBe(MAX_BINDING_RETRIES + 1);
    expect(successCalled).toBe(false);
  });

  describe("stale token retry protection", () => {
    it("stale request does not call onBound when token changes mid-flight", async () => {
      const generationRef = { current: 0 };
      let resolveA!: ((value: Response) => void) | null;
      let resolveB!: ((value: Response) => void) | null;

      mockFetch.mockImplementation(() => {
        return new Promise((resolve) => {
          resolveA = resolve;
        });
      });

      // Token A request starts (generation 0)
      let onBoundA = false;
      let onFailureA = false;
      const promiseA = bindPrivySession(
        "token-A",
        "https://api.example.com",
        async () => { },
        () => { },
        () => { onBoundA = true; },
        () => { onFailureA = true; },
        undefined,
        0,
        generationRef,
      );
      expect(mockFetch).toHaveBeenCalledTimes(1);
      const resolveFirstA = resolveA;

      // Token B request starts while Token A is pending (generation 1)
      generationRef.current = 1;
      mockFetch.mockImplementation(() => {
        return new Promise((resolve) => {
          resolveB = resolve;
        });
      });

      let onBoundB = false;
      let onFailureB = false;
      let navigateB = false;
      let invalidateB: string[][] = [];
      const promiseB = bindPrivySession(
        "token-B",
        "https://api.example.com",
        async (key) => { invalidateB.push(key); },
        (path) => { navigateB = true; },
        () => { onBoundB = true; },
        () => { onFailureB = true; },
        undefined,
        1,
        generationRef,
      );
      expect(mockFetch).toHaveBeenCalledTimes(2);
      const resolveFirstB = resolveB;

      // Resolve Token B first (the active request)
      resolveFirstB!(new Response(null, { status: 200 }));
      await promiseB;
      expect(onBoundB).toBe(true);
      expect(onFailureB).toBe(false);
      expect(navigateB).toBe(true);
      expect(invalidateB).toEqual([["me"], ["meta"]]);

      // Resolve the stale Token A request afterward
      resolveFirstA!(new Response(null, { status: 200 }));
      await promiseA;
      expect(onBoundA).toBe(false);
      expect(onFailureA).toBe(false);
    });

    it("does not trigger retry for aborted request", async () => {
      const controller = new AbortController();
      controller.abort();
      let failureCount = 0;
      let successCalled = false;

      await bindPrivySession(
        "mock-token-abort",
        "https://api.example.com",
        async () => { },
        () => { },
        () => { successCalled = true; },
        () => { failureCount++; },
        controller.signal,
      );

      expect(mockFetch).not.toHaveBeenCalled();
      expect(failureCount).toBe(0);
      expect(successCalled).toBe(false);
    });

    it("stale rejected request does not trigger retry for newer token", async () => {
      const generationRef = { current: 0 };
      let resolveA!: ((value: Response) => void) | null;
      let resolveB!: ((value: Response) => void) | null;

      mockFetch.mockImplementation(() => {
        return new Promise((resolve) => {
          resolveA = resolve;
        });
      });

      let onFailureA = false;
      const promiseA = bindPrivySession(
        "token-A",
        "https://api.example.com",
        async () => { },
        () => { },
        () => { },
        () => { onFailureA = true; },
        undefined,
        0,
        generationRef,
      );
      expect(mockFetch).toHaveBeenCalledTimes(1);
      const resolveFirstA = resolveA;

      generationRef.current = 1;
      mockFetch.mockImplementation(() => {
        return new Promise((resolve) => {
          resolveB = resolve;
        });
      });

      let onFailureB = false;
      const promiseB = bindPrivySession(
        "token-B",
        "https://api.example.com",
        async () => { },
        () => { },
        () => { },
        () => { onFailureB = true; },
        undefined,
        1,
        generationRef,
      );
      expect(mockFetch).toHaveBeenCalledTimes(2);
      const resolveFirstB = resolveB;

      // Resolve stale Token A with an error after Token B is active
      resolveFirstA!(new Response(null, { status: 401 }));
      await promiseA;
      expect(onFailureA).toBe(false);

      // Resolve Token B successfully
      resolveFirstB!(new Response(null, { status: 200 }));
      await promiseB;
      expect(onFailureB).toBe(false);
    });
  });
});
