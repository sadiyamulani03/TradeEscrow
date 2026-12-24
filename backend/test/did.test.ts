import { describe, expect, it } from "vitest";
import { buildDidWebDocument } from "../src/did.js";

describe("TradeEscrow did:web documents", () => {
  it("builds a minimal DID Core document without publishing wallet or role data", () => {
    const did = `did:web:identity.example.com:users:${"a".repeat(64)}`;
    expect(buildDidWebDocument(did)).toEqual({
      "@context": ["https://www.w3.org/ns/did/v1"],
      id: did,
    });
  });

  it("rejects malformed or non-TradeEscrow DID identifiers", () => {
    expect(() => buildDidWebDocument("did:web:identity.example.com")).toThrow();
    expect(() => buildDidWebDocument(`did:web:identity.example.com:users:${"G".repeat(64)}`)).toThrow();
  });
});
