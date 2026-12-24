import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import cookie from "@fastify/cookie";
import jwt from "@fastify/jwt";
import { z } from "zod";
import type { PublicClient, Abi, Hex } from "viem";
import type { Config } from "./config.js";
import { buildDidWebDocument } from "./did.js";
import { exec, one, parseJson, rows, type Pool } from "./db.js";
import type { Indexer } from "./indexer.js";
import { STATUS, serializeDeal, toOnChainDealView, type DealRow, type OnChainDeal } from "./deals.js";
import { AuthError, issueNonce, verifySiwe } from "./auth.js";
import { getIdentityForWallet, IdentityError, linkVerifiedWallet, listApprovedRoleRegistryEntries, listPendingRoleReviews, registerProofedIdentity, reviewRoleCredential } from "./identity.js";
import type { IdentityProofingConfig } from "./identity-provider.js";
import { EmailNotifier } from "./email.js";
import type { DeliveryProvider } from "./providers.js";
import { backfillDeal } from "./backfill.js";
import { verifyIdentityToken } from "@privy-io/node";
import { createRemoteJWKSet } from "jose";
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { keccak256, toBytes } from "viem";
import escrowAbi from "./abi/TradeEscrow.json" with { type: "json" };
import tokenAbi from "./abi/MockDDSC.json" with { type: "json" };
import traceabilityAbi from "./abi/TraceabilityAnchor.json" with { type: "json" };

export interface AppContext {
  cfg: Config;
  db: Pool;
  client: PublicClient;
  indexer: Indexer;
  v2Indexer?: Indexer | null;
  emailNotifier: EmailNotifier;
  notificationSetup?: {
    sendEmail?: (to: string, code: string) => Promise<void>;
    sms?: DeliveryProvider | null;
  };
  identityProofing?: IdentityProofingConfig;
  logger?: boolean | object;
}

const COOKIE = "te_session";
const SESSION_HOURS = 12;

const addr = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "Invalid address").transform((s) => s.toLowerCase());
const dealIdSchema = z.string().regex(/^0x[0-9a-fA-F]{64}$/, "Invalid deal id").transform((s) => s.toLowerCase());

const ListQuery = z.object({
  address: addr.optional(),
  role: z.enum(["exporter", "importer", "arbiter"]).optional(),
  status: z.enum(STATUS.filter((s) => s !== "None") as unknown as [string, ...string[]]).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
  cursor: z.string().optional(),
});

const MetaBody = z.object({
  title: z.string().trim().max(120).optional(),
  goods: z.string().trim().max(2000).optional(),
  invoiceRef: z.string().trim().max(80).optional(),
  notes: z.string().trim().max(2000).optional(),
});

const BackfillBody = z.object({
  txHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/, "Invalid transaction hash").transform((s) => s as `0x${string}`),
});

const VerifyBody = z.object({
  message: z.string().min(20).max(4000),
  signature: z.string().regex(/^0x[0-9a-fA-F]+$/).max(4000),
});

export async function buildApp(ctx: AppContext): Promise<FastifyInstance> {
  const { cfg, db, client, indexer, v2Indexer, emailNotifier, notificationSetup } = ctx;
  const app = Fastify({
    logger: ctx.logger ?? (cfg.nodeEnv === "test" ? false : { redact: ["req.headers.cookie", "req.headers.authorization"] }),
    trustProxy: true,
    bodyLimit: 32 * 1024,
  });

  await app.register(helmet, { contentSecurityPolicy: false }); // API serves JSON only
  await app.register(cors, {
    origin: cfg.corsOrigins,
    credentials: true,
    methods: ["GET", "PUT", "POST", "OPTIONS"],
  });
  await app.register(rateLimit, { max: 120, timeWindow: "1 minute" });
  await app.register(cookie);
  await app.register(jwt, {
    secret: cfg.jwtSecret,
    cookie: { cookieName: COOKIE, signed: false },
    sign: { expiresIn: `${SESSION_HOURS}h` },
  });

  const dep = cfg.deployment;

  // Privy JWKS is fetched once at startup when backend verification is configured.
  let privyJwks: ReturnType<typeof createRemoteJWKSet> | null = null;
  if (cfg.privyJwksUrl) {
    privyJwks = createRemoteJWKSet(new URL(cfg.privyJwksUrl!));
  }

  // ───────── helpers ─────────
  let decimalsCache: number | null = null;
  async function tokenDecimals(): Promise<number> {
    if (decimalsCache !== null) return decimalsCache;
    if (!dep.deployed) return 2;
    try {
      const d = await client.readContract({ address: dep.token, abi: tokenAbi as Abi, functionName: "decimals" });
      decimalsCache = Number(d);
      return decimalsCache;
    } catch {
      return 2;
    }
  }

  async function currentUser(req: FastifyRequest): Promise<string | null> {
    try {
      await req.jwtVerify({ onlyCookie: true });
      return String((req.user as { sub: string }).sub);
    } catch {
      return null;
    }
  }

  const getDealRow = (id: string) => one<DealRow>(db, "SELECT * FROM deals WHERE id = ?", [id]);

  // Public did:web resolution. The document contains only the stable DID identifier;
  // linked wallets, role credentials and identity evidence are never published here.
  app.get("/users/:subjectHash/did.json", async (req, reply) => {
    if (!ctx.identityProofing) return reply.code(404).send({ error: "DID resolution is not configured" });
    const { subjectHash } = req.params as { subjectHash: string };
    if (!/^[a-f0-9]{64}$/.test(subjectHash)) return reply.code(404).send({ error: "DID not found" });
    const did = `did:web:${ctx.identityProofing.didWebDomain.toLowerCase()}:users:${subjectHash}`;
    const subject = await one<{ did: string; status: string }>(
      db,
      "SELECT did, status FROM identity_subjects WHERE subject_hash = ? AND issuer = ? LIMIT 1",
      [subjectHash, ctx.identityProofing.provider.issuer],
    );
    if (!subject || subject.status !== "verified" || subject.did !== did) {
      return reply.code(404).send({ error: "DID not found" });
    }
    reply.header("Cache-Control", "public, max-age=60, stale-while-revalidate=300");
    reply.type("application/did+json");
    return buildDidWebDocument(did);
  });

  // ───────── health ─────────
  app.get("/health", async () => ({ ok: true }));

  app.get("/ready", async (_req, reply) => {
    const problems: string[] = [];
    try { await rows(db, "SELECT 1"); } catch { problems.push("database"); }
    if (!dep.deployed) problems.push("contracts not deployed on this chain");
    try { await client.getBlockNumber({ cacheTime: 0 }); } catch { problems.push("rpc"); }
    const st = indexer.status();
    if (dep.deployed && st.lag !== null && st.lag > cfg.confirmations + 100) problems.push(`indexer lagging (${st.lag} blocks)`);
    if (st.lastError) problems.push(`indexer error: ${st.lastError}`);
    const v2St = v2Indexer ? v2Indexer.status() : null;
    if (cfg.v2Deployment && v2St && v2St.lastError) problems.push(`V2 indexer error: ${v2St.lastError}`);
    if (cfg.v2Deployment && v2St && v2St.lag !== null && v2St.lag > cfg.confirmations + 100) problems.push(`V2 indexer lagging (${v2St.lag} blocks)`);
    return reply.code(problems.length ? 503 : 200).send({ ready: problems.length === 0, problems, indexer: st, v2Indexer: v2St });
  });

  // ───────── public chain config ─────────
  app.get("/api/config", async () => ({
    chainId: cfg.chain.id,
    chainName: cfg.chain.name,
    deployed: dep.deployed,
    escrow: dep.deployed ? dep.escrow : null,
    token: dep.deployed ? dep.token : null,
    tokenDecimals: await tokenDecimals(),
    tokenSymbol: "mDDSC",
    explorer: dep.explorer || cfg.chain.blockExplorers?.default.url || "",
    confirmations: cfg.confirmations,
    indexer: indexer.status(),
    v2: {
      deployed: !!cfg.v2Deployment,
      escrow: cfg.v2Deployment ? cfg.v2Deployment.escrow : null,
      startBlock: cfg.v2Deployment ? cfg.v2Deployment.startBlock : 0,
      indexer: v2Indexer ? v2Indexer.status() : null,
    },
    traceabilityAnchor: cfg.traceabilityAnchorAddress ?? null,
    identity: {
      proofingConfigured: !!ctx.identityProofing,
      reviewersConfigured: cfg.identityReviewerWallets.length > 0,
      registryConfigured: !!cfg.identityArbiterRegistryAddress,
      registryAddress: cfg.identityArbiterRegistryAddress,
    },
    notifications: {
      email: !!notificationSetup?.sendEmail,
      emailProvider: cfg.emailProvider,
      sms: !!notificationSetup?.sms,
      push: false,
    },
  }));

  // ───────── targeted deal persistence ─────────
  // A successful openDeal transaction should be indexed immediately rather than
  // waiting for the background indexer to catch up with the chain.
  app.post("/api/deals/backfill", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    if (!dep.deployed) return reply.code(503).send({ error: "Contracts are not deployed on this chain." });
    const body = BackfillBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Invalid transaction hash" });
    try {
      const result = await backfillDeal(db, client, dep.escrow, body.data.txHash);
      return { ok: true, dealId: result.dealId, inserted: result.inserted };
    } catch (err) {
      req.log.warn({ err }, "targeted deal backfill failed");
      return reply.code(502).send({
        error: "The transaction is confirmed on-chain, but database synchronization failed. The background indexer will retry.",
      });
    }
  });

  // ───────── deals (public chain data) ─────────
  app.get("/api/deals", async (req, reply) => {
    const q = ListQuery.safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: "Invalid query", details: q.error.flatten().fieldErrors });
    const { address, role, status, limit, offset, cursor } = q.data;

    const where: string[] = [];
    const params: (string | number)[] = [];
    if (address) {
      if (role) { where.push(`${role} = ?`); params.push(address); }
      else { where.push("(exporter = ? OR importer = ? OR arbiter = ?)"); params.push(address, address, address); }
    } else if (role) {
      return reply.code(400).send({ error: "role requires address" });
    }
    if (status) { where.push("status = ?"); params.push(status); }
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";

    let nextCursor: string | null = null;
    let found: DealRow[];

    if (cursor) {
      let decoded: { openedBlock: number; id: string };
      try {
        decoded = JSON.parse(Buffer.from(cursor, "base64").toString("utf8"));
      } catch {
        return reply.code(400).send({ error: "Invalid cursor" });
      }
      if (typeof decoded.openedBlock !== "number" || typeof decoded.id !== "string") {
        return reply.code(400).send({ error: "Invalid cursor" });
      }
      found = await rows<DealRow>(
        db,
        `SELECT * FROM deals ${clause} AND (opened_block < ? OR (opened_block = ? AND id < ?)) ORDER BY opened_block DESC, id LIMIT ?`,
        [...params, decoded.openedBlock, decoded.openedBlock, decoded.id, limit + 1],
      );
      if (found.length > limit) {
        const last = found.pop()!;
        nextCursor = Buffer.from(JSON.stringify({ openedBlock: last.opened_block, id: last.id })).toString("base64");
      }
    } else {
      found = await rows<DealRow>(
        db, `SELECT * FROM deals ${clause} ORDER BY opened_block DESC, id LIMIT ? OFFSET ?`, [...params, limit, offset],
      );
    }

    const total = Number((await one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM deals ${clause}`, params))!.n);
    return { total, limit, offset, nextCursor, deals: found.map(serializeDeal) };
  });

  app.get("/api/deals/:id", async (req, reply) => {
    const id = dealIdSchema.safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: "Invalid deal id" });
    const dealId = id.data;

    const row = await getDealRow(dealId);
    let deal: DealRow;
    let timeline: Array<{ event: string; blockNumber: number; txHash: string; time: number; args: Record<string, string> }>;
    let onChainStatus: string | null = null;
    let inSync: boolean | null = null;

    if (row) {
      // Existing database-backed path.
      const events = await rows<{ block_number: number; log_index: number; tx_hash: string; block_time: number; name: string; args: unknown }>(
        db, "SELECT block_number, log_index, tx_hash, block_time, name, args FROM events WHERE deal_id = ? ORDER BY block_number, log_index", [dealId],
      );
      timeline = events.map((e) => ({
        event: e.name, blockNumber: Number(e.block_number), txHash: e.tx_hash, time: Number(e.block_time),
        args: parseJson<Record<string, string>>(e.args),
      }));

      // Cross-check the indexed status against the chain itself.
      try {
        const d = (await client.readContract({
          address: dep.escrow, abi: escrowAbi as Abi, functionName: "getDeal", args: [dealId as `0x${string}`],
        })) as { status: number };
        onChainStatus = STATUS[Number(d.status)] ?? null;
      } catch { /* rpc unavailable: report unknown rather than guess */ }

      deal = row;
      inSync = onChainStatus === null ? null : onChainStatus === row.status;
    } else {
      // No database row: fall back to the on-chain contract as the source of truth.
      let d: OnChainDeal;
      try {
        d = (await client.readContract({
          address: dep.escrow, abi: escrowAbi as Abi, functionName: "getDeal", args: [dealId as `0x${string}`],
        })) as OnChainDeal;
      } catch {
        return reply.code(502).send({ error: "Could not read the deal from the network." });
      }

      onChainStatus = STATUS[Number(d.status)] ?? null;
      if (!onChainStatus || onChainStatus === "None") {
        return reply.code(404).send({ error: "Deal not indexed (yet). It may still be waiting for confirmations." });
      }

      deal = toOnChainDealView(dealId, d);
      timeline = [];
      inSync = false;
    }

    return {
      deal: serializeDeal(deal),
      timeline,
      onChainStatus,
      inSync,
    };
  });

  app.get("/api/stats", async () => {
    // Totals are computed by MySQL on exact DECIMAL(30,0) values, so there is no floating-point rounding.
    const groups = await rows<{ status: string; n: number; total: string }>(
      db, "SELECT status, COUNT(*) AS n, SUM(amount) AS total FROM deals GROUP BY status",
    );
    const fees = (await one<{ f: string }>(db, "SELECT COALESCE(SUM(fee_paid), 0) AS f FROM deals"))!.f;
    const byStatus: Record<string, number> = {};
    let locked = 0n, settled = 0n, totalDeals = 0;
    for (const g of groups) {
      byStatus[g.status] = Number(g.n);
      totalDeals += Number(g.n);
      const t = BigInt(g.total ?? "0");
      if (["Funded", "Shipped", "Disputed"].includes(g.status)) locked += t;
      if (["Released", "Resolved", "Reclaimed"].includes(g.status)) settled += t;
    }
    return {
      totalDeals, byStatus,
      lockedAmount: locked.toString(), settledAmount: settled.toString(), feesCollected: BigInt(fees).toString(),
      tokenDecimals: await tokenDecimals(),
    };
  });

  // ───────── auth (Sign-In With Ethereum) ─────────
  app.post("/api/auth/nonce", { config: { rateLimit: { max: cfg.authRateLimit * 2, timeWindow: "1 minute" } } }, async () => ({
    nonce: await issueNonce(db),
  }));

  app.post("/api/auth/verify", { config: { rateLimit: { max: cfg.authRateLimit, timeWindow: "1 minute" } } }, async (req, reply) => {
    const body = VerifyBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Invalid body" });
    try {
      const address = await verifySiwe({
        db, client, message: body.data.message, signature: body.data.signature as `0x${string}`,
        allowedDomains: cfg.siweDomains, chainId: cfg.chain.id,
      });
      const token = app.jwt.sign({ sub: address });
      reply.setCookie(COOKIE, token, {
        httpOnly: true, secure: cfg.nodeEnv === "production", sameSite: cfg.nodeEnv === "production" ? "none" : "lax", path: "/", maxAge: SESSION_HOURS * 3600,
      });
      return { address };
    } catch (err) {
      if (err instanceof AuthError) return reply.code(401).send({ error: err.message });
      req.log.error(err);
      return reply.code(401).send({ error: "Could not verify signature" });
    }
  });

  app.get("/api/auth/me", async (req, reply) => {
    const user = await currentUser(req);
    if (!user) return reply.code(401).send({ error: "Not signed in" });
    return { address: user };
  });

  app.post("/api/auth/logout", async (_req, reply) => {
    reply.clearCookie(COOKIE, { path: "/" });
    return { ok: true };
  });

  // ───────── Privy embedded-wallet authentication ─────────
  // Verifies a Privy identity token issued after Google / email login and binds
  // the session to the user's verified embedded Ethereum wallet address. The
  // wallet address is NEVER trusted from the frontend -- it comes from the
  // Privy-verified identity token.
  app.post("/api/auth/privy", { config: { rateLimit: { max: cfg.authRateLimit, timeWindow: "1 minute" } } }, async (req, reply) => {
    if (!cfg.privyAppId || !privyJwks) {
      return reply.code(501).send({ error: "Privy backend verification is not configured on the server." });
    }
    const body = z.object({ identityToken: z.string().min(1) }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Invalid body" });
    try {
      const user = await verifyIdentityToken({
        identity_token: body.data.identityToken,
        app_id: cfg.privyAppId,
        verification_key: privyJwks,
      });
      // The verified wallet address comes from the user's linked accounts -- it is
      // never taken from the frontend.
      const accounts = user.linked_accounts as Array<{ chain_type?: string; address?: string }>;
      const address = accounts.find((a) => a.chain_type === "ethereum")?.address;
      if (!address) return reply.code(400).send({ error: "Privy user has no linked Ethereum wallet." });
      const token = app.jwt.sign({ sub: address.toLowerCase() });
      reply.setCookie(COOKIE, token, {
        httpOnly: true, secure: cfg.nodeEnv === "production", sameSite: cfg.nodeEnv === "production" ? "none" : "lax", path: "/", maxAge: SESSION_HOURS * 3600,
      });
      return { address, userId: user.id };
    } catch (err) {
      req.log.error(err);
      return reply.code(401).send({ error: "Invalid Privy identity token" });
    }
  });

  // ───────── private deal notes (participants only) ─────────
  async function participantGuard(req: FastifyRequest, reply: import("fastify").FastifyReply) {
    const user = await currentUser(req);
    if (!user) { reply.code(401).send({ error: "Sign in with your wallet first" }); return null; }
    const id = dealIdSchema.safeParse((req.params as { id: string }).id);
    if (!id.success) { reply.code(400).send({ error: "Invalid deal id" }); return null; }
    const dealId = id.data;

    const row = await getDealRow(dealId);
    let exporter: string, importer: string, arbiter: string;

    if (row) {
      exporter = row.exporter; importer = row.importer; arbiter = row.arbiter;
    } else {
      // No database row: verify the deal exists on-chain and derive participants from the contract.
      let d: OnChainDeal;
      try {
        d = (await client.readContract({
          address: dep.escrow, abi: escrowAbi as Abi, functionName: "getDeal", args: [dealId as `0x${string}`],
        })) as OnChainDeal;
      } catch {
        return reply.code(502).send({ error: "Could not verify the deal on-chain." });
      }
      const status = STATUS[Number(d.status)] ?? null;
      if (!status || status === "None") {
        reply.code(404).send({ error: "Deal not found" }); return null;
      }
      exporter = d.exporter.toLowerCase(); importer = d.importer.toLowerCase(); arbiter = d.arbiter.toLowerCase();
    }

    const u = user.toLowerCase();
    if (![exporter, importer, arbiter].includes(u)) {
      reply.code(403).send({ error: "Only the exporter, importer or arbiter can see these notes" });
      return null;
    }
    return { user: u, id: dealId };
  }

  app.get("/api/deals/:id/meta", async (req, reply) => {
    const g = await participantGuard(req, reply);
    if (!g) return;
    const m = await one<{ title: string | null; goods: string | null; invoice_ref: string | null; notes: string | null; updated_by: string; updated_at: number }>(
      db, "SELECT * FROM deal_meta WHERE deal_id = ?", [g.id],
    );
    return { meta: m ? { title: m.title, goods: m.goods, invoiceRef: m.invoice_ref, notes: m.notes, updatedBy: m.updated_by, updatedAt: Number(m.updated_at) } : null };
  });

  app.put("/api/deals/:id/meta", async (req, reply) => {
    const g = await participantGuard(req, reply);
    if (!g) return;
    const body = MetaBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Invalid notes", details: body.error.flatten().fieldErrors });
    const b = body.data;
    await exec(
      db,
      `INSERT INTO deal_meta (deal_id, title, goods, invoice_ref, notes, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE title = VALUES(title), goods = VALUES(goods), invoice_ref = VALUES(invoice_ref),
         notes = VALUES(notes), updated_by = VALUES(updated_by), updated_at = VALUES(updated_at)`,
      [g.id, b.title ?? null, b.goods ?? null, b.invoiceRef ?? null, b.notes ?? null, g.user, Math.floor(Date.now() / 1000)],
    );
    return { ok: true };
  });



  app.post("/api/identity/verify", { config: { rateLimit: { max: cfg.authRateLimit, timeWindow: "1 minute" } } }, async (req, reply) => {
    const user = await currentUser(req);
    if (!user) return reply.code(401).send({ error: "Sign in with your wallet before verifying identity" });
    if (!ctx.identityProofing) {
      return reply.code(503).send({ error: "Identity proofing is not configured. No identity will be issued until a trusted provider is connected." });
    }
    const body = z.object({ proof: z.string().min(1).max(8000) }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "A valid provider proof is required" });
    try {
      const identity = await registerProofedIdentity(db, ctx.identityProofing, { proof: body.data.proof, wallet: user });
      return reply.code(201).send({ ok: true, identity });
    } catch (err) {
      if (err instanceof IdentityError) {
        const status = err.code === "WALLET_ALREADY_LINKED" || err.code === "WALLET_LINK_REQUIRED" ? 409
          : err.code === "INVALID_WALLET" || err.code === "INVALID_REVIEW" ? 400
          : 403;
        return reply.code(status).send({ error: err.message, code: err.code });
      }
      req.log.error(err, "trusted identity proof verification failed");
      return reply.code(502).send({ error: "The identity proof could not be verified" });
    }
  });

  // ───────── verified identity registry (provider-issued identities only) ─────────
  app.get("/api/identity/me", async (req, reply) => {
    const user = await currentUser(req);
    if (!user) return reply.code(401).send({ error: "Sign in with your wallet first" });
    const identity = await getIdentityForWallet(db, user);
    if (!identity) return reply.code(404).send({ error: "No verified identity is linked to this wallet" });
    const subjectHash = identity.did.match(/:users:([a-f0-9]{64})$/)?.[1];
    const didDocumentUrl = ctx.identityProofing && subjectHash
      ? `https://${ctx.identityProofing.didWebDomain.toLowerCase()}/users/${subjectHash}/did.json`
      : null;
    return { identity, didDocumentUrl };
  });

  app.post("/api/identity/wallets", { config: { rateLimit: { max: cfg.authRateLimit, timeWindow: "1 minute" } } }, async (req, reply) => {
    const user = await currentUser(req);
    if (!user) return reply.code(401).send({ error: "Sign in with your existing wallet first" });
    const body = VerifyBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Invalid SIWE message or signature" });

    try {
      const candidate = await verifySiwe({
        db, client, message: body.data.message, signature: body.data.signature as `0x${string}`,
        allowedDomains: cfg.siweDomains, chainId: cfg.chain.id,
      });
      if (candidate.toLowerCase() === user.toLowerCase()) {
        return reply.code(400).send({ error: "The new wallet must differ from the signed-in wallet" });
      }
      const linked = await linkVerifiedWallet(db, user, candidate);
      return reply.code(201).send({ ok: true, wallet: linked });
    } catch (err) {
      if (err instanceof AuthError) return reply.code(401).send({ error: err.message });
      if (err instanceof IdentityError) {
        const status = err.code === "NOT_VERIFIED" ? 403 : err.code === "NOT_FOUND" ? 404 : 409;
        return reply.code(status).send({ error: err.message, code: err.code });
      }
      req.log.error(err);
      return reply.code(500).send({ error: "Could not link wallet" });
    }
  });


  const RoleReviewBody = z.object({
    decision: z.enum(["approved", "rejected"]),
    reason: z.string().trim().min(8).max(1000),
    expiresAt: z.number().int().positive().optional(),
  });

  async function requireIdentityReviewer(req: FastifyRequest, reply: import("fastify").FastifyReply): Promise<string | null> {
    const user = await currentUser(req);
    if (!user) {
      reply.code(401).send({ error: "Sign in with an authorized reviewer wallet" });
      return null;
    }
    if (!cfg.identityReviewerWallets.includes(user.toLowerCase())) {
      reply.code(403).send({ error: "This wallet is not authorized to review identity credentials" });
      return null;
    }
    return user.toLowerCase();
  }

  // Reviewer queue returns no private evidence references or identity documents.
  app.get("/api/identity/reviews/pending", async (req, reply) => {
    const reviewer = await requireIdentityReviewer(req, reply);
    if (!reviewer) return;
    return { reviews: await listPendingRoleReviews(db) };
  });

  // Exposes minimal commitments for approved credentials to authorized on-chain reviewers.
  app.get("/api/identity/registry/approved", async (req, reply) => {
    const reviewer = await requireIdentityReviewer(req, reply);
    if (!reviewer) return;
    return { entries: await listApprovedRoleRegistryEntries(db, Math.floor(Date.now() / 1000), reviewer) };
  });

  app.post("/api/identity/roles/:id/review", { config: { rateLimit: { max: cfg.authRateLimit, timeWindow: "1 minute" } } }, async (req, reply) => {
    const reviewer = await requireIdentityReviewer(req, reply);
    if (!reviewer) return;
    const id = z.coerce.number().int().positive().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: "Invalid role credential ID" });
    const body = RoleReviewBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Invalid review decision", details: body.error.flatten().fieldErrors });
    if (body.data.decision === "approved" && body.data.expiresAt === undefined) {
      return reply.code(400).send({ error: "An expiry timestamp is required when approving a role credential" });
    }
    try {
      const result = await reviewRoleCredential(db, {
        credentialId: id.data,
        reviewerWallet: reviewer,
        decision: body.data.decision,
        reason: body.data.reason,
        expiresAt: body.data.expiresAt,
      });
      return { ok: true, review: result };
    } catch (err) {
      if (err instanceof IdentityError) {
        const status = err.code === "FORBIDDEN" ? 403
          : err.code === "NOT_FOUND" ? 404
          : err.code === "INVALID_REVIEW" || err.code === "INVALID_WALLET" ? 400
          : 409;
        return reply.code(status).send({ error: err.message, code: err.code });
      }
      req.log.error(err);
      return reply.code(500).send({ error: "Could not review role credential" });
    }
  });

  // ───────── notifications ─────────

  app.get("/api/notifications", async (req, reply) => {
    const user = await currentUser(req);
    if (!user) return reply.code(401).send({ error: "Not signed in" });
    const q = z.object({ limit: z.coerce.number().int().min(1).max(50).default(8) }).safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: "Invalid query" });
    const rows_ = await rows<{ id: number; event: string; title: string; message: string; deal_id: string; contract_address: string | null; created_at: number; read_at: number | null }>(
      db,
      "SELECT id, event, title, message, deal_id, contract_address, created_at, read_at FROM in_app_notifications WHERE recipient = ? ORDER BY created_at DESC, id DESC LIMIT ?",
      [user.toLowerCase(), q.data.limit],
    );
    const unread = await one<{ n: number }>(db, "SELECT COUNT(*) AS n FROM in_app_notifications WHERE recipient = ? AND read_at IS NULL", [user.toLowerCase()]);
    return {
      notifications: rows_.map((r) => ({ id: r.id, event: r.event, title: r.title, message: r.message, dealId: r.deal_id, contractAddress: r.contract_address, createdAt: Number(r.created_at), readAt: r.read_at === null ? null : Number(r.read_at) })),
      unreadCount: Number(unread!.n),
    };
  });

  app.post("/api/notifications/:id/read", async (req, reply) => {
    const user = await currentUser(req);
    if (!user) return reply.code(401).send({ error: "Not signed in" });
    const id = z.coerce.number().int().positive().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: "Invalid notification id" });
    await exec(db, "UPDATE in_app_notifications SET read_at = ? WHERE id = ? AND recipient = ? AND read_at IS NULL", [Math.floor(Date.now() / 1000), id.data, user.toLowerCase()]);
    return { ok: true };
  });

  // ───────── notification contact registration (push token, email, SMS) ─────

  const ContactBody = z.object({
    channel: z.enum(["email", "sms", "push"]),
    destination: z.string().min(1).max(255),
    consent: z.boolean().default(true),
  });

  app.post("/api/notifications/contacts", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    const user = await currentUser(req);
    if (!user) return reply.code(401).send({ error: "Not signed in" });
    const body = ContactBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Invalid contact", details: body.error.flatten().fieldErrors });
    if (body.data.channel === "push") return reply.code(501).send({ error: "Browser push delivery is not configured yet. Email and SMS contacts can be verified." });
    if (body.data.channel === "email" && !z.string().email().safeParse(body.data.destination).success) return reply.code(400).send({ error: "Enter a valid email address" });
    if (body.data.channel === "sms" && !/^\+[1-9]\d{7,14}$/.test(body.data.destination.replace(/[\s()-]/g, ""))) return reply.code(400).send({ error: "Enter a phone number in international format, such as +919876543210" });
    const now = Math.floor(Date.now() / 1000);
    try {
      await exec(
        db,
        `INSERT INTO notification_contacts (wallet_address, channel, destination, enabled, verified_at, consent_at, created_at, updated_at)
         VALUES (?, ?, ?, TRUE, NULL, IF(? = TRUE, ?, NULL), ?, ?)
         ON DUPLICATE KEY UPDATE enabled = VALUES(enabled), consent_at = VALUES(consent_at), updated_at = VALUES(updated_at)`,
        [user.toLowerCase(), body.data.channel, body.data.destination, body.data.consent, now, now, now],
      );
    } catch {
      return reply.code(409).send({ error: "Contact could not be registered" });
    }
    return { ok: true };
  });

  app.post("/api/notifications/contacts/:id/send-code", { config: { rateLimit: { max: 5, timeWindow: "15 minutes" } } }, async (req, reply) => {
    const user = await currentUser(req);
    if (!user) return reply.code(401).send({ error: "Not signed in" });
    const id = z.coerce.number().int().positive().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: "Invalid contact id" });
    const contact = await one<{ channel: "email" | "sms" | "push"; destination: string; consent_at: number | null }>(
      db,
      "SELECT channel, destination, consent_at FROM notification_contacts WHERE id = ? AND wallet_address = ?",
      [id.data, user.toLowerCase()],
    );
    if (!contact) return reply.code(404).send({ error: "Contact not found" });
    if (contact.channel === "push") return reply.code(501).send({ error: "Browser push verification is not configured. Email and SMS verification are available." });
    if (contact.consent_at === null) return reply.code(403).send({ error: "Record notification consent before requesting a verification code" });
    if (contact.channel === "email" && !notificationSetup?.sendEmail) return reply.code(503).send({ error: "Email verification delivery is not configured" });
    if (contact.channel === "sms" && !notificationSetup?.sms) return reply.code(503).send({ error: "SMS verification delivery is not configured" });

    const wallet = user.toLowerCase();
    const now = Math.floor(Date.now() / 1000);
    const existing = await one<{ created_at: number }>(
      db,
      "SELECT created_at FROM notification_contact_verifications WHERE wallet_address = ? AND channel = ? AND destination = ?",
      [wallet, contact.channel, contact.destination],
    );
    if (existing && Number(existing.created_at) > now - 60) {
      return reply.code(429).send({ error: "Wait at least 60 seconds before requesting another code" });
    }
    const code = String(randomInt(100000, 1000000));
    const codeHash = createHmac("sha256", cfg.jwtSecret)
      .update([wallet, contact.channel, contact.destination, code].join("\0"))
      .digest("hex");
    await exec(
      db,
      `INSERT INTO notification_contact_verifications (wallet_address, channel, destination, code_hash, expires_at, attempts, created_at)
       VALUES (?, ?, ?, ?, ?, 0, ?)
       ON DUPLICATE KEY UPDATE code_hash = VALUES(code_hash), expires_at = VALUES(expires_at), attempts = 0, created_at = VALUES(created_at)`,
      [wallet, contact.channel, contact.destination, codeHash, now + 600, now],
    );
    try {
      if (contact.channel === "email") {
        await notificationSetup!.sendEmail!(contact.destination, code);
      } else {
        await notificationSetup!.sms!.send({
          to: contact.destination,
          title: "TradeEscrow verification",
          body: `Your TradeEscrow verification code is ${code}. It expires in 10 minutes.`,
        });
      }
    } catch (error) {
      await exec(db, "DELETE FROM notification_contact_verifications WHERE wallet_address = ? AND channel = ? AND destination = ?", [wallet, contact.channel, contact.destination]);
      req.log.error({ err: error }, "notification contact verification delivery failed");
      return reply.code(502).send({ error: "The verification code could not be delivered. Check the provider configuration and try again." });
    }
    return { ok: true, expiresIn: 600, resendAfter: 60 };
  });

  app.post("/api/notifications/contacts/:id/verify-code", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
    const user = await currentUser(req);
    if (!user) return reply.code(401).send({ error: "Not signed in" });
    const id = z.coerce.number().int().positive().safeParse((req.params as { id: string }).id);
    const body = z.object({ code: z.string().regex(/^\d{6}$/) }).safeParse(req.body);
    if (!id.success || !body.success) return reply.code(400).send({ error: "A valid contact id and six-digit code are required" });
    const wallet = user.toLowerCase();
    const contact = await one<{ channel: "email" | "sms" | "push"; destination: string; consent_at: number | null }>(
      db,
      "SELECT channel, destination, consent_at FROM notification_contacts WHERE id = ? AND wallet_address = ?",
      [id.data, wallet],
    );
    if (!contact) return reply.code(404).send({ error: "Contact not found" });
    if (contact.channel === "push") return reply.code(400).send({ error: "Push contact verification is not available" });
    if (contact.consent_at === null) return reply.code(403).send({ error: "Notification consent is required" });
    const challenge = await one<{ code_hash: string; expires_at: number; attempts: number }>(
      db,
      "SELECT code_hash, expires_at, attempts FROM notification_contact_verifications WHERE wallet_address = ? AND channel = ? AND destination = ?",
      [wallet, contact.channel, contact.destination],
    );
    if (!challenge) return reply.code(404).send({ error: "Request a verification code first" });
    const now = Math.floor(Date.now() / 1000);
    if (Number(challenge.expires_at) < now) {
      await exec(db, "DELETE FROM notification_contact_verifications WHERE wallet_address = ? AND channel = ? AND destination = ?", [wallet, contact.channel, contact.destination]);
      return reply.code(410).send({ error: "Verification code expired. Request a new one." });
    }
    if (Number(challenge.attempts) >= 5) return reply.code(429).send({ error: "Too many incorrect attempts. Request a new code later." });
    const expected = Buffer.from(challenge.code_hash, "hex");
    const actual = Buffer.from(createHmac("sha256", cfg.jwtSecret).update([wallet, contact.channel, contact.destination, body.data.code].join("\0")).digest("hex"), "hex");
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      const attempt = await exec(db, "UPDATE notification_contact_verifications SET attempts = attempts + 1 WHERE wallet_address = ? AND channel = ? AND destination = ? AND attempts < 5", [wallet, contact.channel, contact.destination]);
      if (attempt.affectedRows !== 1) return reply.code(429).send({ error: "Too many incorrect attempts. Request a new code later." });
      return reply.code(400).send({ error: "Incorrect verification code" });
    }
    await exec(db, "UPDATE notification_contacts SET verified_at = ?, enabled = TRUE, updated_at = ? WHERE id = ? AND wallet_address = ?", [now, now, id.data, wallet]);
    await exec(db, "DELETE FROM notification_contact_verifications WHERE wallet_address = ? AND channel = ? AND destination = ?", [wallet, contact.channel, contact.destination]);
    return { ok: true, verifiedAt: now };
  });

  app.get("/api/notifications/contacts", async (req, reply) => {
    const user = await currentUser(req);
    if (!user) return reply.code(401).send({ error: "Not signed in" });
    const contacts = await rows<{ id: number; channel: string; destination: string; enabled: boolean; verified_at: number | null; consent_at: number | null; created_at: number }>(
      db,
      "SELECT id, channel, destination, enabled, verified_at, consent_at, created_at FROM notification_contacts WHERE wallet_address = ? ORDER BY created_at DESC",
      [user.toLowerCase()],
    );
    return { contacts: contacts.map((c) => ({ id: c.id, channel: c.channel, destination: c.destination, enabled: c.enabled, verifiedAt: c.verified_at === null ? null : Number(c.verified_at), consentAt: c.consent_at === null ? null : Number(c.consent_at), createdAt: Number(c.created_at) })) };
  });

  app.put("/api/notifications/contacts/:id", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    const user = await currentUser(req);
    if (!user) return reply.code(401).send({ error: "Not signed in" });
    const id = z.coerce.number().int().positive().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: "Invalid contact id" });
    const body = z.object({ enabled: z.boolean() }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Invalid body" });
    const result = await exec(db, "UPDATE notification_contacts SET enabled = ?, updated_at = ? WHERE id = ? AND wallet_address = ?", [body.data.enabled, Math.floor(Date.now() / 1000), id.data, user.toLowerCase()]);
    if (result.affectedRows === 0) return reply.code(404).send({ error: "Contact not found" });
    return { ok: true };
  });

  // ───────── product traceability ─────────

  const ProductBody = z.object({
    name: z.string().trim().min(2).max(160),
    description: z.string().trim().max(2000).optional(),
    quantity: z.coerce.number().positive().max(1e18),
    unit: z.string().trim().max(32).default("units"),
    originCountry: z.string().trim().length(2).optional(),
  });

  app.get("/api/deals/:dealId/products", async (req, reply) => {
    const user = await currentUser(req);
    if (!user) return reply.code(401).send({ error: "Not signed in" });
    const id = dealIdSchema.safeParse((req.params as { dealId: string }).dealId);
    if (!id.success) return reply.code(400).send({ error: "Invalid deal id" });
    const deal = await getDealRow(id.data);
    if (!deal) return reply.code(404).send({ error: "Deal not found" });
    const wallet = user.toLowerCase();
    if (![deal.exporter, deal.importer, deal.arbiter].includes(wallet)) {
      return reply.code(403).send({ error: "Only deal participants can view product records" });
    }
    const products = await rows<{ id: string; tracking_token: string; name: string; description: string | null; quantity: string; unit: string; origin_country: string | null; created_at: string }>(
      db,
      "SELECT id, tracking_token, name, description, quantity, unit, origin_country, created_at FROM products WHERE deal_id = ? ORDER BY created_at ASC",
      [id.data],
    );
    return { products: products.map((product) => ({
      id: product.id,
      trackingToken: product.tracking_token,
      name: product.name,
      description: product.description,
      quantity: Number(product.quantity),
      unit: product.unit,
      originCountry: product.origin_country,
      createdAt: Number(product.created_at),
    })) };
  });

  app.post("/api/deals/:dealId/products", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    const user = await currentUser(req);
    if (!user) return reply.code(401).send({ error: "Not signed in" });
    const id = dealIdSchema.safeParse((req.params as { dealId: string }).dealId);
    if (!id.success) return reply.code(400).send({ error: "Invalid deal id" });
    const body = ProductBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Invalid product", details: body.error.flatten().fieldErrors });

    const row = await getDealRow(id.data);
    if (!row) return reply.code(404).send({ error: "Deal not found" });
    const u = user.toLowerCase();
    if (u !== row.exporter) {
      return reply.code(403).send({ error: "Only the exporter can register a product for this deal" });
    }

    const productId = id.data; // deal-scoped product id
    const trackingToken = randomBytes(32).toString("hex");
    const now = Math.floor(Date.now() / 1000);
    const initialHash = createHash("sha256").update(`${trackingToken}:initial:${now}`).digest("hex");

    try {
      await exec(
        db,
        `INSERT INTO products (id, deal_id, tracking_token, exporter, importer, name, description, quantity, unit, origin_country, latest_hash, checkpoint_count, registered, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, FALSE, ?, ?)`,
        [productId, id.data, trackingToken, row.exporter, row.importer, body.data.name, body.data.description ?? null, body.data.quantity, body.data.unit, body.data.originCountry ?? null, initialHash, now, now],
      );
    } catch {
      return reply.code(409).send({ error: "Product already exists for this deal" });
    }

    return reply.code(201).send({ ok: true, product: { id: productId, trackingToken, initialCheckpointHash: initialHash } });
  });

  const CheckpointBody = z.object({
    type: z.string().trim().min(1).max(80),
    location: z.string().trim().max(200).optional(),
    countryCode: z.string().trim().length(2).optional(),
    notes: z.string().trim().max(1000).optional(),
    visibility: z.enum(["public", "participants"]).default("participants"),
  });

  app.get("/api/products/:productId/trace", async (req, reply) => {
    const user = await currentUser(req);
    const productId = (req.params as { productId: string }).productId;
    const product = await one<{ id: string; deal_id: string; tracking_token: string; exporter: string; importer: string; name: string; description: string | null; quantity: string; unit: string; origin_country: string | null; latest_hash: string | null; checkpoint_count: string; registered: number; anchor_tx_hash: string | null; anchor_error: string | null; anchor_retries: string; created_at: string }>(
      db, "SELECT * FROM products WHERE id = ?", [productId],
    );
    if (!product) return reply.code(404).send({ error: "Product not found" });

    // Authorization: all three deal participants can see the full trace; public tracking gets public checkpoints only.
    const traceDeal = user ? await getDealRow(product.deal_id) : null;
    const isParticipant = !!user && !!traceDeal
      && [traceDeal.exporter, traceDeal.importer, traceDeal.arbiter].includes(user.toLowerCase());

    const checkpoints = await rows<{ id: string; sequence: string; type: string; previous_hash: string | null; checkpoint_hash: string; actor: string; actor_did: string | null; location: string | null; country_code: string | null; notes: string | null; visibility: string; anchored: number; anchor_tx_hash: string | null; created_at: string }>(
      db,
      "SELECT * FROM product_checkpoints WHERE product_id = ? ORDER BY sequence ASC",
      [productId],
    );

    const publicCheckpoints = checkpoints.filter((c) => c.visibility === "public" || isParticipant).map((c) => ({
      id: Number(c.id),
      type: c.type,
      eventAt: Number(c.created_at),
      receivedAt: Number(c.created_at),
      actor: c.actor,
      actorDid: c.actor_did,
      location: c.location,
      countryCode: c.country_code,
      notes: c.notes,
      evidenceHash: null,
      visibility: c.visibility,
      checkpointHash: c.checkpoint_hash,
      previousHash: c.previous_hash,
    }));

    let anchor: { registered: boolean; latestHash?: string | null; checkpointCount?: number; matchesOffchain?: boolean; unavailable?: boolean; txHash?: string | null; error?: string | null; retries?: number } = { registered: false, unavailable: !cfg.traceabilityAnchorAddress };
    if (cfg.traceabilityAnchorAddress) {
      try {
        const onchain = await client.readContract({
          address: cfg.traceabilityAnchorAddress,
          abi: traceabilityAbi.abi as Abi,
          functionName: "getProduct",
          args: [keccak256(toBytes(product.id))],
        }) as { latestHash: Hex; checkpointCount: bigint; exists: boolean };
        const onchainHead = onchain.latestHash.toLowerCase();
        const offchainHead = product.latest_hash ? `0x${product.latest_hash.replace(/^0x/, "")}`.toLowerCase() : `0x${"0".repeat(64)}`;
        const expectedCount = Number(product.checkpoint_count) + 1; // the initial product commitment is checkpoint one
        anchor = {
          registered: onchain.exists,
          latestHash: onchain.exists ? onchain.latestHash : null,
          checkpointCount: Number(onchain.checkpointCount),
          matchesOffchain: onchain.exists && Number(onchain.checkpointCount) === expectedCount && onchainHead === offchainHead,
          txHash: product.anchor_tx_hash ?? null,
          error: product.anchor_error ?? null,
          retries: Number(product.anchor_retries),
        };
      } catch {
        anchor = { registered: false, unavailable: true };
      }
    }

    return {
      product: {
        id: product.id,
        name: product.name,
        description: product.description,
        quantity: Number(product.quantity),
        unit: product.unit,
        originCountry: product.origin_country,
        createdAt: Number(product.created_at),
        initialCheckpointHash: checkpoints[0]?.previous_hash ?? product.latest_hash ?? null,
      },
      anchor,
      checkpoints: publicCheckpoints,
    };
  });

  app.post("/api/products/:productId/checkpoints", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    const user = await currentUser(req);
    if (!user) return reply.code(401).send({ error: "Not signed in" });
    const productId = (req.params as { productId: string }).productId;
    const body = CheckpointBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Invalid checkpoint", details: body.error.flatten().fieldErrors });

    const product = await one<{ id: string; deal_id: string; exporter: string; importer: string; checkpoint_count: string; latest_hash: string | null }>(
      db, "SELECT * FROM products WHERE id = ?", [productId],
    );
    if (!product) return reply.code(404).send({ error: "Product not found" });
    const u = user.toLowerCase();
    if (u !== product.exporter && u !== product.importer) {
      return reply.code(403).send({ error: "Only the exporter or importer can add checkpoints" });
    }

    const sequence = Number(product.checkpoint_count) + 1;
    const previousHash = product.latest_hash ?? null;
    const checkpointHash = createHash("sha256").update(`${productId}:${sequence}:${previousHash ?? ""}:${Date.now()}`).digest("hex");
    const now = Math.floor(Date.now() / 1000);

    try {
      await exec(
        db,
        `INSERT INTO product_checkpoints (product_id, sequence, type, previous_hash, checkpoint_hash, actor, visibility, notes, location, country_code, anchored, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, FALSE, ?)`,
        [productId, sequence, body.data.type, previousHash, checkpointHash, u, body.data.visibility, body.data.notes ?? null, body.data.location ?? null, body.data.countryCode ?? null, now],
      );
      await exec(
        db,
        "UPDATE products SET latest_hash = ?, checkpoint_count = ?, updated_at = ? WHERE id = ?",
        [checkpointHash, sequence, now, productId],
      );
    } catch {
      return reply.code(409).send({ error: "Checkpoint could not be saved" });
    }

    return reply.code(201).send({ ok: true, checkpoint: { id: sequence, previousHash, checkpointHash, actor: u, createdAt: now } });
  });

  // ───────── public tracking ─────────

  app.get("/api/track/:token", async (req, reply) => {
    const token = (req.params as { token: string }).token;
    if (!/^[a-f0-9]{64}$/.test(token)) return reply.code(400).send({ error: "Invalid tracking token" });

    const product = await one<{ id: string; deal_id: string; tracking_token: string; exporter: string; importer: string; name: string; description: string | null; quantity: string; unit: string; origin_country: string | null; latest_hash: string | null; checkpoint_count: string; registered: number; created_at: string }>(
      db, "SELECT * FROM products WHERE tracking_token = ?", [token],
    );
    if (!product) return reply.code(404).send({ error: "Tracking record not found" });

    const checkpoints = await rows<{ sequence: string; type: string; previous_hash: string | null; checkpoint_hash: string; actor: string; visibility: string; location: string | null; country_code: string | null; notes: string | null; created_at: string }>(
      db,
      "SELECT * FROM product_checkpoints WHERE product_id = ? ORDER BY sequence ASC",
      [product.id],
    );

    let anchor: { registered: boolean; latestHash?: string | null; checkpointCount?: number; matchesOffchain?: boolean; unavailable?: boolean } = { registered: false, unavailable: !cfg.traceabilityAnchorAddress };
    if (cfg.traceabilityAnchorAddress) {
      try {
        const onchain = await client.readContract({
          address: cfg.traceabilityAnchorAddress,
          abi: traceabilityAbi.abi as Abi,
          functionName: "getProduct",
          args: [keccak256(toBytes(product.id))],
        }) as { latestHash: Hex; checkpointCount: bigint; exists: boolean };
        const offchainHead = product.latest_hash ? `0x${product.latest_hash.replace(/^0x/, "")}`.toLowerCase() : `0x${"0".repeat(64)}`;
        anchor = {
          registered: onchain.exists,
          latestHash: onchain.exists ? onchain.latestHash : null,
          checkpointCount: Number(onchain.checkpointCount),
          matchesOffchain: onchain.exists
            && Number(onchain.checkpointCount) === Number(product.checkpoint_count) + 1
            && onchain.latestHash.toLowerCase() === offchainHead,
        };
      } catch {
        anchor = { registered: false, unavailable: true };
      }
    }

    return {
      product: {
        name: product.name,
        description: product.description,
        quantity: Number(product.quantity),
        unit: product.unit,
        originCountry: product.origin_country,
        createdAt: Number(product.created_at),
      },
      anchor,
      checkpoints: checkpoints.filter((c) => c.visibility === "public").map((c) => ({
        type: c.type,
        eventAt: Number(c.created_at),
        actor: c.actor,
        location: c.location,
        countryCode: c.country_code,
        notes: c.notes,
        evidenceHash: null,
        checkpointHash: c.checkpoint_hash,
        previousHash: c.previous_hash,
      })),
    };
  });

  return app;
}