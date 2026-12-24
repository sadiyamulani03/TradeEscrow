import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createPublicClient, http } from "viem";
import { foundry } from "viem/chains";
import { Indexer } from "../src/indexer.js";
import { makeNotifier } from "../src/email.js";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { testConfig, startChain, createTestDb, type Chain } from "./helpers.js";

let chain: Chain;
let app: FastifyInstance;
let tdb: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  chain = await startChain();
  tdb = await createTestDb();
  const db = tdb.pool;
  const indexer = new Indexer(db, chain.pub, { escrow: chain.escrow, startBlock: chain.startBlock, confirmations: 0, chunk: 100, reorgDepth: 5 });
  app = await buildApp({ cfg: testConfig(chain), db, client: chain.pub, indexer, emailNotifier: makeNotifier(db, null) });
});
afterAll(async () => { await app?.close(); chain?.stop(); await tdb?.drop(); });

describe("input validation", () => {
  it.each([
    ["/api/deals/not-a-deal-id", 400],
    ["/api/deals/0x1234", 400],
    [`/api/deals/0x${"cd".repeat(32)}`, 404],
    ["/api/deals?address=0xnope", 400],
    ["/api/deals?role=exporter", 400],
    [`/api/deals?address=0x${"1".repeat(40)}&status=Banana`, 400],
    ["/api/deals?limit=9999", 400],
    ["/api/deals?offset=-1", 400],
  ])("GET %s → %i", async (url, code) => {
    expect((await app.inject({ url })).statusCode).toBe(code);
  });

  it("is safe against SQL-injection style input", async () => {
    const r = await app.inject({ url: `/api/deals?address=${encodeURIComponent("0x' OR 1=1 --")}` });
    expect(r.statusCode).toBe(400);
  });

  it("sets security headers and a locked-down CORS policy", async () => {
    const r = await app.inject({ url: "/health", headers: { origin: "http://localhost:3000" } });
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    expect(r.headers["access-control-allow-origin"]).toBe("http://localhost:3000");
    const evil = await app.inject({ url: "/health", headers: { origin: "https://evil.example" } });
    expect(evil.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("rate limits sign-in attempts", async () => {
    let last = 200;
    for (let i = 0; i < 25; i++) last = (await app.inject({ method: "POST", url: "/api/auth/nonce" })).statusCode;
    expect(last).toBe(429);
  });
});

describe("degraded mode when contracts are not deployed", () => {
  it("/ready says why, and /api/config reports deployed:false", async () => {
    const db = tdb.pool;
    const client = createPublicClient({ chain: foundry, transport: http(chain.url) });
    const cfg = testConfig(chain, {
      deployment: { chainId: 31337, deployed: false, token: "0x0000000000000000000000000000000000000000", escrow: "0x0000000000000000000000000000000000000000", startBlock: 0, explorer: "" },
    });
    const indexer = new Indexer(db, client as never, { escrow: cfg.deployment.escrow, startBlock: 0, confirmations: 0, chunk: 100, reorgDepth: 5 });
    const a = await buildApp({ cfg, db, client: client as never, indexer, emailNotifier: makeNotifier(db, null) });
    const ready = await a.inject({ url: "/ready" });
    expect(ready.statusCode).toBe(503);
    expect(ready.json().problems.join(" ")).toMatch(/not deployed/);
    expect((await a.inject({ url: "/api/config" })).json()).toMatchObject({ deployed: false, escrow: null });
    await a.close();
  });
});

describe("config", () => {
  const base = { JWT_SECRET: "x".repeat(40), CHAIN_ID: "31337", DATABASE_URL: "mysql://u:p@localhost:3306/db" };
  it("refuses to start with a short JWT secret", () => {
    expect(() => loadConfig({ ...base, JWT_SECRET: "short" } as never)).toThrow(/JWT_SECRET/);
  });
  it("requires a MySQL database URL (no other database is accepted)", () => {
    expect(() => loadConfig({ ...base, DATABASE_URL: undefined } as never)).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ ...base, DATABASE_URL: "sqlite:./x.db" } as never)).toThrow(/mysql:\/\//);
    expect(() => loadConfig({ ...base, DATABASE_URL: "postgres://u:p@h/db" } as never)).toThrow(/mysql:\/\//);
    expect(loadConfig({ ...base, DATABASE_SSL: "true" } as never).databaseSsl).toBe(true);
  });
  it("refuses an unknown chain and a malformed address", () => {
    expect(() => loadConfig({ ...base, CHAIN_ID: "424242" } as never)).toThrow(/Unknown CHAIN_ID/);
    expect(() => loadConfig({ ...base, ESCROW_ADDRESS: "0x123" } as never)).toThrow(/Invalid environment/);
  });
  it("rejects malformed and duplicate identity reviewer wallets", () => {
    expect(() => loadConfig({ ...base, IDENTITY_REVIEWER_WALLETS: "0x1234" } as never)).toThrow(/valid comma-separated wallet addresses/);
    const wallet = "0x" + "1".repeat(40);
    expect(() => loadConfig({ ...base, IDENTITY_REVIEWER_WALLETS: `${wallet},${wallet}` } as never)).toThrow(/duplicate wallet addresses/);
    expect(loadConfig({ ...base, IDENTITY_REVIEWER_WALLETS: wallet }).identityReviewerWallets).toEqual([wallet]);
  });

  it("requires DID_WEB_DOMAIN to be a hostname, not a URL or path", () => {
    const proofing = {
      IDENTITY_PROOFING_VERIFY_URL: "https://proofing.example.org/verify",
      IDENTITY_PROOFING_API_KEY: "k".repeat(32),
      IDENTITY_PROOFING_ISSUER: "https://proofing.example.org",
      IDENTITY_SUBJECT_HASH_SECRET: "s".repeat(64),
    };
    expect(() => loadConfig({ ...base, ...proofing, DID_WEB_DOMAIN: "https://identity.example.org" } as never)).toThrow(/hostname/);
    expect(() => loadConfig({ ...base, ...proofing, DID_WEB_DOMAIN: "identity.example.org/users" } as never)).toThrow(/hostname/);
    expect(loadConfig({ ...base, ...proofing, DID_WEB_DOMAIN: "identity.example.org" } as never).identityProofing?.didWebDomain).toBe("identity.example.org");
  });

  it("requires the actual deployment block for a deployed production indexer", () => {
    const production = { ...base, NODE_ENV: "production", CHAIN_ID: "80002" };
    expect(() => loadConfig({ ...production, START_BLOCK: "0" } as never)).toThrow(/START_BLOCK must be set to the actual contract deployment block/);

    const configured = loadConfig({ ...production, START_BLOCK: "55342850" } as never);
    expect(configured.deployment.startBlock).toBe(55342850);
  });
  it("requires the identity registry and traceability anchor for production V2", () => {
    const productionV2 = {
      ...base,
      NODE_ENV: "production",
      CHAIN_ID: "80002",
      V2_ESCROW_ADDRESS: `0x${"4".repeat(40)}`,
      V2_START_BLOCK: "123456",
    };
    expect(() => loadConfig(productionV2 as never)).toThrow(/IDENTITY_ARBITER_REGISTRY_ADDRESS/);
    const withRegistry = {
      ...productionV2,
      IDENTITY_ARBITER_REGISTRY_ADDRESS: `0x${"5".repeat(40)}`,
    };
    expect(() => loadConfig(withRegistry as never)).toThrow(/TRACEABILITY_ANCHOR_ADDRESS/);
    const withAnchor = {
      ...withRegistry,
      TRACEABILITY_ANCHOR_ADDRESS: `0x${"6".repeat(40)}`,
    };
    expect(() => loadConfig(withAnchor as never)).toThrow(/Trusted identity proofing/);
    const withProofing = {
      ...withAnchor,
      IDENTITY_PROOFING_VERIFY_URL: "https://identity.example/verify",
      IDENTITY_PROOFING_API_KEY: "k".repeat(32),
      IDENTITY_PROOFING_ISSUER: "https://issuer.example",
      IDENTITY_SUBJECT_HASH_SECRET: "s".repeat(64),
      DID_WEB_DOMAIN: "identity.example",
    };
    expect(() => loadConfig(withProofing as never)).toThrow(/IDENTITY_REVIEWER_WALLETS/);
    const configured = loadConfig({
      ...withProofing,
      IDENTITY_REVIEWER_WALLETS: `0x${"7".repeat(40)}`,
    } as never);
    expect(configured.identityArbiterRegistryAddress).toBe(`0x${"5".repeat(40)}`);
    expect(configured.traceabilityAnchorAddress).toBe(`0x${"6".repeat(40)}`);
    expect(configured.identityReviewerWallets).toEqual([`0x${"7".repeat(40)}`]);
  });
  it("requires complete trusted identity proofing configuration", () => {
    expect(() => loadConfig({ ...base, IDENTITY_PROOFING_VERIFY_URL: "https://identity.example/verify" } as never))
      .toThrow(/Identity proofing requires/);
    const configured = loadConfig({
      ...base,
      IDENTITY_PROOFING_VERIFY_URL: "https://identity.example/verify",
      IDENTITY_PROOFING_API_KEY: "k".repeat(32),
      IDENTITY_PROOFING_ISSUER: "https://issuer.example",
      IDENTITY_SUBJECT_HASH_SECRET: "s".repeat(64),
      DID_WEB_DOMAIN: "identity.example",
    } as never);
    expect(configured.identityProofing).toMatchObject({
      verifyUrl: "https://identity.example/verify",
      issuer: "https://issuer.example",
      didWebDomain: "identity.example",
    });
  });
  it("requires HTTPS for identity proofing in production", () => {
    expect(() => loadConfig({
      ...base,
      NODE_ENV: "production",
      IDENTITY_PROOFING_VERIFY_URL: "http://identity.example/verify",
      IDENTITY_PROOFING_API_KEY: "k".repeat(32),
      IDENTITY_PROOFING_ISSUER: "https://issuer.example",
      IDENTITY_SUBJECT_HASH_SECRET: "s".repeat(64),
      DID_WEB_DOMAIN: "identity.example",
    } as never)).toThrow(/must use HTTPS/);
  });
  it("applies chain defaults and env overrides", () => {
    const c = loadConfig({ ...base, ESCROW_ADDRESS: `0x${"2".repeat(40)}`, TOKEN_ADDRESS: `0x${"3".repeat(40)}` } as never);
    expect(c.confirmations).toBe(0);
    expect(c.deployment.deployed).toBe(true);
    const amoy = loadConfig({ JWT_SECRET: "x".repeat(40), DATABASE_URL: "mysql://u:p@localhost/db" } as never);
    expect(amoy.chain.id).toBe(80002);
    expect(amoy.confirmations).toBe(5);
  });
  it("any viem-known EVM chain works with no code change (chain-agnostic)", () => {
    expect(loadConfig({ ...base, CHAIN_ID: "11155111" } as never).chain.name).toMatch(/Sepolia/);
    expect(loadConfig({ ...base, CHAIN_ID: "84532" } as never).chain.name).toMatch(/Base Sepolia/);
  });
});
