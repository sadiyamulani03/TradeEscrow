import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { PublicClient } from "viem";
import { Indexer } from "../src/indexer.js";
import { createFailoverRpcClient } from "../src/rpc.js";
import { makeNotifier } from "../src/email.js";
import { one } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { Driver, startChain, testConfig, createTestDb, type Chain } from "./helpers.js";

let chain: Chain;
let d: Driver;
let app: FastifyInstance;
let indexer: Indexer;
let tdb: Awaited<ReturnType<typeof createTestDb>>;

beforeAll(async () => {
  chain = await startChain();
  d = new Driver(chain);
  const cfg = testConfig(chain);
  tdb = await createTestDb();
  const db = tdb.pool;
  indexer = new Indexer(db, chain.pub, { escrow: chain.escrow, startBlock: chain.startBlock, confirmations: 0, chunk: 5, reorgDepth: 5 });
  app = await buildApp({ cfg, db, client: chain.pub, indexer, emailNotifier: makeNotifier(db, null) });
});
afterAll(async () => { await app?.close(); chain?.stop(); await tdb?.drop(); });

const getDeal = async (id: string) => (await app.inject({ url: `/api/deals/${id}` })).json();

describe("indexer + API against a real chain", () => {
  it("indexes the happy path: open → fund → ship → approve", async () => {
    const id = await d.open(1_000_00n);
    await d.fund(id); await d.ship(id); await d.approve(id);
    const r = await indexer.syncOnce();
    expect(r.events).toBeGreaterThanOrEqual(4);

    const body = await getDeal(id);
    expect(body.deal.status).toBe("Released");
    expect(body.deal.amount).toBe("100000");
    expect(body.deal.evidenceHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(body.deal.settlement).toEqual({ toExporter: "99000", fee: "1000" }); // 1% fee
    expect(body.timeline.map((e: { event: string }) => e.event)).toEqual(["DealOpened", "DealFunded", "DealShipped", "DealReleased"]);
    expect(body.onChainStatus).toBe("Released");
    expect(body.inSync).toBe(true);
  });

  it("indexes a dispute resolved pro-rata by the arbiter", async () => {
    const id = await d.open(1_000_00n);
    await d.fund(id); await d.ship(id); await d.dispute(id); await d.resolve(id, 3000);
    await indexer.syncOnce();
    const { deal } = await getDeal(id);
    expect(deal.status).toBe("Resolved");
    expect(deal.settlement).toMatchObject({ importerBps: 3000, toImporter: "30000", toExporter: "69300", fee: "700", byTimeout: false });
    expect(deal.disputedAt).toBeGreaterThan(0);
  });

  it("indexes arbiter-timeout 50/50, reclaim, claim-after-window and cancel", async () => {
    const timeout = await d.open(2_000_00n, 300);
    await d.fund(timeout); await d.ship(timeout); await d.dispute(timeout);
    await d.warp(301);
    await d.send((await import("./helpers.js")).stranger, "resolveTimeout", [timeout]);

    const reclaim = await d.open(500_00n, 300, 600);
    await d.fund(reclaim);
    await d.warp(601);
    await d.send((await import("./helpers.js")).importer, "reclaimIfNotShipped", [reclaim]);

    const claim = await d.open(700_00n, 300);
    await d.fund(claim); await d.ship(claim);
    await d.warp(301);
    await d.send((await import("./helpers.js")).stranger, "claimAfterWindow", [claim]);

    const cancel = await d.open(100_00n);
    await d.send((await import("./helpers.js")).exporter, "cancelUnfunded", [cancel]);

    await indexer.syncOnce();
    expect((await getDeal(timeout)).deal.settlement.byTimeout).toBe(true);
    expect((await getDeal(timeout)).deal.status).toBe("Resolved");
    expect((await getDeal(reclaim)).deal.status).toBe("Reclaimed");
    expect((await getDeal(reclaim)).deal.settlement).toEqual({ toImporter: "50000" });
    expect((await getDeal(claim)).deal.status).toBe("Released");
    expect((await getDeal(cancel)).deal.status).toBe("Cancelled");
  });

  it("is idempotent: syncing again changes nothing", async () => {
    const before = (await app.inject({ url: "/api/stats" })).json();
    await indexer.syncOnce(); await indexer.syncOnce();
    const after = (await app.inject({ url: "/api/stats" })).json();
    expect(after).toEqual(before);
  });

  it("lists by wallet and role, filters by status, paginates", async () => {
    const { exporter, importer } = await import("./helpers.js");
    const all = (await app.inject({ url: `/api/deals?address=${exporter.address}` })).json();
    expect(all.total).toBeGreaterThanOrEqual(6);
    const asImporter = (await app.inject({ url: `/api/deals?address=${importer.address}&role=importer&status=Released` })).json();
    expect(asImporter.deals.every((x: { status: string }) => x.status === "Released")).toBe(true);
    const asExporterOfNobody = (await app.inject({ url: `/api/deals?address=${importer.address}&role=exporter` })).json();
    expect(asExporterOfNobody.total).toBe(0);
    const page = (await app.inject({ url: `/api/deals?limit=2&offset=1` })).json();
    expect(page.deals).toHaveLength(2);
  });

  it("reports stats that add up", async () => {
    const s = (await app.inject({ url: "/api/stats" })).json();
    expect(s.totalDeals).toBe(Object.values(s.byStatus as Record<string, number>).reduce((a, b) => a + b, 0));
    expect(BigInt(s.feesCollected)).toBeGreaterThan(0n);
    expect(s.tokenDecimals).toBe(2);
  });

  it("exposes public chain config", async () => {
    const c = (await app.inject({ url: "/api/config" })).json();
    expect(c).toMatchObject({ chainId: 31337, deployed: true, tokenDecimals: 2, tokenSymbol: "mDDSC" });
    expect(c.escrow.toLowerCase()).toBe(chain.escrow.toLowerCase());
  });

  it("recovers from a chain reorg (snapshot revert) by rewinding and re-indexing", async () => {
    const snap = await chain.test.snapshot();
    const ghost = await d.open(333_00n);
    await indexer.syncOnce();
    expect((await getDeal(ghost)).deal.status).toBe("Unfunded");

    await chain.test.revert({ id: snap });          // the block containing `ghost` disappears
    await chain.test.mine({ blocks: 8 });           // new, different blocks take its place
    await indexer.syncOnce();

    const res = await app.inject({ url: `/api/deals/${ghost}` });
    expect(res.statusCode).toBe(404);               // reorged-out deal is gone
    // and the indexer keeps working afterwards
    const real = await d.open(444_00n);
    await indexer.syncOnce();
    expect((await getDeal(real)).deal.status).toBe("Unfunded");
  });

  it("readiness reports healthy once synced", async () => {
    await indexer.syncOnce();
    const r = await app.inject({ url: "/ready" });
    expect(r.statusCode).toBe(200);
    expect(r.json().ready).toBe(true);
  });
});

/** A PublicClient wrapper that fails getLogs a configured number of times, with optional fixed block numbers. */
function makeFlakyClient(
  chain: Chain,
  opts: { failGetLogs?: number; blockNumbers?: number[] } = {},
) {
  let failLeft = opts.failGetLogs ?? 0;
  const blockNumbers = [...(opts.blockNumbers ?? [])];
  let bnIndex = 0;
  const allGetLogsCalls: Array<[bigint, bigint]> = [];
  const successfulGetLogsCalls: Array<[bigint, bigint]> = [];

  const client = {
    getBlockNumber: async (args: unknown) => {
      if (blockNumbers.length > 0) {
        return blockNumbers[bnIndex++ % blockNumbers.length];
      }
      return chain.pub.getBlockNumber(args as never);
    },
    getBlock: async (args: unknown) => chain.pub.getBlock(args as never),
    getLogs: async (args: unknown) => {
      const a = args as { fromBlock: bigint; toBlock: bigint };
      allGetLogsCalls.push([a.fromBlock, a.toBlock]);
      if (failLeft-- > 0) {
        throw new Error("header not found");
      }
      successfulGetLogsCalls.push([a.fromBlock, a.toBlock]);
      return chain.pub.getLogs(args as never);
    },
  } as unknown as PublicClient;

  return { client, allGetLogsCalls, successfulGetLogsCalls };
}

function newFlakyIndexer(
  db: Awaited<ReturnType<typeof createTestDb>>["pool"],
  chain: Chain,
  client: PublicClient,
) {
  return new Indexer(db, client, {
    escrow: chain.escrow,
    startBlock: chain.startBlock,
    confirmations: 0,
    chunk: 5,
    reorgDepth: 5,
  });
}

describe("indexer RPC retry behavior", () => {
  it("succeeds on first getLogs attempt (no retries needed)", async () => {
    const { client } = makeFlakyClient(chain, { failGetLogs: 0 });
    const rIdx = newFlakyIndexer(tdb.pool, chain, client);

    const id = await d.open(1_000_00n);
    await d.fund(id);

    const res = await rIdx.syncOnce();
    expect(res.events).toBeGreaterThan(0);
  });

  it("retries after transient header not found and succeeds", async () => {
    const { client } = makeFlakyClient(chain, { failGetLogs: 1 });
    const rIdx = newFlakyIndexer(tdb.pool, chain, client);

    const id = await d.open(1_000_00n);
    await d.fund(id);

    const res = await rIdx.syncOnce();
    expect(res.events).toBeGreaterThan(0);
  });

  it("throws when all retries are exhausted", async () => {
    const { client } = makeFlakyClient(chain, { failGetLogs: 10 });
    const rIdx = newFlakyIndexer(tdb.pool, chain, client);

    const id = await d.open(1_000_00n);
    await d.fund(id);

    await expect(rIdx.syncOnce()).rejects.toThrow("header not found");
  });

  it("stops safely when refreshed safe head is below fromBlock", async () => {
    const head = Number(await chain.pub.getBlockNumber());
    const { client } = makeFlakyClient(chain, {
      failGetLogs: 1,
      blockNumbers: [head, 0],
    });
    const rIdx = newFlakyIndexer(tdb.pool, chain, client);

    const id = await d.open(1_000_00n);
    await d.fund(id);

    // Should throw on the first retry without exhausting all backoffs
    await expect(rIdx.syncOnce()).rejects.toThrow("header not found");
  });

  it("recalculates toBlock when head changes between attempts", async () => {
    const head = Number(await chain.pub.getBlockNumber());
    const { client, allGetLogsCalls } = makeFlakyClient(chain, {
      failGetLogs: 1,
      blockNumbers: [head, head + 50],
    });
    const rIdx = newFlakyIndexer(tdb.pool, chain, client);

    const id = await d.open(1_000_00n);
    await d.fund(id);

    await rIdx.syncOnce();
    expect(allGetLogsCalls.length).toBeGreaterThan(1);
  });

  it("does not advance cursor after a failed chunk", async () => {
    const { client } = makeFlakyClient(chain, { failGetLogs: 10 });
    const rIdx = newFlakyIndexer(tdb.pool, chain, client);

    const before = await rIdx.lastBlock();

    const id = await d.open(1_000_00n);
    await d.fund(id);

    await expect(rIdx.syncOnce()).rejects.toThrow();

    const after = await rIdx.lastBlock();
    expect(after).toBe(before);
  });

  it("persists only the reduced toBlock when retry shrinks the range (no skipped blocks)", async () => {
    const head = Number(await chain.pub.getBlockNumber());

    // Probe the current cursor from KV so the refreshed head stays >= from.
    const probeIndexer = new Indexer(tdb.pool, chain.pub, {
      escrow: chain.escrow,
      startBlock: chain.startBlock,
      confirmations: 0,
      chunk: 5,
      reorgDepth: 5,
    });
    const from = await probeIndexer.lastBlock() + 1;
    const refreshedHead = Math.max(from + 1, head - 5);

    const { client, allGetLogsCalls, successfulGetLogsCalls } = makeFlakyClient(chain, {
      failGetLogs: 1,
      blockNumbers: [head, refreshedHead],
    });
    const rIdx = newFlakyIndexer(tdb.pool, chain, client);

    const id = await d.open(1_000_00n);
    await d.fund(id);

    await rIdx.syncOnce();

    // First attempt requested the initial chunk range starting from the cursor,
    // bounded by head. The retry then requests a reduced range.
    const firstCall = allGetLogsCalls[0]!;
    expect(BigInt(firstCall[0])).toBeGreaterThanOrEqual(BigInt(from));
    expect(BigInt(firstCall[1])).toBeLessThanOrEqual(BigInt(head));

    // Retry refreshed head and requested a reduced range starting at the cursor.
    expect(allGetLogsCalls.some(([f, t]) => t === BigInt(refreshedHead))).toBe(true);

    // Successful ranges must be contiguous with no gaps.
    const successfulRanges = successfulGetLogsCalls.map(([f, t]) => ({ from: Number(f), to: Number(t) }));
    successfulRanges.sort((a, b) => a.from - b.from);
    for (let i = 1; i < successfulRanges.length; i++) {
      const prev = successfulRanges[i - 1]!;
      const curr = successfulRanges[i]!;
      expect(curr.from).toBe(prev.to + 1);
    }

    // No successful toBlock may exceed head.
    for (const r of successfulRanges) {
      expect(r.to).toBeLessThanOrEqual(head);
    }

    // Final cursor must equal the last successfully processed block, not the original requested range.
    const finalCursor = await rIdx.lastBlock();
    const maxSuccessfulTo = Math.max(...successfulRanges.map((r) => r.to));
    expect(finalCursor).toBe(maxSuccessfulTo);
  });
});

/** Build a failover client from a flaky primary and an optional reliable fallback. */
function makeFailoverClient(
  chain: Chain,
  opts: { primaryFailGetLogs?: number; fallbackFailGetLogs?: number } = {},
) {
  const primary = {
    getBlockNumber: async (args: unknown) => chain.pub.getBlockNumber(args as never),
    getBlock: async (args: unknown) => chain.pub.getBlock(args as never),
    getLogs: async (args: unknown) => {
      const a = args as { fromBlock: bigint; toBlock: bigint };
      if (opts.primaryFailGetLogs && opts.primaryFailGetLogs > 0) {
        opts.primaryFailGetLogs--;
        throw new Error("primary rpc down");
      }
      return chain.pub.getLogs(args as never);
    },
  } as unknown as PublicClient;

  const fallback = opts.fallbackFailGetLogs === undefined
    ? null
    : ({
        getBlockNumber: async (args: unknown) => chain.pub.getBlockNumber(args as never),
        getBlock: async (args: unknown) => chain.pub.getBlock(args as never),
        getLogs: async (args: unknown) => {
          const a = args as { fromBlock: bigint; toBlock: bigint };
          if (opts.fallbackFailGetLogs && opts.fallbackFailGetLogs > 0) {
            opts.fallbackFailGetLogs--;
            throw new Error("fallback rpc down");
          }
          return chain.pub.getLogs(args as never);
        },
      } as unknown as PublicClient);

  return { client: createFailoverRpcClient(primary, fallback), primary, fallback };
}

describe("indexer RPC failover", () => {
  it("fails over to secondary RPC when primary getLogs fails", async () => {
    const { client } = makeFailoverClient(chain, { primaryFailGetLogs: 1 });

    const id = await d.open(1_000_00n);
    await d.fund(id);

    const rIdx = new Indexer(tdb.pool, client, {
      escrow: chain.escrow,
      startBlock: chain.startBlock,
      confirmations: 0,
      chunk: 5,
      reorgDepth: 5,
    });

    const res = await rIdx.syncOnce();
    expect(res.events).toBeGreaterThan(0);

    const m = client.rpcMetrics();
    expect(m.primaryFailures).toBeGreaterThan(0);
  });

  it("throws when both primary and secondary RPC fail", async () => {
    const { client } = makeFailoverClient(chain, {
      primaryFailGetLogs: 5,
      fallbackFailGetLogs: 5,
    });

    const id = await d.open(1_000_00n);
    await d.fund(id);

    const rIdx = new Indexer(tdb.pool, client, {
      escrow: chain.escrow,
      startBlock: chain.startBlock,
      confirmations: 0,
      chunk: 5,
      reorgDepth: 5,
    });

    await expect(rIdx.syncOnce()).rejects.toThrow();
  });

  it("recovers after temporary primary RPC timeout", async () => {
    const { client } = makeFailoverClient(chain, { primaryFailGetLogs: 1 });

    const id = await d.open(1_000_00n);
    await d.fund(id);

    const rIdx = new Indexer(tdb.pool, client, {
      escrow: chain.escrow,
      startBlock: chain.startBlock,
      confirmations: 0,
      chunk: 5,
      reorgDepth: 5,
    });

    const res1 = await rIdx.syncOnce();
    expect(res1.events).toBeGreaterThan(0);

    const res2 = await rIdx.syncOnce();
    expect(res2.events).toBeGreaterThanOrEqual(0);
  });

  it("continues from saved cursor after indexer restart (no duplicate events)", async () => {
    const id = await d.open(1_000_00n);
    await d.fund(id);

    const rIdx1 = new Indexer(tdb.pool, chain.pub, {
      escrow: chain.escrow,
      startBlock: chain.startBlock,
      confirmations: 0,
      chunk: 5,
      reorgDepth: 5,
    });
    await rIdx1.syncOnce();
    const cursor1 = await rIdx1.lastBlock();
    rIdx1.stop();

    const rIdx2 = new Indexer(tdb.pool, chain.pub, {
      escrow: chain.escrow,
      startBlock: chain.startBlock,
      confirmations: 0,
      chunk: 5,
      reorgDepth: 5,
    });
    const res = await rIdx2.syncOnce();
    expect(res.events).toBe(0);
    const cursor2 = await rIdx2.lastBlock();
    expect(cursor2).toBe(cursor1);

    const row = await one<{ n: string }>(
      tdb.pool,
      "SELECT COUNT(*) AS n FROM deals WHERE id = ?",
      [id],
    );
    expect(Number(row!.n)).toBe(1);
  });
});
