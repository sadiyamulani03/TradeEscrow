# Database (MySQL 8)

MySQL 8.0+ with InnoDB and utf8mb4 is the only database. The API uses the `mysql2` driver with placeholder-bound queries and a small append-only migration runner (`backend/src/migrations.ts`). The full schema is in [`backend/db/schema.sql`](../backend/db/schema.sql); a test fails if that file drifts from the migrations.

## What is stored, and what is not
- **Derived from the chain** (`events`, `deals`, `kv`): rebuildable. Empty these tables and the indexer reconstructs everything from the contract's logs.
- **Off-chain data** (`deal_meta`, `nonces`): private deal notes and short-lived sign-in nonces. These are the only data that exists nowhere else, so back them up.
- **Funds are never in the database.** The database cannot move or release money. It cannot even express a payment.

```mermaid
erDiagram
  events {
    bigint block_number PK
    int log_index PK
    char66 tx_hash
    char66 block_hash
    bigint block_time
    char66 deal_id FK
    varchar name
    json args
  }
  deals {
    char66 id PK
    char42 exporter
    char42 importer
    char42 arbiter
    decimal30_0 amount
    enum status
    json settlement
    decimal30_0 fee_paid
    bigint opened_block
  }
  deal_meta {
    char66 deal_id PK
    varchar title
    text goods
    varchar invoice_ref
    text notes
    char42 updated_by
  }
  nonces {
    char32 nonce PK
    bigint expires_at
  }
  kv {
    varchar k PK
    text v
  }
  events }o--|| deals : "deal_id (derives)"
  deal_meta |o--o| deals : "deal_id (no FK, see below)"
```

| Table | Purpose |
|---|---|
| `events` | Every contract event, keyed by `(block_number, log_index)`. `INSERT IGNORE` makes re-indexing idempotent. `args` is a MySQL `JSON` column. |
| `deals` | One row per deal, derived by replaying `events`. `status` is an `ENUM`, so the database itself rejects an invalid state. |
| `kv` | Indexer cursor: `last_block` and `last_hash` (used to detect chain reorgs). |
| `nonces` | Single-use sign-in nonces with a 10-minute expiry. Consumed with an atomic `DELETE` (only one concurrent request can win). |
| `deal_meta` | Private notes, visible only to a deal's exporter, importer and arbiter. |
| `schema_migrations` | Which migrations have been applied. |

## Design decisions
- **Amounts are `DECIMAL(30,0)`**, not floats or `BIGINT`. A token amount is a `uint96` (up to about 7.9e28), which overflows `BIGINT`. `DECIMAL` is exact, MySQL sums it exactly, and the driver returns it as a string so JavaScript never rounds it. A test stores and reads back the largest possible `uint96`.
- **No foreign key from `deal_meta` to `deals`.** On a chain reorg the indexer deletes and re-creates affected deal rows; a cascading key would erase private notes. The cost is that notes for a deal that was reorged away stay as harmless orphans.
- **Migrations are append-only and lock-guarded.** A MySQL named lock (`GET_LOCK`) lets several instances boot at once. Note that MySQL commits DDL implicitly, so each statement is `IF NOT EXISTS` and a half-applied migration is safe to re-run.
- **Indexer writes are transactional.** Each block range's events, the derived deal changes and the cursor commit together, or not at all.
- **Timestamps are unix seconds** (`BIGINT UNSIGNED`) copied from block timestamps, so the database holds chain time, not server time.

## Changing the schema
Add a new entry to `MIGRATIONS` (never edit a shipped one), run `npm run db:schema -w backend` to refresh `backend/db/schema.sql`, and commit both.

## Operating it
- Back up with `mysqldump` (the notes are the part you can't rebuild).
- Use a database user with rights on this one database only.
- Managed hosts that require TLS need `DATABASE_SSL=true`.
