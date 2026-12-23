import { exec, one, rows, tx, type Pool } from "./db.js";

export type IdentityStatus = "pending" | "verified" | "suspended" | "revoked";
export type RoleStatus = "pending" | "approved" | "rejected" | "suspended" | "revoked" | "expired";
export type IdentityRole = "importer" | "exporter" | "arbiter";

export class IdentityError extends Error {
  constructor(message: string, readonly code: "NOT_FOUND" | "NOT_VERIFIED" | "WALLET_ALREADY_LINKED" | "INVALID_WALLET" | "FORBIDDEN" | "INVALID_REVIEW" = "NOT_FOUND") {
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
      `SELECT role, CASE WHEN status = 'approved' AND expires_at IS NOT NULL AND expires_at <= UNIX_TIMESTAMP() THEN 'expired' ELSE status END AS status, issued_at, expires_at FROM identity_role_credentials WHERE identity_id = ? ORDER BY created_at DESC, id DESC`,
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

export interface PendingRoleReview {
  credentialId: number;
  did: string;
  role: IdentityRole;
  createdAt: number;
  issuer: string;
}

export async function listPendingRoleReviews(pool: Pool): Promise<PendingRoleReview[]> {
  const pending = await rows<{
    credential_id: number;
    did: string;
    role: IdentityRole;
    created_at: number;
    issuer: string;
  }>(
    pool,
    `SELECT c.id AS credential_id, s.did, c.role, c.created_at, c.issuer
     FROM identity_role_credentials c
     JOIN identity_subjects s ON s.id = c.identity_id
     WHERE c.status = 'pending' AND s.status = 'verified'
     ORDER BY c.created_at ASC, c.id ASC LIMIT 100`,
  );
  return pending.map((r) => ({
    credentialId: Number(r.credential_id),
    did: r.did,
    role: r.role,
    createdAt: Number(r.created_at),
    issuer: r.issuer,
  }));
}

/**
 * An independent, allowlisted reviewer may approve/reject an existing pending credential.
 * The reviewer must not control a wallet linked to the subject being reviewed.
 * The state change and append-only audit event commit atomically.
 */
export async function reviewRoleCredential(
  pool: Pool,
  input: {
    credentialId: number;
    reviewerWallet: string;
    decision: "approved" | "rejected";
    reason: string;
    expiresAt?: number;
    now?: number;
  },
) {
  const reviewer = input.reviewerWallet.toLowerCase();
  const now = input.now ?? Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(input.credentialId) || input.credentialId <= 0) {
    throw new IdentityError("Invalid role credential ID.", "INVALID_REVIEW");
  }
  if (!/^0x[0-9a-f]{40}$/.test(reviewer)) {
    throw new IdentityError("Invalid reviewer wallet.", "INVALID_WALLET");
  }
  const reason = input.reason.trim();
  if (reason.length < 8 || reason.length > 1000) {
    throw new IdentityError("A review reason of 8–1000 characters is required.", "INVALID_REVIEW");
  }
  if (input.decision === "approved" && (!Number.isSafeInteger(input.expiresAt) || (input.expiresAt ?? 0) <= now)) {
    throw new IdentityError("Approved credentials require a future expiry timestamp.", "INVALID_REVIEW");
  }

  return tx(pool, async (connection) => {
    const credential = await one<{
      id: number;
      identity_id: number;
      status: RoleStatus;
    }>(
      connection,
      `SELECT id, identity_id, status FROM identity_role_credentials
       WHERE id = ? FOR UPDATE`,
      [input.credentialId],
    );
    if (!credential) throw new IdentityError("Role credential not found.");
    if (credential.status !== "pending") {
      throw new IdentityError("Only pending role credentials can be reviewed.", "NOT_VERIFIED");
    }

    const subject = await one<{ status: IdentityStatus }>(
      connection,
      "SELECT status FROM identity_subjects WHERE id = ? FOR UPDATE",
      [credential.identity_id],
    );
    if (!subject || subject.status !== "verified") {
      throw new IdentityError("The identity must be verified before role review.", "NOT_VERIFIED");
    }

    const controlsSubject = await one<{ wallet_address: string }>(
      connection,
      "SELECT wallet_address FROM identity_wallets WHERE identity_id = ? AND wallet_address = ? LIMIT 1",
      [credential.identity_id, reviewer],
    );
    if (controlsSubject) {
      throw new IdentityError("A reviewer cannot review their own identity.", "FORBIDDEN");
    }

    await exec(
      connection,
      `UPDATE identity_role_credentials
       SET status = ?, reviewed_by = ?, reviewed_at = ?, issued_at = ?, expires_at = ?, updated_at = ?
       WHERE id = ? AND status = 'pending'`,
      [
        input.decision,
        reviewer,
        now,
        input.decision === "approved" ? now : null,
        input.decision === "approved" ? input.expiresAt! : null,
        now,
        input.credentialId,
      ],
    );
    await exec(
      connection,
      `INSERT INTO identity_role_review_events
       (credential_id, identity_id, reviewer_wallet, from_status, to_status, reason, occurred_at)
       VALUES (?, ?, ?, 'pending', ?, ?, ?)`,
      [input.credentialId, credential.identity_id, reviewer, input.decision, reason, now],
    );
    return { credentialId: input.credentialId, status: input.decision, reviewedAt: now };
  });
}
