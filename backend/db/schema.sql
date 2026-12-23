-- TradeEscrow MySQL schema (generated from src/migrations.ts: run `npm run db:schema -w backend`).
-- MySQL 8.0+, InnoDB, utf8mb4.

CREATE TABLE IF NOT EXISTS kv (
  k VARCHAR(64) NOT NULL,
  v TEXT NOT NULL,
  PRIMARY KEY (k)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS events (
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS deals (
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS nonces (
  nonce      CHAR(32)        NOT NULL,
  expires_at BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (nonce),
  KEY nonces_expiry (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS deal_meta (
  deal_id     CHAR(66)        NOT NULL,
  title       VARCHAR(120)    NULL,
  goods       TEXT            NULL,
  invoice_ref VARCHAR(80)     NULL,
  notes       TEXT            NULL,
  updated_by  CHAR(42)        NOT NULL,
  updated_at  BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (deal_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS email_notifications (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  deal_id     CHAR(66)        NOT NULL,
  event       VARCHAR(40)     NOT NULL,
  recipient   VARCHAR(255)    NOT NULL,
  sent_at     BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  KEY email_notifications_deal_event (deal_id, event)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS identity_subjects (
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS identity_wallets (
  wallet_address  CHAR(42)        NOT NULL,
  identity_id     BIGINT UNSIGNED NOT NULL,
  linked_at       BIGINT UNSIGNED NOT NULL,
  verified_at     BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (wallet_address),
  KEY identity_wallets_identity (identity_id),
  CONSTRAINT identity_wallets_identity_fk FOREIGN KEY (identity_id)
    REFERENCES identity_subjects (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS identity_role_credentials (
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS identity_role_review_events (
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
