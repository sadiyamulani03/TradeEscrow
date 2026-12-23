import { exec, one, rows, tx, type Pool } from "./db.js";

export type IdentityStatus = "pending" | "verified" | "suspended" | "revoked";
export type RoleStatus = "pending" | "approved" | "rejected" | "suspended" | "revoked" | "expired";
export type IdentityRole = "importer" | "exporter" | "arbiter";

export class IdentityError extends Error {
  constructor(message: string, readonly code: "NOT_FOUND" | "NOT_VERIFIED" | "WALLET_ALREADY_LINKED" | "INVALID_WALLET" = "NOT_FOUND") {
    super(message);
    this.name = "IdentityError";
  }
}

interface IdentityRow {
  id: number;
  did: string;
  status: IdentityStatus;
  created_at: number;
  verified_at: number | null;
}

interface WalletRow {
  wallet_address: string;
  linked_at: number;
  verified_at: number;
}

interface RoleRow {
  role: IdentityRole;
  status: RoleStatus;
  issued_at: number | null;
  expires_at: number | null;
}

export async function getIdentityForWallet(pool: Pool, wallet: string) {
  const identity = await one<IdentityRow>(
    pool,
    `SELECT s.id, s.did, s.status, s.created_at, s.verified_at
     FROM identity_wallets w
     JOIN identity_subjects s ON s.id = w.identity_id
     WHERE w.wallet_address = ? LIMIT 1`,
    [wallet.toLowerCase()],
  );
  if (!identity) return null;

  const [wallets, roles] = await Promise.all([
    rows<WalletRow>(
      pool,
      "SELECT wallet_address, linked_at, verified_at FROM identity_wallets WHERE identity_id = ? ORDER BY linked_at, wallet_address",
      [identity.id],
    ),
    rows<RoleRow>(
      pool,
      "SELECT role, status, issued_at, expires_at FROM identity_role_credentials WHERE identity_id = ? ORDER BY created_at DESC, id DESC",
      [identity.id],
    ),
  ]);

  return {
    did: identity.did,
    status: identity.status,
    createdAt: Number(identity.created_at),
    verifiedAt: identity.verified_at === null ? null : Number(identity.verified_at),
    wallets: wallets.map((w) => ({
      address: w.wallet_address,
      linkedAt: Number(w.linked_at),
      verifiedAt: Number(w.verified_at),
    })),
    roles: roles.map((r) => ({
      role: r.role,
      status: r.status,
      issuedAt: r.issued_at === null ? null : Number(r.issued_at),
      expiresAt: r.expires_at === null ? null : Number(r.expires_at),
    })),
  };
}

/**
 * Link a second wallet only when the existing wallet belongs to a verified identity.
 * The caller must verify a fresh SIWE signature for newWallet before invoking this.
 * The primary key on identity_wallets.wallet_address is the final race-safe uniqueness guard.
 */
export async function linkVerifiedWallet(pool: Pool, existingWallet: string, newWallet: string, now = Math.floor(Date.now() / 1000)) {
  const existing = existingWallet.toLowerCase();
  const candidate = newWallet.toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(existing) || !/^0x[0-9a-f]{40}$/.test(candidate) || existing === candidate) {
    throw new IdentityError("A different valid wallet address is required.", "INVALID_WALLET");
  }

  try {
    await tx(pool, async (connection) => {
      const identity = await one<{ id: number; status: IdentityStatus }>(
        connection,
        `SELECT s.id, s.status
         FROM identity_wallets w
         JOIN identity_subjects s ON s.id = w.identity_id
         WHERE w.wallet_address = ? FOR UPDATE`,
        [existing],
      );
      if (!identity) throw new IdentityError("The signed-in wallet is not linked to an identity.");
      if (identity.status !== "verified") {
        throw new IdentityError("Wallet linking is available only for verified identities.", "NOT_VERIFIED");
      }

      const alreadyLinked = await one<{ wallet_address: string }>(
        connection,
        "SELECT wallet_address FROM identity_wallets WHERE wallet_address = ?",
        [candidate],
      );
      if (alreadyLinked) {
        throw new IdentityError("This wallet is already linked to an identity.", "WALLET_ALREADY_LINKED");
      }

      await exec(
        connection,
        "INSERT INTO identity_wallets (wallet_address, identity_id, linked_at, verified_at) VALUES (?, ?, ?, ?)",
        [candidate, identity.id, now, now],
      );
    });
  } catch (error) {
    if (error instanceof IdentityError) throw error;
    // MySQL duplicate-key errors can still occur if another request wins the race after our read.
    if (typeof error === "object" && error !== null && "code" in error && (error as { code?: string }).code === "ER_DUP_ENTRY") {
      throw new IdentityError("This wallet is already linked to an identity.", "WALLET_ALREADY_LINKED");
    }
    throw error;
  }

  return { address: candidate, linkedAt: now };
}
