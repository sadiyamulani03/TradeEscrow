export interface DidWebDocument {
  "@context": string[];
  id: string;
}

/**
 * A minimal, privacy-preserving DID Core document for did:web identifiers.
 * Wallet associations and role evidence remain private behind authenticated APIs.
 */
export function buildDidWebDocument(did: string): DidWebDocument {
  if (!/^did:web:[a-z0-9.-]+:users:[a-f0-9]{64}$/.test(did)) {
    throw new Error("Invalid TradeEscrow did:web identifier");
  }
  return {
    "@context": ["https://www.w3.org/ns/did/v1"],
    id: did,
  };
}
