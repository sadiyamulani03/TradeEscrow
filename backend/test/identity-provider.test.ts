import { afterEach, describe, expect, it, vi } from "vitest";
import { HttpIdentityProofingProvider } from "../src/identity-provider.js";

const issuer = "https://proofing.example.org";
const wallet = "0x1111111111111111111111111111111111111111";

afterEach(() => vi.unstubAllGlobals());

describe("HTTP identity proofing gateway", () => {
  it("accepts only verified responses bound to the authenticated wallet", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      verified: true,
      issuer,
      subjectId: "stable-provider-subject",
      walletAddress: wallet,
      roles: [{ role: "exporter", credentialRef: "credential-1", evidenceRef: "vault/object-1", expiresAt: 1_900_000_000 }],
    }), { status: 200, headers: { "content-type": "application/json" } })));

    const provider = new HttpIdentityProofingProvider("https://proofing.example.org/verify", "k".repeat(32), issuer);
    await expect(provider.verifyProof("signed-proof", wallet)).resolves.toMatchObject({
      subjectId: "stable-provider-subject",
      walletAddress: wallet,
      roles: [{ role: "exporter", credentialRef: "credential-1" }],
    });
  });

  it("rejects role claims without private evidence references or a future expiry", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      verified: true,
      issuer,
      subjectId: "stable-provider-subject",
      walletAddress: wallet,
      roles: [{ role: "arbiter", credentialRef: "credential-1" }],
    }), { status: 200 })));
    const provider = new HttpIdentityProofingProvider("https://proofing.example.org/verify", "k".repeat(32), issuer);
    await expect(provider.verifyProof("signed-proof", wallet)).rejects.toThrow(/private evidence-vault reference/);
  });

  it("rejects role claims without a future provider-issued expiry", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      verified: true,
      issuer,
      subjectId: "stable-provider-subject",
      walletAddress: wallet,
      roles: [{ role: "arbiter", credentialRef: "credential-1", evidenceRef: "vault/object-1" }],
    }), { status: 200 })));
    const provider = new HttpIdentityProofingProvider("https://proofing.example.org/verify", "k".repeat(32), issuer);
    await expect(provider.verifyProof("signed-proof", wallet)).rejects.toThrow(/future expiry/);
  });

  it("rejects a proof bound to another wallet", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      verified: true, issuer, subjectId: "stable-provider-subject",
      walletAddress: "0x2222222222222222222222222222222222222222",
    }), { status: 200 })));
    const provider = new HttpIdentityProofingProvider("https://proofing.example.org/verify", "k".repeat(32), issuer);
    await expect(provider.verifyProof("signed-proof", wallet)).rejects.toThrow(/bind this proof to the authenticated wallet/);
  });

  it("rejects unverified or wrong-issuer responses", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      verified: false, issuer: "https://attacker.example", subjectId: "subject", walletAddress: wallet,
    }), { status: 200 })));
    const provider = new HttpIdentityProofingProvider("https://proofing.example.org/verify", "k".repeat(32), issuer);
    await expect(provider.verifyProof("invalid-proof", wallet)).rejects.toThrow(/did not verify this proof/);
  });

  it("requires HTTPS and a sufficiently strong gateway API key", () => {
    expect(() => new HttpIdentityProofingProvider("http://proofing.example.org/verify", "k".repeat(32), issuer)).toThrow(/HTTPS/);
    expect(() => new HttpIdentityProofingProvider("https://proofing.example.org/verify", "short", issuer)).toThrow(/API key/);
  });
});
