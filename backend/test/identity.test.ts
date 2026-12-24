import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { exec, one, type Pool } from "../src/db.js";
import { getIdentityForWallet, linkVerifiedWallet, listApprovedRoleRegistryEntries, registerProofedIdentity, reviewRoleCredential } from "../src/identity.js";
import type { IdentityProofingConfig } from "../src/identity-provider.js";
import { createTestDb } from "./helpers.js";

let tdb: Awaited<ReturnType<typeof createTestDb>>;
let db: Pool;

beforeAll(async () => {
  tdb = await createTestDb();
  db = tdb.pool;
});
afterAll(async () => { await tdb?.drop(); });
beforeEach(async () => {
  await exec(db, "DELETE FROM identity_role_review_events");
  await exec(db, "DELETE FROM identity_role_credentials");
  await exec(db, "DELETE FROM identity_wallets");
  await exec(db, "DELETE FROM identity_subjects");
});

const wallet = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;

async function seedIdentity(status: "pending" | "verified" | "suspended" | "revoked" = "verified") {
  const now = 1_800_000_000;
  const subject = await exec(
    db,
    "INSERT INTO identity_subjects (issuer, subject_hash, did, status, created_at, verified_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ["test-proofing-issuer", String(Date.now()).padStart(64, "0"), `did:web:test.example:users:${Date.now()}`, status, now, status === "verified" ? now : null, now],
  );
  const id = Number(subject.insertId);
  await exec(db, "INSERT INTO identity_wallets (wallet_address, identity_id, linked_at, verified_at) VALUES (?, ?, ?, ?)", [wallet(1), id, now, now]);
  return id;
}

describe("identity registry service", () => {
  it("returns only the identity and roles associated with the authenticated wallet", async () => {
    const id = await seedIdentity();
    await exec(db, "INSERT INTO identity_role_credentials (identity_id, role, status, issuer, created_at, updated_at) VALUES (?, 'importer', 'approved', 'test-proofing-issuer', 1800000000, 1800000000)", [id]);
    await exec(db, "INSERT INTO identity_role_credentials (identity_id, role, status, issuer, expires_at, created_at, updated_at) VALUES (?, 'exporter', 'approved', 'test-proofing-issuer', 1700000000, 1800000000, 1800000000)", [id]);

    const result = await getIdentityForWallet(db, wallet(1));
    expect(result).toMatchObject({
      status: "verified",
      wallets: [{ address: wallet(1) }],
      roles: [{ role: "exporter", status: "expired" }, { role: "importer", status: "approved" }],
    });
    expect(await getIdentityForWallet(db, wallet(9))).toBeNull();
  });

  it("links a newly verified wallet to the same verified person", async () => {
    await seedIdentity();
    const linked = await linkVerifiedWallet(db, wallet(1), wallet(2), 1_800_000_010);
    expect(linked).toEqual({ address: wallet(2), linkedAt: 1_800_000_010 });
    const result = await getIdentityForWallet(db, wallet(2));
    expect(result?.wallets.map((w) => w.address).sort()).toEqual([wallet(1), wallet(2)].sort());
  });

  it("refuses wallet linking when the identity is not verified", async () => {
    await seedIdentity("pending");
    await expect(linkVerifiedWallet(db, wallet(1), wallet(2))).rejects.toMatchObject({ code: "NOT_VERIFIED" });
  });

  it("prevents a wallet from being linked to a second identity", async () => {
    await seedIdentity();
    const second = await exec(
      db,
      "INSERT INTO identity_subjects (issuer, subject_hash, did, status, created_at, verified_at, updated_at) VALUES (?, ?, ?, 'verified', 1800000000, 1800000000, 1800000000)",
      ["test-proofing-issuer", "b".repeat(64), "did:web:test.example:users:second"],
    );
    await exec(db, "INSERT INTO identity_wallets (wallet_address, identity_id, linked_at, verified_at) VALUES (?, ?, 1800000000, 1800000000)", [wallet(3), Number(second.insertId)]);
    await expect(linkVerifiedWallet(db, wallet(1), wallet(3))).rejects.toMatchObject({ code: "WALLET_ALREADY_LINKED" });
    const owner = await one<{ identity_id: number }>(db, "SELECT identity_id FROM identity_wallets WHERE wallet_address = ?", [wallet(3)]);
    expect(Number(owner?.identity_id)).toBe(Number(second.insertId));
  });

  it("rejects malformed and identical wallet addresses", async () => {
    await seedIdentity();
    await expect(linkVerifiedWallet(db, wallet(1), "not-an-address")).rejects.toMatchObject({ code: "INVALID_WALLET" });
    await expect(linkVerifiedWallet(db, wallet(1), wallet(1))).rejects.toMatchObject({ code: "INVALID_WALLET" });
  });
  it("returns only the latest active approved role as a privacy-preserving on-chain commitment", async () => {
    const id = await seedIdentity();
    await exec(db,
      "INSERT INTO identity_role_credentials (identity_id, role, status, issuer, credential_ref, evidence_ref, expires_at, created_at, updated_at) VALUES (?, 'exporter', 'approved', 'issuer-a', 'credential-a', 'vault/ref-a', 1900000000, 1800000000, 1800000000)",
      [id],
    );
    await exec(db,
      "INSERT INTO identity_role_credentials (identity_id, role, status, issuer, credential_ref, evidence_ref, expires_at, created_at, updated_at) VALUES (?, 'importer', 'approved', 'issuer-a', 'credential-b', 'vault/ref-b', 1900000000, 1800000000, 1800000000)",
      [id],
    );
    // A newer pending application supersedes an older approval for the same role.
    await exec(db,
      "INSERT INTO identity_role_credentials (identity_id, role, status, issuer, created_at, updated_at) VALUES (?, 'exporter', 'pending', 'issuer-a', 1800000010, 1800000010)",
      [id],
    );

    const entries = await listApprovedRoleRegistryEntries(db, 1800000100);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      did: expect.stringMatching(/^did:web:/),
      wallet: wallet(1),
      role: "importer",
      expiresAt: 1900000000,
      proofHash: expect.stringMatching(/^0x[0-9a-f]{64}$/),
    });
    expect(JSON.stringify(entries)).not.toContain("vault/ref-b");
    expect(JSON.stringify(entries)).not.toContain("credential-b");
    expect(await listApprovedRoleRegistryEntries(db, 1800000100, wallet(1))).toEqual([]);
  });

  it("allows an independent reviewer to approve a pending role and records an audit event", async () => {
    const id = await seedIdentity();
    const created = await exec(db, "INSERT INTO identity_role_credentials (identity_id, role, status, issuer, created_at, updated_at) VALUES (?, 'exporter', 'pending', 'proofing-provider', 1800000000, 1800000000)", [id]);
    const result = await reviewRoleCredential(db, {
      credentialId: Number(created.insertId), reviewerWallet: wallet(9), decision: "approved",
      reason: "Provider evidence independently checked.", expiresAt: 1_900_000_000, now: 1_800_000_100,
    });
    expect(result).toMatchObject({ status: "approved", reviewedAt: 1_800_000_100 });
    const credential = await one<{ status: string; reviewed_by: string; expires_at: number }>(db, "SELECT status, reviewed_by, expires_at FROM identity_role_credentials WHERE id = ?", [created.insertId]);
    expect(credential).toMatchObject({ status: "approved", reviewed_by: wallet(9), expires_at: 1_900_000_000 });
    const audit = await one<{ reviewer_wallet: string; from_status: string; to_status: string; reason: string }>(db, "SELECT reviewer_wallet, from_status, to_status, reason FROM identity_role_review_events WHERE credential_id = ?", [created.insertId]);
    expect(audit).toMatchObject({ reviewer_wallet: wallet(9), from_status: "pending", to_status: "approved", reason: "Provider evidence independently checked." });
  });

  it("does not allow a reviewer to extend a provider-issued role expiry", async () => {
    const id = await seedIdentity();
    const created = await exec(db,
      "INSERT INTO identity_role_credentials (identity_id, role, status, issuer, expires_at, created_at, updated_at) VALUES (?, 'arbiter', 'pending', 'proofing-provider', 1850000000, 1800000000, 1800000000)",
      [id],
    );
    await expect(reviewRoleCredential(db, {
      credentialId: Number(created.insertId),
      reviewerWallet: wallet(9),
      decision: "approved",
      reason: "Provider evidence independently checked.",
      expiresAt: 1900000000,
      now: 1800000100,
    })).rejects.toMatchObject({ code: "INVALID_REVIEW" });
  });

  it("prevents a person from reviewing their own role credential", async () => {
    const id = await seedIdentity();
    const created = await exec(db, "INSERT INTO identity_role_credentials (identity_id, role, status, issuer, created_at, updated_at) VALUES (?, 'arbiter', 'pending', 'proofing-provider', 1800000000, 1800000000)", [id]);
    await expect(reviewRoleCredential(db, {
      credentialId: Number(created.insertId), reviewerWallet: wallet(1), decision: "rejected",
      reason: "Insufficient independent evidence.", now: 1_800_000_100,
    })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("requires a future expiry for approval and prevents reviewing a credential twice", async () => {
    const id = await seedIdentity();
    const created = await exec(db, "INSERT INTO identity_role_credentials (identity_id, role, status, issuer, created_at, updated_at) VALUES (?, 'importer', 'pending', 'proofing-provider', 1800000000, 1800000000)", [id]);
    await expect(reviewRoleCredential(db, {
      credentialId: Number(created.insertId), reviewerWallet: wallet(9), decision: "approved",
      reason: "Evidence checked by independent reviewer.", expiresAt: 1_800_000_000, now: 1_800_000_100,
    })).rejects.toMatchObject({ code: "INVALID_REVIEW" });
    await reviewRoleCredential(db, {
      credentialId: Number(created.insertId), reviewerWallet: wallet(9), decision: "rejected",
      reason: "Evidence did not meet the published criteria.", now: 1_800_000_100,
    });
    await expect(reviewRoleCredential(db, {
      credentialId: Number(created.insertId), reviewerWallet: wallet(9), decision: "approved",
      reason: "Reconsidered after new evidence.", expiresAt: 1_900_000_000, now: 1_800_000_200,
    })).rejects.toMatchObject({ code: "NOT_VERIFIED" });
  });

  it("creates a stable privacy-preserving DID from trusted provider proof and queues provider roles", async () => {
    const config: IdentityProofingConfig = {
      subjectHashSecret: "test-subject-hash-secret-that-is-long-enough",
      didWebDomain: "identity.example.org",
      provider: {
        issuer: "https://proofing.example.org",
        async verifyProof(proof, walletAddress) {
          if (!["valid-provider-proof", "valid-provider-proof-for-wallet-2"].includes(proof)) throw new Error("invalid proof");
          return {
            subjectId: "provider-stable-subject-123",
            walletAddress,
            roles: [{ role: "importer", credentialRef: "cred-123", evidenceRef: "vault/object-456" }],
          };
        },
      },
    };
    const first = await registerProofedIdentity(db, config, { proof: "valid-provider-proof", wallet: wallet(1), now: 1_800_000_000 });
    await expect(registerProofedIdentity(db, config, { proof: "valid-provider-proof-for-wallet-2", wallet: wallet(2), now: 1_800_000_010 }))
      .rejects.toMatchObject({ code: "WALLET_LINK_REQUIRED" });
    await linkVerifiedWallet(db, wallet(1), wallet(2), 1_800_000_010);
    expect(first.did).toMatch(/^did:web:identity\.example\.org:users:[a-f0-9]{64}$/);
    expect(first.did).not.toContain("provider-stable-subject-123");
    const result = await getIdentityForWallet(db, wallet(2));
    expect(result?.wallets.map((w) => w.address).sort()).toEqual([wallet(1), wallet(2)].sort());
    expect(result?.roles).toMatchObject([{ role: "importer", status: "pending" }]);
  });

  it("does not reissue a rejected, suspended, or revoked role from a later provider proof", async () => {
    const id = await seedIdentity();
    const config: IdentityProofingConfig = {
      subjectHashSecret: "test-subject-hash-secret-that-is-long-enough",
      didWebDomain: "identity.example.org",
      provider: {
        issuer: "https://proofing.example.org",
        async verifyProof(_proof, walletAddress) {
          return {
            subjectId: "stable-subject-for-role-revocation",
            walletAddress,
            roles: [{ role: "arbiter", credentialRef: "fresh-credential", evidenceRef: "vault/fresh" }],
          };
        },
      },
    };
    for (const status of ["rejected", "suspended", "revoked"] as const) {
      await exec(db,
        "INSERT INTO identity_role_credentials (identity_id, role, status, issuer, credential_ref, evidence_ref, created_at, updated_at) VALUES (?, 'arbiter', ?, 'https://proofing.example.org', 'old-credential', 'vault/old', 1800000000, 1800000000)",
        [id, status],
      );
      await expect(registerProofedIdentity(db, config, {
        proof: "fresh-provider-proof",
        wallet: wallet(1),
        now: 1_800_000_100,
      })).rejects.toMatchObject({ code: "NOT_VERIFIED" });
      await exec(db, "DELETE FROM identity_role_credentials WHERE identity_id = ? AND role = 'arbiter'", [id]);
    }
  });

  it("does not let a provider proof reassign a wallet already owned by another identity", async () => {
    await seedIdentity();
    const config: IdentityProofingConfig = {
      subjectHashSecret: "test-subject-hash-secret-that-is-long-enough",
      didWebDomain: "identity.example.org",
      provider: {
        issuer: "https://other-proofing.example.org",
        async verifyProof(_proof, walletAddress) { return { subjectId: "different-person", walletAddress }; },
      },
    };
    await expect(registerProofedIdentity(db, config, { proof: "valid", wallet: wallet(1) }))
      .rejects.toMatchObject({ code: "WALLET_ALREADY_LINKED" });
  });

});
