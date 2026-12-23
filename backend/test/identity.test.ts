import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { exec, one, type Pool } from "../src/db.js";
import { getIdentityForWallet, linkVerifiedWallet, reviewRoleCredential } from "../src/identity.js";
import { createTestDb } from "./helpers.js";

let tdb: Awaited<ReturnType<typeof createTestDb>>;
let db: Pool;

beforeAll(async () => {
  tdb = await createTestDb();
  db = tdb.pool;
});
afterAll(async () => { await tdb?.drop(); });
beforeEach(async () => {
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

    const result = await getIdentityForWallet(db, wallet(1));
    expect(result).toMatchObject({
      status: "verified",
      wallets: [{ address: wallet(1) }],
      roles: [{ role: "importer", status: "approved" }],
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
});
