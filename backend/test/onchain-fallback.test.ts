import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { PublicClient } from "viem";
import { buildApp } from "../src/app.js";
import { Indexer } from "../src/indexer.js";
import { makeNotifier } from "../src/email.js";
import {
  Driver,
  exporter,
  importer,
  arbiter,
  stranger,
  startChain,
  testConfig,
  createTestDb,
  type Chain,
  type accounts,
} from "./helpers.js";

type Account = (typeof accounts)[number];

let chain: Chain;
let app: FastifyInstance;
let indexedDealId: `0x${string}`;
let onchainOnlyDealId: `0x${string}`;
let tdb: Awaited<ReturnType<typeof createTestDb>>;

function makeSignIn(instance: FastifyInstance) {
  async function nonce(): Promise<string> {
    return (await instance.inject({ method: "POST", url: "/api/auth/nonce" })).json().nonce;
  }
  async function signIn(who: Account, over: { nonce?: string; signWith?: Account } = {}) {
    const { createSiweMessage } = await import("viem/siwe");
    const message = createSiweMessage({
      address: who.address, chainId: 31337, domain: "localhost:3000",
      nonce: over.nonce ?? (await nonce()), uri: "http://localhost:3000", version: "1",
      statement: "Sign in to TradeEscrow", issuedAt: new Date(),
    });
    const signature = await (over.signWith ?? who).signMessage({ message });
    const res = await instance.inject({ method: "POST", url: "/api/auth/verify", payload: { message, signature } });
    const cookie = (res.cookies[0] ? `${res.cookies[0].name}=${res.cookies[0].value}` : "") as string;
    return { res, cookie };
  }
  return { nonce, signIn };
}

beforeAll(async () => {
  chain = await startChain();
  const d = new Driver(chain);
  tdb = await createTestDb();
  const db = tdb.pool;
  const indexer = new Indexer(db, chain.pub, { escrow: chain.escrow, startBlock: chain.startBlock, confirmations: 0, chunk: 100, reorgDepth: 5 });
  app = await buildApp({ cfg: testConfig(chain), db, client: chain.pub, indexer, emailNotifier: makeNotifier(db, null) });

  // One deal that WILL be indexed (in DB).
  indexedDealId = await d.open(1_000_00n);
  await indexer.syncOnce();

  // One deal that exists ONLY on-chain (not in DB).
  onchainOnlyDealId = await d.open(2_000_00n);
  // Deliberately do NOT sync the indexer for this deal.
});
afterAll(async () => { await app?.close(); chain?.stop(); await tdb?.drop(); });

const notes = { title: "Basmati rice", goods: "20 MT", invoiceRef: "INV-1", notes: "Port: Nhava Sheva" };

describe("GET /api/deals/:id on-chain fallback", () => {
  let signInMain: ReturnType<typeof makeSignIn>["signIn"];

  beforeAll(() => {
    const { signIn } = makeSignIn(app);
    signInMain = signIn;
  });

  it("deal exists in DB: existing behavior unchanged", async () => {
    const res = await app.inject({ url: `/api/deals/${indexedDealId}` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.deal.id).toBe(indexedDealId.toLowerCase());
    expect(body.deal.status).toBe("Unfunded");
    expect(body.deal.amount).toBe("100000");
    expect(body.onChainStatus).toBe("Unfunded");
    expect(body.inSync).toBe(true);
    expect(Array.isArray(body.timeline)).toBe(true);
  });

  it("deal missing in DB but exists on-chain: returns synthesized deal data", async () => {
    const res = await app.inject({ url: `/api/deals/${onchainOnlyDealId}` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.deal.id).toBe(onchainOnlyDealId.toLowerCase());
    expect(body.deal.status).toBe("Unfunded");
    expect(body.deal.amount).toBe("200000");
    expect(body.deal.exporter).toBe(exporter.address.toLowerCase());
    expect(body.deal.importer).toBe(importer.address.toLowerCase());
    expect(body.deal.arbiter).toBe(arbiter.address.toLowerCase());
    expect(body.deal.shippedAt).toBeNull();
    expect(body.deal.disputedAt).toBeNull();
    expect(body.deal.evidenceHash).toBeNull();
    expect(body.deal.settlement).toBeNull();
    expect(body.timeline).toEqual([]);
    expect(body.onChainStatus).toBe("Unfunded");
    expect(body.inSync).toBe(false);
  });

  it("deal missing both in DB and on-chain: returns 404", async () => {
    const none = `0x${"ab".repeat(32)}`;
    const res = await app.inject({ url: `/api/deals/${none}` });
    expect(res.statusCode).toBe(404);
    expect(res.json().error).toMatch(/not indexed/);
  });
});

describe("participantGuard on-chain fallback (private notes)", () => {
  let signInMain: ReturnType<typeof makeSignIn>["signIn"];

  beforeAll(() => {
    const { signIn } = makeSignIn(app);
    signInMain = signIn;
  });

  it("unauthenticated caller is rejected", async () => {
    expect((await app.inject({ url: `/api/deals/${onchainOnlyDealId}/meta` })).statusCode).toBe(401);
    expect((await app.inject({ method: "PUT", url: `/api/deals/${onchainOnlyDealId}/meta`, payload: notes })).statusCode).toBe(401);
  });

  it("unrelated wallet is rejected (403)", async () => {
    const { cookie } = await signInMain(stranger);
    expect((await app.inject({ url: `/api/deals/${onchainOnlyDealId}/meta`, headers: { cookie } })).statusCode).toBe(403);
    expect((await app.inject({ method: "PUT", url: `/api/deals/${onchainOnlyDealId}/meta`, headers: { cookie }, payload: notes })).statusCode).toBe(403);
  });

  it("authorized exporter can access and update notes without a DB deal row", async () => {
    const ex = await signInMain(exporter);
    const put = await app.inject({ method: "PUT", url: `/api/deals/${onchainOnlyDealId}/meta`, headers: { cookie: ex.cookie }, payload: notes });
    expect(put.statusCode).toBe(200);
    const got = await app.inject({ url: `/api/deals/${onchainOnlyDealId}/meta`, headers: { cookie: ex.cookie } });
    expect(got.statusCode).toBe(200);
    expect(got.json().meta).toMatchObject({ title: notes.title, goods: notes.goods, invoiceRef: notes.invoiceRef, notes: notes.notes, updatedBy: exporter.address.toLowerCase() });
  });

  it("authorized importer can access and update notes without a DB deal row", async () => {
    const im = await signInMain(importer);
    const put = await app.inject({ method: "PUT", url: `/api/deals/${onchainOnlyDealId}/meta`, headers: { cookie: im.cookie }, payload: { ...notes, title: "importer edit" } });
    expect(put.statusCode).toBe(200);
    const got = await app.inject({ url: `/api/deals/${onchainOnlyDealId}/meta`, headers: { cookie: im.cookie } });
    expect(got.statusCode).toBe(200);
    expect(got.json().meta.title).toBe("importer edit");
    expect(got.json().meta.updatedBy).toBe(importer.address.toLowerCase());
  });

  it("authorized arbiter can access notes without a DB deal row", async () => {
    const ar = await signInMain(arbiter);
    const got = await app.inject({ url: `/api/deals/${onchainOnlyDealId}/meta`, headers: { cookie: ar.cookie } });
    expect(got.statusCode).toBe(200);
    expect(got.json().meta).toBeDefined();
  });

  it("invalid deal id returns 400", async () => {
    const { cookie } = await signInMain(exporter);
    const res = await app.inject({ url: "/api/deals/not-a-deal-id/meta", headers: { cookie } });
    expect(res.statusCode).toBe(400);
  });
});

describe("on-chain read failure is a safe server error", () => {
  let flakyApp: FastifyInstance;

  function makeThrowingClient(c: Chain): PublicClient {
    return new Proxy(c.pub, {
      get(_target: PublicClient, prop: string | symbol) {
        const key = prop as string;
        if (key === "readContract") {
          return async () => { throw new Error("rpc down"); };
        }
        return (_target as unknown as Record<string, unknown>)[key];
      },
    }) as unknown as PublicClient;
  }

  beforeAll(async () => {
    const db = tdb.pool;
    flakyApp = await buildApp({
      cfg: testConfig(chain),
      db,
      client: makeThrowingClient(chain),
      indexer: new Indexer(db, chain.pub, { escrow: chain.escrow, startBlock: chain.startBlock, confirmations: 0, chunk: 100, reorgDepth: 5 }),
      emailNotifier: makeNotifier(db, null),
    });
  });
  afterAll(async () => { await flakyApp?.close(); });

  it("GET /api/deals/:id returns 502 when the chain is unreadable (no DB row)", async () => {
    const { signIn: signInFlaky } = makeSignIn(flakyApp!);
    const res = await flakyApp!.inject({ url: `/api/deals/${onchainOnlyDealId}` });
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toMatch(/Could not read the deal from the network/);
  });

  it("participantGuard returns 502, not an authorization bypass, when the chain is unreadable", async () => {
    const { signIn: signInFlaky } = makeSignIn(flakyApp!);
    const { cookie } = await signInFlaky(exporter);
    const res = await flakyApp!.inject({ method: "PUT", url: `/api/deals/${onchainOnlyDealId}/meta`, headers: { cookie }, payload: notes });
    expect(res.statusCode).toBe(502);
  });
});
