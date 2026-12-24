import type { Pool } from "./db.js";
import { rows } from "./db.js";

const OPTS = "ENGINE=InnoDB DEFAULT CHARSET=utf8mb4";

export interface Migration { id: number; name: string; statements: string[] }

/**
 * Append-only list. Never edit a migration that has shipped: add a new one.
 * Note: MySQL commits DDL implicitly, so migrations are not transactional; each statement is idempotent
 * (IF NOT EXISTS) so a half-applied migration can simply be re-run.
 */
export const MIGRATIONS: Migration[] = [
  {
    id: 1,
    name: "init",
    statements: [
      `CREATE TABLE IF NOT EXISTS kv (
  k VARCHAR(64) NOT NULL,
  v TEXT NOT NULL,
  PRIMARY KEY (k)
) ${OPTS}`,

      `CREATE TABLE IF NOT EXISTS events (
  block_number BIGINT UNSIGNED NOT NULL,
  log_index    INT UNSIGNED    NOT NULL,
  tx_hash      CHAR(66)        NOT NULL,
  block_hash   CHAR(66)        NOT NULL,
  block_time   BIGINT UNSIGNED NOT NULL,
  deal_id      CHAR(66)        NOT NULL,
  name         VARCHAR(32)     NOT NULL,
  args         JSON            NOT NULL,
  PRIMARY KEY (block_number, log_index),
  KEY events_deal (deal_id)
) ${OPTS}`,

      `CREATE TABLE IF NOT EXISTS deals (
  id              CHAR(66)         NOT NULL,
  exporter        CHAR(42)         NOT NULL,
  importer        CHAR(42)         NOT NULL,
  arbiter         CHAR(42)         NOT NULL,
  amount          DECIMAL(30,0) UNSIGNED NOT NULL,
  export_deadline BIGINT UNSIGNED  NOT NULL,
  dispute_window  BIGINT UNSIGNED  NOT NULL,
  fee_bps         SMALLINT UNSIGNED NOT NULL,
  status          ENUM('Unfunded','Funded','Shipped','Released','Reclaimed','Disputed','Resolved','Cancelled') NOT NULL,
  shipped_at      BIGINT UNSIGNED  NULL,
  disputed_at     BIGINT UNSIGNED  NULL,
  evidence_hash   CHAR(66)         NULL,
  fee_paid        DECIMAL(30,0) UNSIGNED NOT NULL DEFAULT 0,
  settlement      JSON             NULL,
  opened_block    BIGINT UNSIGNED  NOT NULL,
  opened_at       BIGINT UNSIGNED  NOT NULL,
  updated_block   BIGINT UNSIGNED  NOT NULL,
  updated_at      BIGINT UNSIGNED  NOT NULL,
  PRIMARY KEY (id),
  KEY deals_exporter (exporter, opened_block),
  KEY deals_importer (importer, opened_block),
  KEY deals_arbiter  (arbiter, opened_block),
  KEY deals_status   (status)
) ${OPTS}`,

      `CREATE TABLE IF NOT EXISTS nonces (
  nonce      CHAR(32)        NOT NULL,
  expires_at BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (nonce),
  KEY nonces_expiry (expires_at)
) ${OPTS}`,

      // Deliberately no foreign key to deals: a chain reorg may delete and re-create a deal row,
      // and private notes must survive that.
      `CREATE TABLE IF NOT EXISTS deal_meta (
  deal_id     CHAR(66)        NOT NULL,
  title       VARCHAR(120)    NULL,
  goods       TEXT            NULL,
  invoice_ref VARCHAR(80)     NULL,
  notes       TEXT            NULL,
  updated_by  CHAR(42)        NOT NULL,
  updated_at  BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (deal_id)
) ${OPTS}`,
    ],
  },
  {
    id: 2,
    name: "email_notifications",
    statements: [
      `CREATE TABLE IF NOT EXISTS email_notifications (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  deal_id     CHAR(66)        NOT NULL,
  event       VARCHAR(40)     NOT NULL,
  recipient   VARCHAR(255)    NOT NULL,
  sent_at     BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  KEY email_notifications_deal_event (deal_id, event)
) ${OPTS}`,
    ],
  },
  {
    id: 3,
    name: "identity_registry_foundation",
    statements: [
      `CREATE TABLE IF NOT EXISTS identity_subjects (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  issuer          VARCHAR(160)    NOT NULL,
  subject_hash    CHAR(64)        NOT NULL,
  did             VARCHAR(255)    NOT NULL,
  status          ENUM('pending','verified','suspended','revoked') NOT NULL DEFAULT 'pending',
  created_at      BIGINT UNSIGNED NOT NULL,
  verified_at     BIGINT UNSIGNED NULL,
  updated_at      BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY identity_subject_issuer_subject (issuer, subject_hash),
  UNIQUE KEY identity_subject_did (did)
) ${OPTS}`,
      `CREATE TABLE IF NOT EXISTS identity_wallets (
  wallet_address  CHAR(42)        NOT NULL,
  identity_id     BIGINT UNSIGNED NOT NULL,
  linked_at       BIGINT UNSIGNED NOT NULL,
  verified_at     BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (wallet_address),
  KEY identity_wallets_identity (identity_id),
  CONSTRAINT identity_wallets_identity_fk FOREIGN KEY (identity_id)
    REFERENCES identity_subjects (id) ON DELETE RESTRICT
) ${OPTS}`,
      `CREATE TABLE IF NOT EXISTS identity_role_credentials (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  identity_id     BIGINT UNSIGNED NOT NULL,
  role            ENUM('importer','exporter','arbiter') NOT NULL,
  status          ENUM('pending','approved','rejected','suspended','revoked','expired') NOT NULL DEFAULT 'pending',
  issuer          VARCHAR(160)    NOT NULL,
  credential_ref  VARCHAR(255)    NULL,
  evidence_ref    VARCHAR(255)    NULL,
  issued_at       BIGINT UNSIGNED NULL,
  expires_at      BIGINT UNSIGNED NULL,
  reviewed_by     VARCHAR(160)    NULL,
  reviewed_at     BIGINT UNSIGNED NULL,
  created_at      BIGINT UNSIGNED NOT NULL,
  updated_at      BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  KEY identity_roles_identity_status (identity_id, status),
  KEY identity_roles_role_status_expiry (role, status, expires_at),
  CONSTRAINT identity_roles_identity_fk FOREIGN KEY (identity_id)
    REFERENCES identity_subjects (id) ON DELETE RESTRICT
) ${OPTS}`,
    ],
  },
  {
    id: 4,
    name: "identity_role_review_audit",
    statements: [
      `CREATE TABLE IF NOT EXISTS identity_role_review_events (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  credential_id   BIGINT UNSIGNED NOT NULL,
  identity_id     BIGINT UNSIGNED NOT NULL,
  reviewer_wallet CHAR(42)        NOT NULL,
  from_status     ENUM('pending','approved','rejected','suspended','revoked','expired') NOT NULL,
  to_status       ENUM('approved','rejected') NOT NULL,
  reason          VARCHAR(1000)   NOT NULL,
  occurred_at     BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  KEY identity_review_credential (credential_id, occurred_at),
  KEY identity_review_identity (identity_id, occurred_at),
  CONSTRAINT identity_review_credential_fk FOREIGN KEY (credential_id)
    REFERENCES identity_role_credentials (id) ON DELETE RESTRICT,
  CONSTRAINT identity_review_identity_fk FOREIGN KEY (identity_id)
    REFERENCES identity_subjects (id) ON DELETE RESTRICT
) ${OPTS}`,
    ],
  },
  {
    id: 5,
    name: "notifications_and_contract_address",
    statements: [
      // Tag every indexed event and deal with the contract that emitted it so V1
      // and V2 histories can be rewound independently.
      // MySQL does not support ADD COLUMN IF NOT EXISTS; this migration runs
      // exactly once (tracked in schema_migrations), so plain ALTER TABLE is safe.
      `ALTER TABLE events ADD COLUMN contract_address CHAR(42) NULL`,
      `CREATE INDEX events_contract ON events(contract_address)`,
      `ALTER TABLE deals ADD COLUMN contract_address CHAR(42) NULL`,
      `CREATE INDEX deals_contract ON deals(contract_address)`,

      // In-app notifications derived from indexed deal lifecycle events.
      `CREATE TABLE IF NOT EXISTS in_app_notifications (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  deal_id     CHAR(66)        NOT NULL,
  event       VARCHAR(40)     NOT NULL,
  recipient   CHAR(42)        NOT NULL,
  title       VARCHAR(160)    NOT NULL,
  message     TEXT            NOT NULL,
  created_at  BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  KEY in_app_notifications_deal (deal_id),
  KEY in_app_notifications_recipient (recipient, created_at),
  UNIQUE KEY in_app_notifications_unique (deal_id, event, recipient)
) ${OPTS}`,

      // A wallet's verified, consented contact channels. One row per
      // (wallet, channel, destination); contacts are created through the API
      // after provider-side verification (Resend domain, MSG91 flow, FCM token).
      `CREATE TABLE IF NOT EXISTS notification_contacts (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  wallet_address  CHAR(42)        NOT NULL,
  channel         ENUM('email','sms','push') NOT NULL,
  destination     VARCHAR(255)    NOT NULL,
  enabled         BOOLEAN       NOT NULL DEFAULT TRUE,
  verified_at     BIGINT UNSIGNED NULL,
  consent_at      BIGINT UNSIGNED NULL,
  created_at      BIGINT UNSIGNED NOT NULL,
  updated_at      BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY notification_contact_unique (wallet_address, channel, destination),
  KEY notification_contacts_wallet (wallet_address, enabled, verified_at, consent_at)
) ${OPTS}`,

      // Durable delivery queue. One delivery row per (notification, contact);
      // the unique key makes repeated polling and crash recovery idempotent.
      `CREATE TABLE IF NOT EXISTS notification_deliveries (
  id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  notification_id  BIGINT UNSIGNED NOT NULL,
  contact_id       BIGINT UNSIGNED NOT NULL,
  channel          ENUM('email','sms','push') NOT NULL,
  destination      VARCHAR(255)    NOT NULL,
  title            VARCHAR(160)    NOT NULL,
  message          TEXT            NOT NULL,
  deal_id          CHAR(66)        NOT NULL,
  status           ENUM('pending','sending','sent','failed') NOT NULL DEFAULT 'pending',
  attempts         SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  max_attempts     SMALLINT UNSIGNED NOT NULL DEFAULT 5,
  next_attempt_at  BIGINT UNSIGNED NOT NULL,
  last_error       TEXT NULL,
  provider         VARCHAR(32) NULL,
  sent_at          BIGINT UNSIGNED NULL,
  created_at       BIGINT UNSIGNED NOT NULL,
  updated_at       BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY notification_delivery_unique (notification_id, contact_id),
  KEY notification_deliveries_due (status, next_attempt_at),
  KEY notification_deliveries_contact (contact_id),
  CONSTRAINT notification_deliveries_notification_fk FOREIGN KEY (notification_id) REFERENCES in_app_notifications (id) ON DELETE CASCADE,
  CONSTRAINT notification_deliveries_contact_fk FOREIGN KEY (contact_id) REFERENCES notification_contacts (id) ON DELETE CASCADE
) ${OPTS}`,
    ],
  },
  {
    id: 6,
    name: "products_and_checkpoints",
    statements: [
      // Product traceability: products registered against an escrow deal and
      // their append-only checkpoint chain. Documents and personal data stay
      // off-chain; only hashes are stored.
      `CREATE TABLE IF NOT EXISTS products (
  id              CHAR(66)        NOT NULL,
  deal_id         CHAR(66)        NOT NULL,
  tracking_token  CHAR(66)        NOT NULL,
  exporter        CHAR(42)        NOT NULL,
  importer        CHAR(42)        NOT NULL,
  name            VARCHAR(160)    NOT NULL,
  description     TEXT            NULL,
  quantity        DECIMAL(30,6)   NOT NULL DEFAULT 0,
  unit            VARCHAR(32)     NOT NULL DEFAULT '',
  origin_country  CHAR(2)         NULL,
  latest_hash     CHAR(66)        NULL,
  checkpoint_count BIGINT UNSIGNED NOT NULL DEFAULT 0,
  registered      BOOLEAN       NOT NULL DEFAULT FALSE,
  anchor_tx_hash  CHAR(66)        NULL,
  anchor_error    TEXT            NULL,
  anchor_retries  SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  created_at      BIGINT UNSIGNED NOT NULL,
  updated_at      BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY products_tracking_token (tracking_token),
  KEY products_deal (deal_id),
  KEY products_exporter (exporter),
  KEY products_importer (importer)
) ${OPTS}`,

      `CREATE TABLE IF NOT EXISTS product_checkpoints (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  product_id      CHAR(66)        NOT NULL,
  sequence        BIGINT UNSIGNED NOT NULL,
  type            VARCHAR(80)     NOT NULL,
  previous_hash   CHAR(66)        NULL,
  checkpoint_hash CHAR(66)        NOT NULL,
  actor           CHAR(42)        NOT NULL,
  actor_did       VARCHAR(255)    NULL,
  location        VARCHAR(200)    NULL,
  country_code    CHAR(2)         NULL,
  notes           TEXT            NULL,
  visibility      ENUM('public','participants') NOT NULL DEFAULT 'participants',
  anchor_tx_hash  CHAR(66)        NULL,
  anchored        BOOLEAN       NOT NULL DEFAULT FALSE,
  anchor_error    TEXT            NULL,
  anchor_retries  SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  created_at      BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY product_checkpoints_sequence (product_id, sequence),
  KEY product_checkpoints_product (product_id),
  KEY product_checkpoints_anchor (anchored, anchor_retries)
) ${OPTS}`,
    ],
  },
  {
    id: 7,
    name: "notification_contact_verification",
    statements: [
      `CREATE TABLE IF NOT EXISTS notification_contact_verifications (
  wallet_address CHAR(42)        NOT NULL,
  channel        ENUM('email','sms') NOT NULL,
  destination    VARCHAR(255)    NOT NULL,
  code_hash      CHAR(64)        NOT NULL,
  expires_at     BIGINT UNSIGNED NOT NULL,
  attempts       TINYINT UNSIGNED NOT NULL DEFAULT 0,
  created_at     BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (wallet_address, channel, destination),
  KEY notification_contact_verification_expiry (expires_at)
) ${OPTS}`,
    ],
  },
  {
    id: 8,
    name: "notification_contract_address",
    statements: [
      // Keep notification links associated with the escrow contract that emitted the event.
      `ALTER TABLE in_app_notifications ADD COLUMN contract_address CHAR(42) NULL`,
    ],
  },
];

/** Run pending migrations. A MySQL named lock makes this safe if several instances boot at once. */
export async function migrate(pool: Pool): Promise<number[]> {
  const c = await pool.getConnection();
  const done: number[] = [];
  try {
    const [lockRows] = (await c.query("SELECT GET_LOCK('tradeescrow_migrate', 60) AS got")) as unknown as [Array<{ got: number }>];
    if (lockRows[0]?.got !== 1) throw new Error("Could not acquire the migration lock");

    await c.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
  id         INT UNSIGNED NOT NULL,
  name       VARCHAR(100) NOT NULL,
  applied_at TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id)
) ${OPTS}`);
    const applied = new Set((await rows<{ id: number }>(c, "SELECT id FROM schema_migrations")).map((r) => r.id));
    for (const m of MIGRATIONS) {
      if (applied.has(m.id)) continue;
      for (const s of m.statements) await c.query(s);
      await c.query("INSERT INTO schema_migrations (id, name) VALUES (?, ?)", [m.id, m.name]);
      done.push(m.id);
    }
  } finally {
    try { await c.query("SELECT RELEASE_LOCK('tradeescrow_migrate')"); } catch { /* connection may be gone */ }
    c.release();
  }
  return done;
}

/** The full schema as SQL text. Committed as backend/db/schema.sql and checked for drift by a test. */
export function renderSchema(): string {
  const body = MIGRATIONS.flatMap((m) => m.statements.map((s) => `${s};`)).join("\n\n");
  return `-- TradeEscrow MySQL schema (generated from src/migrations.ts: run \`npm run db:schema -w backend\`).\n-- MySQL 8.0+, InnoDB, utf8mb4.\n\n${body}\n`;
}
