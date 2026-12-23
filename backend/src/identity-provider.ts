import type { IdentityRole } from "./identity.js";

/**
 * Contract implemented by a trusted identity-proofing integration.
 * Implementations MUST validate issuer, audience, signature, expiry, nonce/replay
 * protection and the provider's stable subject identifier before returning.
 * Never implement this by trusting browser-supplied profile fields.
 */
export interface IdentityProofingProvider {
  readonly issuer: string;
  verifyProof(proof: string): Promise<{
    /** Immutable, provider-scoped subject identifier. Never persisted in plaintext. */
    subjectId: string;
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
