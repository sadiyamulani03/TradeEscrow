import type { IdentityRole } from "./identity.js";

/**
 * Contract implemented by a trusted identity-proofing integration.
 * Implementations MUST validate issuer, audience, signature, expiry, nonce/replay
 * protection and the provider's stable subject identifier before returning.
 * Never implement this by trusting browser-supplied profile fields.
 */
export interface IdentityProofingProvider {
  readonly issuer: string;
  verifyProof(proof: string, wallet: string): Promise<{
    /** Immutable, provider-scoped subject identifier. Never persisted in plaintext. */
    subjectId: string;
    /** Wallet address cryptographically bound to this one-time proof by the provider. */
    walletAddress: string;
    /** Provider-verified role evidence; all claims enter the reviewer queue as pending. */
    roles?: Array<{
      role: IdentityRole;
      credentialRef?: string;
      /** Opaque key into a private evidence vault; never a public URL or raw document. */
      evidenceRef?: string;
      expiresAt?: number;
    }>;
  }>;
}

export interface IdentityProofingConfig {
  provider: IdentityProofingProvider;
  /** Secret used to HMAC the provider subject before storage. Keep in a secret manager. */
  subjectHashSecret: string;
  /** Permanent hostname serving the did:web DID document. */
  didWebDomain: string;
}


/**
 * Server-to-server adapter for a trusted identity-proofing gateway.
 *
 * The gateway must verify the proof's signature, issuer, audience, expiry,
 * nonce/replay status and real-person deduplication before returning a stable
 * subjectId. Only provider-verified role claims may be returned. This adapter
 * never accepts identity or role fields from the browser.
 */
export class HttpIdentityProofingProvider implements IdentityProofingProvider {
  readonly issuer: string;

  constructor(
    private readonly verifyUrl: string,
    private readonly apiKey: string,
    issuer: string,
  ) {
    const url = new URL(verifyUrl);
    if (url.protocol !== "https:") throw new Error("Identity proofing gateway must use HTTPS");
    if (!apiKey || apiKey.length < 16) throw new Error("Identity proofing gateway API key is invalid");
    if (!issuer || issuer.length > 160) throw new Error("Identity proofing issuer is invalid");
    this.issuer = issuer;
  }

  async verifyProof(proof: string, wallet: string): Promise<{ subjectId: string; walletAddress: string; roles?: Array<{ role: IdentityRole; credentialRef?: string; evidenceRef?: string; expiresAt?: number }> }> {
    const response = await fetch(this.verifyUrl, {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.apiKey}`,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({ proof, wallet }),
      signal: AbortSignal.timeout(15_000),
      redirect: "error",
    });
    if (!response.ok) {
      // Do not relay provider response bodies; they may contain personal data.
      throw new Error(`Identity proofing provider rejected the proof (HTTP ${response.status})`);
    }
    const raw = await response.text();
    if (raw.length > 64_000) throw new Error("Identity proofing provider response exceeded the size limit");
    let result: unknown;
    try { result = JSON.parse(raw); } catch { throw new Error("Identity proofing provider returned invalid JSON"); }
    if (!result || typeof result !== "object") throw new Error("Identity proofing provider returned an invalid response");
    const data = result as {
      verified?: unknown;
      issuer?: unknown;
      subjectId?: unknown;
      walletAddress?: unknown;
      roles?: unknown;
    };
    if (data.verified !== true || data.issuer !== this.issuer) {
      throw new Error("Identity proofing provider did not verify this proof for the configured issuer");
    }
    if (typeof data.walletAddress !== "string" || data.walletAddress.toLowerCase() !== wallet.toLowerCase()) {
      throw new Error("Identity proofing provider did not bind this proof to the authenticated wallet");
    }
    if (typeof data.subjectId !== "string" || data.subjectId.length < 1 || data.subjectId.length > 512) {
      throw new Error("Identity proofing provider returned an invalid stable subject identifier");
    }
    if (data.roles !== undefined && !Array.isArray(data.roles)) {
      throw new Error("Identity proofing provider returned invalid role claims");
    }
    const roles = (data.roles as Array<Record<string, unknown>> | undefined)?.map((claim) => {
      if (!claim || typeof claim !== "object" || !["importer", "exporter", "arbiter"].includes(String(claim.role))) {
        throw new Error("Identity proofing provider returned an unsupported role claim");
      }
      if (claim.credentialRef !== undefined && typeof claim.credentialRef !== "string") {
        throw new Error("Identity proofing provider returned an invalid credential reference");
      }
      if (claim.evidenceRef !== undefined && typeof claim.evidenceRef !== "string") {
        throw new Error("Identity proofing provider returned an invalid evidence reference");
      }
      if (claim.expiresAt !== undefined && typeof claim.expiresAt !== "number") {
        throw new Error("Identity proofing provider returned an invalid role expiry");
      }
      return {
        role: claim.role as IdentityRole,
        ...(claim.credentialRef !== undefined ? { credentialRef: claim.credentialRef as string } : {}),
        ...(claim.evidenceRef !== undefined ? { evidenceRef: claim.evidenceRef as string } : {}),
        ...(claim.expiresAt !== undefined ? { expiresAt: claim.expiresAt as number } : {}),
      };
    });
    return { subjectId: data.subjectId, walletAddress: data.walletAddress, ...(roles ? { roles } : {}) };
  }
}
