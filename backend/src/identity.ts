import { createHash, createHmac } from "node:crypto";
import { exec, one, rows, tx, type Pool } from "./db.js";
import type { IdentityProofingConfig } from "./identity-provider.js";

export type IdentityStatus = "pending" | "verified" | "suspended" | "revoked";
export type RoleStatus = "pending" | "approved" | "rejected" | "suspended" | "revoked" | "expired";
export type IdentityRole = "importer" | "exporter" | "arbiter";

export class IdentityError extends Error {
  constructor(message: string, readonly code: "NOT_FOUND" | "NOT_VERIFIED" | "WALLET_ALREADY_LINKED" | "WALLET_LINK_REQUIRED" | "INVALID_WALLET" | "FORBIDDEN" | "INVALID_REVIEW" = "NOT_FOUND") {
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
  expiresAt: number | null;
}

export async function listPendingRoleReviews(pool: Pool): Promise<PendingRoleReview[]> {
  const pending = await rows<{
    credential_id: number;
    did: string;
    role: IdentityRole;
    created_at: number;
    issuer: string;
    expires_at: number | null;
  }>(
    pool,
    `SELECT c.id AS credential_id, s.did, c.role, c.created_at, c.issuer, c.expires_at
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
    expiresAt: r.expires_at === null ? null : Number(r.expires_at),
  }));
}

export interface ApprovedRoleRegistryEntry {
  did: string;
  wallet: string;
  role: IdentityRole;
  expiresAt: number;
  proofHash: `0x${string}`;
}

/**
 * Return only the latest currently approved role per DID, with a deterministic
 * SHA-256 commitment to its provider-issued opaque references. No evidence refs
 * or personal data are exposed to the reviewer UI.
 */
export async function listApprovedRoleRegistryEntries(pool: Pool, now = Math.floor(Date.now() / 1000), reviewerWallet?: string) {
  const approved = await rows<{
    did: string;
    wallet_address: string;
    role: IdentityRole;
    issuer: string;
    credential_ref: string | null;
    evidence_ref: string | null;
    expires_at: number;
  }>(
    pool,
    `SELECT s.did,
            (SELECT primary_wallet.wallet_address FROM identity_wallets primary_wallet
             WHERE primary_wallet.identity_id = s.id
             ORDER BY primary_wallet.linked_at ASC, primary_wallet.wallet_address ASC LIMIT 1) AS wallet_address,
            c.role, c.issuer, c.credential_ref, c.evidence_ref, c.expires_at
     FROM identity_role_credentials c
     JOIN identity_subjects s ON s.id = c.identity_id
     WHERE s.status = 'verified'
       AND (? IS NULL OR NOT EXISTS (
         SELECT 1 FROM identity_wallets reviewer_wallet
         WHERE reviewer_wallet.identity_id = s.id AND reviewer_wallet.wallet_address = ?
       ))
       AND c.status = 'approved'
       AND c.expires_at IS NOT NULL
       AND c.expires_at > ?
       AND c.id = (
         SELECT MAX(latest.id) FROM identity_role_credentials latest
         WHERE latest.identity_id = c.identity_id AND latest.role = c.role
       )
     GROUP BY c.id, s.id, s.did, c.role, c.issuer, c.credential_ref, c.evidence_ref, c.expires_at
     ORDER BY s.did, c.role`,
    [reviewerWallet?.toLowerCase() ?? null, reviewerWallet?.toLowerCase() ?? null, now],
  );
  return approved.map((row): ApprovedRoleRegistryEntry => {
    const expiresAt = Number(row.expires_at);
    const commitment = createHash("sha256").update(JSON.stringify([
      "tradeescrow-role-credential-v1",
      row.did,
      row.role,
      row.issuer,
      row.credential_ref,
      row.evidence_ref,
      expiresAt,
    ])).digest("hex");
    return {
      did: row.did,
      wallet: row.wallet_address,
      role: row.role,
      expiresAt,
      proofHash: `0x${commitment}`,
    };
  });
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
      expires_at: number | null;
    }>(
      connection,
      `SELECT id, identity_id, status, expires_at FROM identity_role_credentials
       WHERE id = ? FOR UPDATE`,
      [input.credentialId],
    );
    if (!credential) throw new IdentityError("Role credential not found.");
    if (credential.status !== "pending") {
      throw new IdentityError("Only pending role credentials can be reviewed.", "NOT_VERIFIED");
    }
    if (input.decision === "approved" && credential.expires_at !== null
      && input.expiresAt! > Number(credential.expires_at)) {
      throw new IdentityError("A role credential cannot be approved beyond the provider-issued expiry.", "INVALID_REVIEW");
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

/**
 * Verify a proof through the configured trusted provider, derive a privacy-preserving
 * stable subject hash/DID, and attach the currently authenticated wallet. No user-supplied
 * name, email, DID, role assertion, or raw identity evidence is accepted.
 */
export async function registerProofedIdentity(
  pool: Pool,
  config: IdentityProofingConfig,
  input: { proof: string; wallet: string; now?: number },
) {
  const now = input.now ?? Math.floor(Date.now() / 1000);
  const wallet = input.wallet.toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(wallet)) {
    throw new IdentityError("A valid authenticated wallet is required.", "INVALID_WALLET");
  }
  if (!input.proof || input.proof.length > 8000) {
    throw new IdentityError("A valid identity proof is required.", "INVALID_REVIEW");
  }
  if (config.subjectHashSecret.length < 32) {
    throw new Error("Identity subject hash secret must contain at least 32 characters");
  }
  const domain = config.didWebDomain.trim().toLowerCase();
  if (!/^(?=.{1,253}$)[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(domain) || domain.includes("..")) {
    throw new Error("DID_WEB_DOMAIN must be a permanent hostname without a scheme or path");
  }
  if (!config.provider.issuer || config.provider.issuer.length > 160) {
    throw new Error("Identity proofing provider issuer is invalid");
  }

  const verified = await config.provider.verifyProof(input.proof, wallet);
  if (verified.walletAddress.toLowerCase() !== wallet) {
    throw new IdentityError("The identity proof is not bound to the authenticated wallet.", "INVALID_REVIEW");
  }
  if (!verified.subjectId || verified.subjectId.length > 512) {
    throw new IdentityError("The proofing provider returned an invalid subject.", "INVALID_REVIEW");
  }
  const subjectHash = createHmac("sha256", config.subjectHashSecret)
    .update(config.provider.issuer)
    .update("\0")
    .update(verified.subjectId)
    .digest("hex");
  const did = `did:web:${domain}:users:${subjectHash}`;

  for (const roleClaim of verified.roles ?? []) {
    if (!["importer", "exporter", "arbiter"].includes(roleClaim.role)) {
      throw new IdentityError("The proofing provider returned an unsupported role.", "INVALID_REVIEW");
    }
    if ((roleClaim.credentialRef?.length ?? 0) > 255 || (roleClaim.evidenceRef?.length ?? 0) > 255) {
      throw new IdentityError("The proofing provider returned an invalid evidence reference.", "INVALID_REVIEW");
    }
    if (roleClaim.expiresAt !== undefined && (!Number.isSafeInteger(roleClaim.expiresAt) || roleClaim.expiresAt <= now)) {
      throw new IdentityError("The proofing provider returned expired role evidence.", "INVALID_REVIEW");
    }
  }

  return tx(pool, async (connection) => {
    let identity = await one<{ id: number; did: string; status: IdentityStatus }>(
      connection,
      "SELECT id, did, status FROM identity_subjects WHERE issuer = ? AND subject_hash = ? FOR UPDATE",
      [config.provider.issuer, subjectHash],
    );

    const createdIdentity = !identity;
    if (!identity) {
      const inserted = await exec(
        connection,
        "INSERT INTO identity_subjects (issuer, subject_hash, did, status, created_at, verified_at, updated_at) VALUES (?, ?, ?, 'verified', ?, ?, ?)",
        [config.provider.issuer, subjectHash, did, now, now, now],
      );
      identity = { id: Number(inserted.insertId), did, status: "verified" };
    } else {
      if (identity.status !== "verified") {
        throw new IdentityError("This identity is suspended or revoked and cannot be reactivated automatically.", "NOT_VERIFIED");
      }
      await exec(connection, "UPDATE identity_subjects SET verified_at = COALESCE(verified_at, ?), updated_at = ? WHERE id = ?", [now, now, identity.id]);
    }

    const linked = await one<{ identity_id: number }>(
      connection,
      "SELECT identity_id FROM identity_wallets WHERE wallet_address = ? FOR UPDATE",
      [wallet],
    );
    if (linked && Number(linked.identity_id) !== Number(identity.id)) {
      throw new IdentityError("This wallet is already linked to a different identity.", "WALLET_ALREADY_LINKED");
    }
    if (!linked) {
      if (!createdIdentity) {
        throw new IdentityError(
          "This verified identity already exists. Sign in with one of its linked wallets and use the signed wallet-link flow.",
          "WALLET_LINK_REQUIRED",
        );
      }
      await exec(
        connection,
        "INSERT INTO identity_wallets (wallet_address, identity_id, linked_at, verified_at) VALUES (?, ?, ?, ?)",
        [wallet, identity.id, now, now],
      );
    }

    let queuedRoles = 0;
    for (const claim of verified.roles ?? []) {
      const existing = await one<{ id: number; status: RoleStatus; expires_at: number | null }>(
        connection,
        `SELECT id, status, expires_at FROM identity_role_credentials
         WHERE identity_id = ? AND role = ?
         ORDER BY id DESC LIMIT 1 FOR UPDATE`,
        [identity.id, claim.role],
      );
      if (existing && (existing.status === "pending" ||
        (existing.status === "approved" && (existing.expires_at === null || Number(existing.expires_at) > now)))) continue;
      if (existing && (existing.status === "rejected" || existing.status === "suspended" || existing.status === "revoked")) {
        throw new IdentityError(
          `The ${claim.role} credential was previously ${existing.status}; a new provider proof cannot silently reinstate it.`,
          "NOT_VERIFIED",
        );
      }
      // An expired credential may be replaced only after the provider supplies fresh proof.
      await exec(
        connection,
        `INSERT INTO identity_role_credentials
         (identity_id, role, status, issuer, credential_ref, evidence_ref, expires_at, created_at, updated_at)
         VALUES (?, ?, 'pending', ?, ?, ?, ?, ?, ?)`,
        [identity.id, claim.role, config.provider.issuer, claim.credentialRef ?? null, claim.evidenceRef ?? null, claim.expiresAt ?? null, now, now],
      );
      queuedRoles++;
    }

    return { did: identity.did, status: identity.status, wallet, queuedRoles };
  });
}
