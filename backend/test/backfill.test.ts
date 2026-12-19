import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { foundry } from "viem/chains";
import type { PublicClient } from "viem";
import { one, type Pool } from "../src/db.js";
import { backfillDeal } from "../src/backfill.js";
import {
  escrowArt,
  exporter,
  importer,
  arbiter,
  startChain,
  testConfig,
  createTestDb,
  type Chain,
  type accounts,
} from "./helpers.js";

type Account = (typeof accounts)[number];

let chain: Chain;
let db: Pool;
let tdb: Awaited<ReturnType<typeof createTestDb>>;

/** Open a fresh deal on-chain and return { hash, dealId }. The indexer is NOT synced. */
async function openFreshDeal(saltSuffix: string, amount = 1_000_000n) {
  const wallet = chain.wallet(exporter);
  const block = await chain.pub.getBlock();
  const deadline = Number(block.timestamp) + 7 * 86400;
  const salt = `0x${Buffer.from(saltSuffix).toString("hex").padEnd(64, "0")}`;

  const hash = await wallet.writeContract({
    address: chain.escrow,
    abi: escrowArt.abi,
    functionName: "openDeal",
    args: [importer.address, arbiter.address, amount, deadline, 3600, salt],
    account: exporter,
    chain: foundry,
  });
  await chain.pub.waitForTransactionReceipt({ hash });

  const dealId = (await chain.pub.readContract({
    address: chain.escrow,
    abi: escrowArt.abi,
    functionName: "computeDealId",
    args: [exporter.address, importer.address, arbiter.address, amount, deadline, 3600, salt],
  })) as `0x${string}`;

  return { hash, dealId };
}

beforeAll(async () => {
  chain = await startChain();
  tdb = await createTestDb();
  db = tdb.pool;
});

afterAll(async () => {
  await tdb?.drop();
  chain?.stop();
});

describe("backfillDeal", () => {
  it("valid event backfill indexes a DealOpened event into the deals table", async () => {
    const { hash, dealId: id } = await openFreshDeal("valid-backfill");

    // Deal must not be in DB before backfill (indexer not synced).
    const before = await one<{ id: string }>(db, "SELECT id FROM deals WHERE id = ?", [id]);
    expect(before).toBeUndefined();

    const result = await backfillDeal(db, chain.pub, chain.escrow, hash);

    expect(result.dealId).toBe(id.toLowerCase());
    expect(result.inserted).toBe(true);

    // Verify the deal row exists with correct data.
    const row = await one<{ id: string; status: string; amount: string; exporter: string; importer: string; arbiter: string }>(
      db,
      "SELECT id, status, amount, exporter, importer, arbiter FROM deals WHERE id = ?",
      [id],
    );
    expect(row!.id).toBe(id.toLowerCase());
    expect(row!.status).toBe("Unfunded");
    expect(row!.amount).toBe("1000000");
    expect(row!.exporter).toBe(exporter.address.toLowerCase());
    expect(row!.importer).toBe(importer.address.toLowerCase());
    expect(row!.arbiter).toBe(arbiter.address.toLowerCase());

    // Verify the event row exists.
    const event = await one<{ name: string; tx_hash: string; block_number: number }>(
      db,
      "SELECT name, tx_hash, block_number FROM events WHERE deal_id = ? AND name = 'DealOpened'",
      [id],
    );
    expect(event!.name).toBe("DealOpened");
    expect(event!.tx_hash).toBe(hash);
    expect(event!.block_number).toBeGreaterThan(0);
  });

  it("duplicate execution is idempotent (no duplicate deals or events)", async () => {
    const { hash, dealId: id } = await openFreshDeal("duplicate-exec");

    const first = await backfillDeal(db, chain.pub, chain.escrow, hash);
    expect(first.inserted).toBe(true);
    expect(first.dealId).toBe(id.toLowerCase());

    const second = await backfillDeal(db, chain.pub, chain.escrow, hash);
    expect(second.inserted).toBe(false);
    expect(second.dealId).toBe(id.toLowerCase());

    // Only one deal row should exist.
    const count = await one<{ n: string }>(db, "SELECT COUNT(*) AS n FROM deals WHERE id = ?", [id]);
    expect(Number(count!.n)).toBe(1);

    // Only one event row should exist.
    const eventCount = await one<{ n: string }>(
      db,
      "SELECT COUNT(*) AS n FROM events WHERE deal_id = ? AND name = 'DealOpened'",
      [id],
    );
    expect(Number(eventCount!.n)).toBe(1);
  });

  it("rejects a matching DealOpened log emitted by a different contract", async () => {
    const { hash } = await openFreshDeal("wrong-emitter");
    const receipt = await chain.pub.getTransactionReceipt({ hash });
    const wrongEmitter = `0x${"33".repeat(20)}`;
    const client = {
      getTransactionReceipt: async () => ({
        ...receipt,
        logs: receipt.logs.map((log) => ({ ...log, address: wrongEmitter as `0x${string}` })),
      }),
      getBlock: chain.pub.getBlock.bind(chain.pub),
    } as unknown as PublicClient;

    await expect(backfillDeal(db, client, chain.escrow, hash)).rejects.toThrow(
      /DealOpened event was emitted by .* not escrow contract/,
    );
  });

  it("rejects a receipt whose block hash is no longer canonical", async () => {
    const { hash } = await openFreshDeal("stale-receipt");
    const client = {
      getTransactionReceipt: chain.pub.getTransactionReceipt.bind(chain.pub),
      getBlock: async (args: Parameters<PublicClient["getBlock"]>[0]) => {
        const block = await chain.pub.getBlock(args as never);
        return { ...block, hash: `0x${"44".repeat(32)}` as `0x${string}` };
      },
    } as unknown as PublicClient;

    await expect(backfillDeal(db, client, chain.escrow, hash)).rejects.toThrow(
      /is no longer canonical/,
    );
  });

  it("invalid transaction hash throws", async () => {
    await expect(
      backfillDeal(db, chain.pub, chain.escrow, `0x${"11".repeat(32)}` as `0x${string}`),
    ).rejects.toThrow();
  });

  it("wrong contract address throws", async () => {
    const { hash } = await openFreshDeal("wrong-contract");
    const wrongEscrow = `0x${"22".repeat(40)}` as `0x${string}`;
    await expect(backfillDeal(db, chain.pub, wrongEscrow, hash)).rejects.toThrow(
      /targets .* not escrow contract/,
    );
  });

  it("missing DealOpened event throws (transaction to escrow without DealOpened)", async () => {
    // First open a deal (has DealOpened), then fund it (emits DealFunded, not DealOpened).
    const { hash: openHash, dealId: id } = await openFreshDeal("missing-event");
    await backfillDeal(db, chain.pub, chain.escrow, openHash); // index it first so fund works

    const importerWallet = chain.wallet(importer);
    const fundHash = await importerWallet.writeContract({
      address: chain.escrow,
      abi: escrowArt.abi,
      functionName: "fund",
      args: [id],
      account: importer,
      chain: foundry,
    });
    await chain.pub.waitForTransactionReceipt({ hash: fundHash });

    await expect(backfillDeal(db, chain.pub, chain.escrow, fundHash)).rejects.toThrow(
      /No DealOpened event/,
    );
  });

  it("subsequent normal indexer processing is compatible (no duplicates)", async () => {
    const { hash, dealId: id } = await openFreshDeal("indexer-compat");

    // Backfill first.
    const result = await backfillDeal(db, chain.pub, chain.escrow, hash);
    expect(result.inserted).toBe(true);

    // Now run the normal indexer syncOnce. It should skip the already-indexed
    // DealOpened event (INSERT IGNORE) and not create duplicates.
    const { Indexer } = await import("../src/indexer.js");
    const indexer = new Indexer(db, chain.pub, {
      escrow: chain.escrow,
      startBlock: chain.startBlock,
      confirmations: 0,
      chunk: 100,
      reorgDepth: 5,
    });
    await indexer.syncOnce();

    // Deal row should still be exactly one.
    const count = await one<{ n: string }>(db, "SELECT COUNT(*) AS n FROM deals WHERE id = ?", [id]);
    expect(Number(count!.n)).toBe(1);

    // Event row should still be exactly one.
    const eventCount = await one<{ n: string }>(
      db,
      "SELECT COUNT(*) AS n FROM events WHERE deal_id = ? AND name = 'DealOpened'",
      [id],
    );
    expect(Number(eventCount!.n)).toBe(1);

    // Deal data should still be correct.
    const row = await one<{ status: string }>(db, "SELECT status FROM deals WHERE id = ?", [id]);
    expect(row!.status).toBe("Unfunded");
  });

  it("re-running backfill after indexer sync is still idempotent", async () => {
    const { hash, dealId: id } = await openFreshDeal("rerun-idempotent");

    await backfillDeal(db, chain.pub, chain.escrow, hash); // first run
    const second = await backfillDeal(db, chain.pub, chain.escrow, hash); // second run
    expect(second.inserted).toBe(false);
    expect(second.dealId).toBe(id.toLowerCase());
  });
});
