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
