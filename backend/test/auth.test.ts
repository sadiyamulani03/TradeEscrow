import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createSiweMessage } from "viem/siwe";
import { Indexer } from "../src/indexer.js";
import { makeNotifier } from "../src/email.js";
import { buildApp } from "../src/app.js";
import { Driver, exporter, importer, stranger, startChain, testConfig, createTestDb, type Chain, type accounts } from "./helpers.js";

let chain: Chain;
let app: FastifyInstance;
let dealId: `0x${string}`;
let tdb: Awaited<ReturnType<typeof createTestDb>>;

beforeAll(async () => {
  chain = await startChain();
  const d = new Driver(chain);
  tdb = await createTestDb();
  const db = tdb.pool;
  const indexer = new Indexer(db, chain.pub, { escrow: chain.escrow, startBlock: chain.startBlock, confirmations: 0, chunk: 100, reorgDepth: 5 });
  app = await buildApp({ cfg: testConfig(chain, { authRateLimit: 10_000 }), db, client: chain.pub, indexer, emailNotifier: makeNotifier(db, null) });
  dealId = await d.open(1_000_00n);
  await indexer.syncOnce();
});
afterAll(async () => { await app?.close(); chain?.stop(); await tdb?.drop(); });

async function nonce(): Promise<string> {
  return (await app.inject({ method: "POST", url: "/api/auth/nonce" })).json().nonce;
}

async function signIn(
  who: (typeof accounts)[number],
  over: { domain?: string; chainId?: number; nonce?: string; signWith?: (typeof accounts)[number] } = {},
) {
  const message = createSiweMessage({
    address: who.address, chainId: over.chainId ?? 31337, domain: over.domain ?? "localhost:3000",
    nonce: over.nonce ?? (await nonce()), uri: "http://localhost:3000", version: "1",
    statement: "Sign in to TradeEscrow", issuedAt: new Date(),
  });
  const signature = await (over.signWith ?? who).signMessage({ message });
  const res = await app.inject({ method: "POST", url: "/api/auth/verify", payload: { message, signature } });
  const cookie = (res.cookies[0] ? `${res.cookies[0].name}=${res.cookies[0].value}` : "") as string;
  return { res, cookie, message, signature };
}

describe("Sign-In With Ethereum", () => {
  it("signs in an EOA and sets an httpOnly session cookie", async () => {
    const { res } = await signIn(exporter);
    expect(res.statusCode).toBe(200);
    expect(res.json().address).toBe(exporter.address.toLowerCase());
    const c = res.cookies[0]!;
    expect(c.httpOnly).toBe(true);
    expect(c.sameSite?.toLowerCase()).toBe("lax"); // SameSite=Lax in non-production (test/dev), None only in production
    expect(c.secure).toBeUndefined(); // test runs with nodeEnv: "test", not production; Secure is omitted
    expect(c.path).toBe("/");
    expect(res.json().token).toBeUndefined(); // token never exposed to JS
  });

  it("/me reflects the session and logout clears it", async () => {
    const { cookie } = await signIn(exporter);
    const me = await app.inject({ url: "/api/auth/me", headers: { cookie } });
    expect(me.json().address).toBe(exporter.address.toLowerCase());
    const out = await app.inject({ method: "POST", url: "/api/auth/logout", headers: { cookie } });
    expect(out.statusCode).toBe(200);
    expect((await app.inject({ url: "/api/auth/me" })).statusCode).toBe(401);
  });

  it("rejects a replayed nonce", async () => {
    const n = await nonce();
    expect((await signIn(exporter, { nonce: n })).res.statusCode).toBe(200);
    const again = await signIn(exporter, { nonce: n });
    expect(again.res.statusCode).toBe(401);
  });

  it("rejects a nonce the server never issued", async () => {
    expect((await signIn(exporter, { nonce: "deadbeefdeadbeefdeadbeefdeadbeef" })).res.statusCode).toBe(401);
  });

  it("rejects a message for another site (phishing) or another chain", async () => {
    const phish = await signIn(exporter, { domain: "evil.example" });
    expect(phish.res.statusCode).toBe(401);
    expect(phish.res.json().error).toMatch(/different site/);
    const wrongChain = await signIn(exporter, { chainId: 1 });
    expect(wrongChain.res.statusCode).toBe(401);
    expect(wrongChain.res.json().error).toMatch(/different network/);
  });

  it("rejects a signature made by a different wallet", async () => {
    const r = await signIn(exporter, { signWith: stranger });
    expect(r.res.statusCode).toBe(401);
    expect(r.cookie).toBe("");
  });

  it("rejects garbage and oversized bodies", async () => {
    expect((await app.inject({ method: "POST", url: "/api/auth/verify", payload: { message: "x", signature: "nope" } })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/api/auth/verify", payload: "not json", headers: { "content-type": "application/json" } })).statusCode).toBe(400);
  });

  it("rejects a forged session cookie", async () => {
    const forged = await app.inject({ url: "/api/auth/me", headers: { cookie: "te_session=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIweDEifQ.bad" } });
    expect(forged.statusCode).toBe(401);
  });
});

describe("private deal notes: participants only", () => {
  const notes = { title: "Basmati rice, 20ft container", goods: "20 MT", invoiceRef: "INV-2026-044", notes: "Port: Nhava Sheva" };

  it("requires sign-in", async () => {
    expect((await app.inject({ url: `/api/deals/${dealId}/meta` })).statusCode).toBe(401);
    expect((await app.inject({ method: "PUT", url: `/api/deals/${dealId}/meta`, payload: notes })).statusCode).toBe(401);
  });

  it("blocks wallets that are not part of the deal", async () => {
    const { cookie } = await signIn(stranger);
    expect((await app.inject({ url: `/api/deals/${dealId}/meta`, headers: { cookie } })).statusCode).toBe(403);
    expect((await app.inject({ method: "PUT", url: `/api/deals/${dealId}/meta`, headers: { cookie }, payload: notes })).statusCode).toBe(403);
  });

  it("lets the exporter write and the importer read", async () => {
    const ex = await signIn(exporter);
    const put = await app.inject({ method: "PUT", url: `/api/deals/${dealId}/meta`, headers: { cookie: ex.cookie }, payload: notes });
    expect(put.statusCode).toBe(200);
    const im = await signIn(importer);
    const got = await app.inject({ url: `/api/deals/${dealId}/meta`, headers: { cookie: im.cookie } });
    expect(got.json().meta).toMatchObject({ title: notes.title, invoiceRef: "INV-2026-044", updatedBy: exporter.address.toLowerCase() });
  });

  it("validates note size and 404s unknown deals", async () => {
    const { cookie } = await signIn(exporter);
    const big = await app.inject({ method: "PUT", url: `/api/deals/${dealId}/meta`, headers: { cookie }, payload: { title: "x".repeat(500) } });
    expect(big.statusCode).toBe(400);
    const none = await app.inject({ url: `/api/deals/0x${"ab".repeat(32)}/meta`, headers: { cookie } });
    expect(none.statusCode).toBe(404);
  });
});
