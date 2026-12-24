import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { exec, kvGet, kvSet, one, rows, tx, type Pool } from "../src/db.js";
import { MIGRATIONS, migrate, renderSchema } from "../src/migrations.js";
import { applyEvent, rebuildDeals, serializeDeal, type DealRow, type IndexedEvent } from "../src/deals.js";
import { issueNonce } from "../src/auth.js";
import { createTestDb } from "./helpers.js";

let tdb: Awaited<ReturnType<typeof createTestDb>>;
let db: Pool;
beforeAll(async () => { tdb = await createTestDb(); db = tdb.pool; });
afterAll(async () => { await tdb?.drop(); });

const ID = `0x${"ab".repeat(32)}`;
const A = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
const ev = (name: string, blockNumber: number, args: Record<string, string>, over: Partial<IndexedEvent> = {}): IndexedEvent => ({
  blockNumber, logIndex: 0, txHash: `0x${"11".repeat(32)}`, blockHash: `0x${"22".repeat(32)}`, blockTime: 1_700_000_000 + blockNumber,
  dealId: ID, name, args, ...over,
});
const OPEN = (amount: string) => ev("DealOpened", 1, {
  exporter: A(1), importer: A(2), arbiter: A(3), amount, exportDeadline: "1800000000", disputeWindow: "3600", feeBps: "100",
});

describe("MySQL schema and migrations", () => {
  it("is running on MySQL 8", async () => {
    const v = await one<{ v: string }>(db, "SELECT VERSION() AS v");
    expect(v!.v).toMatch(/^8\./);
  });

  it("created every table with the expected columns", async () => {
    const t = await rows<{ TABLE_NAME: string }>(db, "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() ORDER BY 1");
    expect(t.map((x) => x.TABLE_NAME)).toEqual([
      "deal_meta", "deals", "email_notifications", "events",
      "identity_role_credentials", "identity_role_review_events", "identity_subjects", "identity_wallets",
      "in_app_notifications",
      "kv", "nonces", "notification_contact_verifications", "notification_contacts", "notification_deliveries", "product_checkpoints", "products", "schema_migrations",
    ]);
    const amount = await one<{ COLUMN_TYPE: string }>(db, "SELECT COLUMN_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'deals' AND COLUMN_NAME = 'amount'");
    expect(amount!.COLUMN_TYPE).toMatch(/decimal\(30,0\)/i);
    const sourceColumns = await rows<{ TABLE_NAME: string; COLUMN_NAME: string }>(db, "SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND COLUMN_NAME = 'contract_address' ORDER BY TABLE_NAME");
    expect(sourceColumns).toEqual([
      { TABLE_NAME: "deals", COLUMN_NAME: "contract_address" },
      { TABLE_NAME: "events", COLUMN_NAME: "contract_address" },
      { TABLE_NAME: "in_app_notifications", COLUMN_NAME: "contract_address" },
    ]);
    const engines = await rows<{ ENGINE: string }>(db, "SELECT DISTINCT ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()");
    expect(engines.map((e) => e.ENGINE)).toEqual(["InnoDB"]);
  });

  it("migrations are idempotent and recorded", async () => {
    expect(await migrate(db)).toEqual([]); // nothing left to apply
    const applied = await rows<{ id: number; name: string }>(db, "SELECT id, name FROM schema_migrations ORDER BY id");
    expect(applied).toEqual(MIGRATIONS.map((m) => ({ id: m.id, name: m.name })));
  });

  it("concurrent migration runs on a fresh database are safe (named lock)", async () => {
    const fresh = await createTestDbRaw();
    try {
      const results = await Promise.all([migrate(fresh.pool), migrate(fresh.pool), migrate(fresh.pool)]);
      expect(results.flat()).toEqual(MIGRATIONS.map((m) => m.id)); // every migration applied exactly once across all callers
    } finally { await fresh.drop(); }
  });

  it("committed db/schema.sql matches migrations.ts (no drift)", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    expect(readFileSync(resolve(here, "../db/schema.sql"), "utf8")).toBe(renderSchema());
  });
});

// A second, empty database (createTestDb already migrates, so create one manually)
async function createTestDbRaw() {
  const mysql = (await import("mysql2/promise")).default;
  const { createPool, parseDatabaseUrl } = await import("../src/db.js");
  const base = (process.env.TEST_DATABASE_URL ?? "mysql://root:root@127.0.0.1:3306").replace(/\/$/, "");
  const name = `te_test_raw_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  const admin = await mysql.createConnection({ ...parseDatabaseUrl(base), allowPublicKeyRetrieval: true });
  await admin.query(`CREATE DATABASE \`${name}\``);
  const pool = createPool(`${base}/${name}`);
  return { pool, drop: async () => { await pool.end(); await admin.query(`DROP DATABASE \`${name}\``); await admin.end(); } };
}

describe("first login of a brand-new MySQL user (caching_sha2_password)", () => {
  it("works against localhost with no TLS (regression: this failed on a fresh docker-compose database)", async () => {
    const mysql = (await import("mysql2/promise")).default;
    const { createPool, parseDatabaseUrl } = await import("../src/db.js");
    const base = (process.env.TEST_DATABASE_URL ?? "mysql://root:root@127.0.0.1:3306").replace(/\/$/, "");
    const admin = await mysql.createConnection({ ...parseDatabaseUrl(base), allowPublicKeyRetrieval: true });
    const user = `fresh_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
    await admin.query(`CREATE USER '${user}'@'%' IDENTIFIED WITH caching_sha2_password BY 'pw-123'`);
    try {
      const host = parseDatabaseUrl(base);
      const pool = createPool(`mysql://${user}:pw-123@${host.host}:${host.port}`);
      expect((await rows<{ one: number }>(pool, "SELECT 1 AS one"))[0]!.one).toBe(1);
      await pool.end();
    } finally {
      await admin.query(`DROP USER '${user}'@'%'`);
      await admin.end();
    }
  });
});

describe("exact money storage", () => {
  it("stores and returns the largest possible uint96 amount without rounding", async () => {
    const max = ((1n << 96n) - 1n).toString(); // 79228162514264337593543950335
    await applyEvent(db, OPEN(max));
    const row = (await one<DealRow>(db, "SELECT * FROM deals WHERE id = ?", [ID]))!;
    expect(row.amount).toBe(max);
    expect(serializeDeal(row).amount).toBe(max);
    expect(BigInt(row.amount)).toBe((1n << 96n) - 1n);
  });

  it("sums are computed exactly by MySQL", async () => {
    const r = await one<{ s: string }>(db, "SELECT SUM(amount) AS s FROM deals");
    expect(r!.s).toBe(((1n << 96n) - 1n).toString());
  });
});

describe("event application", () => {
  it("walks a deal through its whole life and stores settlement as JSON", async () => {
    await exec(db, "DELETE FROM deals");
    await applyEvent(db, OPEN("100000"));
    await applyEvent(db, ev("DealFunded", 2, { amount: "100000" }));
    await applyEvent(db, ev("DealShipped", 3, { evidenceHash: `0x${"AB".repeat(32)}`, shippedAt: "1700000003" }));
    await applyEvent(db, ev("DealDisputed", 4, {}));
    await applyEvent(db, ev("DealResolved", 5, { importerBps: "3000", toImporter: "30000", toExporter: "69300", fee: "700", byTimeout: "false" }));
    const d = serializeDeal((await one<DealRow>(db, "SELECT * FROM deals WHERE id = ?", [ID]))!);
    expect(d).toMatchObject({ status: "Resolved", shippedAt: 1700000003, disputedAt: 1700000004, evidenceHash: `0x${"ab".repeat(32)}` });
    expect(d.settlement).toEqual({ importerBps: 3000, toImporter: "30000", toExporter: "69300", fee: "700", byTimeout: false });
    expect((await one<{ fee_paid: string }>(db, "SELECT fee_paid FROM deals WHERE id = ?", [ID]))!.fee_paid).toBe("700");
    const j = await one<{ b: number }>(db, "SELECT JSON_EXTRACT(settlement, '$.importerBps') AS b FROM deals WHERE id = ?", [ID]);
    expect(Number(j!.b)).toBe(3000);
  });

  it("stores the source contract on deals and their notifications", async () => {
    await exec(db, "DELETE FROM deals");
    await exec(db, "DELETE FROM in_app_notifications");
    const sourceAddress = A(99);
    await applyEvent(db, { ...OPEN("100000"), sourceAddress });
    const deal = await one<{ contract_address: string | null }>(db, "SELECT contract_address FROM deals WHERE id = ?", [ID]);
    const notification = await one<{ contract_address: string | null }>(db, "SELECT contract_address FROM in_app_notifications WHERE deal_id = ? LIMIT 1", [ID]);
    expect(deal?.contract_address).toBe(sourceAddress);
    expect(notification?.contract_address).toBe(sourceAddress);
  });

  it("rejects a status that is not in the ENUM (database-level guard)", async () => {
    await expect(exec(db, "UPDATE deals SET status = 'Banana' WHERE id = ?", [ID])).rejects.toThrow();
  });

  it("rebuildDeals re-derives a deal identically from stored events", async () => {
    await exec(db, "DELETE FROM events");
    const sourceAddress = A(98);
    const events: IndexedEvent[] = [
      { ...OPEN("100000"), sourceAddress }, ev("DealFunded", 2, { amount: "100000" }),
      ev("DealShipped", 3, { evidenceHash: `0x${"cd".repeat(32)}`, shippedAt: "1700000003" }),
      ev("DealReleased", 4, { toExporter: "99000", fee: "1000" }),
    ];
    for (const e of events) await exec(db, "INSERT INTO events (block_number, log_index, tx_hash, block_hash, block_time, deal_id, name, args, contract_address) VALUES (?,?,?,?,?,?,?,?,?)", [e.blockNumber, e.logIndex, e.txHash, e.blockHash, e.blockTime, e.dealId, e.name, JSON.stringify(e.args), e.sourceAddress ?? null]);
    await rebuildDeals(db, [ID]);
    const d = serializeDeal((await one<DealRow>(db, "SELECT * FROM deals WHERE id = ?", [ID]))!);
    expect(d).toMatchObject({ status: "Released", amount: "100000", contractAddress: sourceAddress });
    expect(d.settlement).toEqual({ toExporter: "99000", fee: "1000" });
  });

  it("a duplicate event (same block + log index) is ignored, not applied twice", async () => {
    const e = ev("DealFunded", 2, { amount: "100000" });
    const r = await exec(db, "INSERT IGNORE INTO events (block_number, log_index, tx_hash, block_hash, block_time, deal_id, name, args) VALUES (?,?,?,?,?,?,?,?)", [e.blockNumber, e.logIndex, e.txHash, e.blockHash, e.blockTime, e.dealId, e.name, JSON.stringify(e.args)]);
    expect(r.affectedRows).toBe(0);
  });
});

describe("transactions", () => {
  it("roll back every statement when one fails", async () => {
    await kvSet(db, "t", "before");
    await expect(tx(db, async (c) => {
      await kvSet(c, "t", "during");
      await exec(c, "INSERT INTO deals (id) VALUES ('missing-required-columns')");
    })).rejects.toThrow();
    expect(await kvGet(db, "t")).toBe("before");
  });

  it("commit makes all statements visible together", async () => {
    await tx(db, async (c) => { await kvSet(c, "a", "1"); await kvSet(c, "b", "2"); });
    expect([await kvGet(db, "a"), await kvGet(db, "b")]).toEqual(["1", "2"]);
  });
});

describe("sign-in nonces", () => {
  it("are unique, expire, and old ones are purged", async () => {
    const a = await issueNonce(db, 1000), b = await issueNonce(db, 1000);
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    await issueNonce(db, 1000 + 601);
    const left = await rows(db, "SELECT nonce FROM nonces WHERE expires_at < ?", [1000 + 601]);
    expect(left).toHaveLength(0);
  });
});

describe("SQL injection resistance", () => {
  it("treats hostile text as data everywhere values are bound", async () => {
    const evil = "x'; DROP TABLE deals; --";
    await kvSet(db, "evil", evil);
    expect(await kvGet(db, "evil")).toBe(evil);
    const none = await rows(db, "SELECT * FROM deals WHERE exporter = ?", [evil]);
    expect(none).toEqual([]);
    expect((await rows(db, "SELECT COUNT(*) AS n FROM deals"))[0]).toBeDefined();
  });
});
