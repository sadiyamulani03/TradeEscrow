import { createPublicClient, http } from "viem";
import { loadConfig } from "./config.js";
import { createPool } from "./db.js";
import { migrate } from "./migrations.js";
import { Indexer } from "./indexer.js";
import { buildApp } from "./app.js";
import { createFailoverRpcClient } from "./rpc.js";
import { makeNotifier } from "./email.js";

const cfg = loadConfig();
const pool = createPool(cfg.databaseUrl, cfg.databaseSsl, cfg.databaseAllowPublicKeyRetrieval, cfg.databaseSslRejectUnauthorized);
const primaryClient = createPublicClient({ chain: cfg.chain, transport: http(cfg.rpcUrl) });
const fallbackClient = cfg.rpcUrlFallback ? createPublicClient({ chain: cfg.chain, transport: http(cfg.rpcUrlFallback) }) : null;
const client = createFailoverRpcClient(primaryClient, fallbackClient);

// Email notifications: when no provider credentials are configured, a no-op
// provider is used so the app boots and runs without sending email.
// Configure EMAIL_PROVIDER + SMTP_* / RESEND_* env vars to enable real sending.
const emailNotifier = makeNotifier(pool, null);

// The database may still be starting when this process boots (docker compose, managed hosts): retry.
async function migrateWithRetry(attempts = 10) {
  for (let i = 1; ; i++) {
    try {
      const applied = await migrate(pool);
      return applied;
    } catch (err) {
      if (i >= attempts) throw err;
      console.error(`database not ready (attempt ${i}/${attempts}): ${(err as Error).message}`);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}
const applied = await migrateWithRetry();

const indexer = new Indexer(pool, client, {
  escrow: cfg.deployment.escrow,
  startBlock: cfg.deployment.startBlock,
  confirmations: cfg.confirmations,
  chunk: cfg.logChunk,
  reorgDepth: cfg.reorgDepth,
});

const app = await buildApp({ cfg, db: pool, client, indexer, emailNotifier });
(indexer as unknown as { log: unknown }).log = app.log; // route indexer logs through the app logger
if (applied.length) app.log.info({ migrations: applied }, "applied database migrations");

if (cfg.deployment.deployed) {
  indexer.start(cfg.pollMs);
} else {
  app.log.warn(`No deployment found for chain ${cfg.chain.id}. API is up; indexer is idle until contracts are deployed.`);
}

const shutdown = async () => {
  indexer.stop();
  await app.close();
  await pool.end();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await app.listen({ port: cfg.port, host: cfg.host });
