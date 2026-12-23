import { describe, expect, it, vi } from "vitest";
import type { Pool } from "../src/db.js";
import { NotificationDeliveryWorker } from "../src/notification-delivery.js";

function fakePool(due: Array<Record<string, unknown>>) {
  const statements: Array<{ sql: string; params: unknown[] }> = [];
  const claimed = new Set<number>();
  const pool = {
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      statements.push({ sql, params });
      if (sql.includes("SELECT d.id")) return [due, []];
      if (sql.includes("SET status='sending'")) {
        const id = Number(params[1]);
        if (claimed.has(id)) return [{ affectedRows: 0, insertId: 0 }, []];
        claimed.add(id);
        return [{ affectedRows: 1, insertId: 0 }, []];
      }
      return [{ affectedRows: 1, insertId: 1 }, []];
    }),
  } as unknown as Pool;
  return { pool, statements };
}

const delivery = (overrides: Record<string, unknown> = {}) => ({
  id: 1, notification_id: 10, contact_id: 20, channel: "email", destination: "verified@example.com",
  title: "Escrow funded", message: "The escrow has been funded.", deal_id: `0x${"ab".repeat(32)}`, attempts: 0,
  ...overrides,
});

describe("notification delivery worker", () => {
  it("queues only verified, consented, enabled contacts and records successful provider acceptance", async () => {
    const { pool, statements } = fakePool([delivery()]);
    const send = vi.fn(async () => undefined);
    const worker = new NotificationDeliveryWorker(pool, { email: { send }, sms: null, push: null });
    expect(await worker.runOnce()).toBe(1);
    expect(send).toHaveBeenCalledWith("verified@example.com", "Escrow funded", expect.stringContaining("Deal:"));
    const insertSel = statements.find((s) => s.sql.includes("INSERT IGNORE INTO notification_deliveries"));
    expect(insertSel).toBeDefined();
    expect(insertSel!.sql).toContain("verified_at IS NOT NULL");
    expect(insertSel!.sql).toContain("consent_at IS NOT NULL");
    expect(insertSel!.sql).toContain("n.created_at >= c.created_at");
    const dueSel = statements.find((s) => s.sql.includes("SELECT d.id"));
    expect(dueSel!.sql).toContain("verified_at IS NOT NULL");
    expect(dueSel!.sql).toContain("consent_at IS NOT NULL");
    expect(statements.some((s) => s.sql.includes("SET status='sending'"))).toBe(true);
    expect(statements.at(-1)!.sql).toContain("status='sent'");
  });

  it("uses an atomic database claim so two workers do not send the same delivery", async () => {
    const { pool } = fakePool([delivery()]);
    const send = vi.fn(async () => undefined);
    const providers = { email: { send }, sms: null, push: null };
    const first = new NotificationDeliveryWorker(pool, providers);
    const second = new NotificationDeliveryWorker(pool, providers);
    await Promise.all([first.runOnce(), second.runOnce()]);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("backs off failed delivery and never exceeds five attempts", async () => {
    const { pool, statements } = fakePool([delivery({ channel: "sms", attempts: 4 })]);
    const worker = new NotificationDeliveryWorker(pool, { email: null, sms: null, push: null });
    expect(await worker.runOnce()).toBe(0);
    const update = statements.at(-1)!;
    expect(update.sql).toContain("status=?");
    expect(update.params[0]).toBe("failed");
    expect(update.params[1]).toBe(5);
  });
});
