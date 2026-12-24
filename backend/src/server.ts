import { createPublicClient, http } from "viem";
import { loadConfig } from "./config.js";
import { createPool, exec } from "./db.js";
import { migrate } from "./migrations.js";
import { Indexer } from "./indexer.js";
import { buildApp } from "./app.js";
import { createFailoverRpcClient } from "./rpc.js";
import { makeNotifier } from "./email.js";
import v2EscrowAbi from "./abi/TradeEscrowV2.json" with { type: "json" };
import { ResendEmailProvider } from "./email.js";
import { FirebasePushProvider, Msg91SmsProvider } from "./providers.js";
import { NotificationDeliveryWorker } from "./notification-delivery.js";
import { HttpIdentityProofingProvider } from "./identity-provider.js";

const cfg = loadConfig();
const identityProofing = cfg.identityProofing ? {
  provider: new HttpIdentityProofingProvider(
    cfg.identityProofing.verifyUrl,
    cfg.identityProofing.apiKey,
    cfg.identityProofing.issuer,
  ),
  subjectHashSecret: cfg.identityProofing.subjectHashSecret,
  didWebDomain: cfg.identityProofing.didWebDomain,
} : undefined;
const pool = createPool(cfg.databaseUrl, cfg.databaseSsl, cfg.databaseAllowPublicKeyRetrieval, cfg.databaseSslRejectUnauthorized);
const primaryClient = createPublicClient({ chain: cfg.chain, transport: http(cfg.rpcUrl) });
const fallbackClient = cfg.rpcUrlFallback ? createPublicClient({ chain: cfg.chain, transport: http(cfg.rpcUrlFallback) }) : null;
const client = createFailoverRpcClient(primaryClient, fallbackClient);

// Email delivery is enabled only when the Resend provider and both credentials are configured.
const emailProvider = cfg.emailProvider === "resend" && cfg.resendApiKey && cfg.resendFromEmail
  ? new ResendEmailProvider(cfg.resendApiKey, cfg.resendFromEmail)
  : null;
if (cfg.emailProvider === "resend" && !emailProvider) {
  throw new Error("EMAIL_PROVIDER=resend requires RESEND_API_KEY and RESEND_FROM_EMAIL");
}
if (cfg.emailProvider !== "none" && cfg.emailProvider !== "resend") {
  throw new Error(`EMAIL_PROVIDER=${cfg.emailProvider} is not implemented; use none or resend`);
}
const emailNotifier = makeNotifier(pool, emailProvider);
const smsProvider = cfg.msg91AuthKey && cfg.msg91FlowTemplateId
  ? new Msg91SmsProvider(cfg.msg91AuthKey, cfg.msg91FlowTemplateId) : null;
if (Boolean(cfg.msg91AuthKey) !== Boolean(cfg.msg91FlowTemplateId)) {
  throw new Error("MSG91 requires both MSG91_AUTH_KEY and MSG91_FLOW_TEMPLATE_ID");
}
let pushProvider: FirebasePushProvider | null = null;
if (cfg.fcmServiceAccountJson) {
  try { pushProvider = new FirebasePushProvider(JSON.parse(cfg.fcmServiceAccountJson)); }
  catch { throw new Error("FCM_SERVICE_ACCOUNT_JSON must contain a valid Firebase service-account JSON object"); }
}
const deliveryWorker = new NotificationDeliveryWorker(pool, {
  email: emailProvider ? { name: emailProvider.name, send: async (to, title, body) => emailProvider.send({ to, dealId: "notification", event: "deal.created", summary: `${title}: ${body}` }) } : null,
  sms: smsProvider,
  push: pushProvider,
});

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
// Tag legacy rows as V1 so independent V1/V2 reorg handling never deletes the other contract's events.
if (cfg.deployment.deployed) {
  await exec(pool, "UPDATE events SET contract_address = ? WHERE contract_address IS NULL", [cfg.deployment.escrow.toLowerCase()]);
  await exec(pool, `UPDATE deals d JOIN (SELECT deal_id, MIN(contract_address) AS contract_address FROM events WHERE name = 'DealOpened' AND contract_address IS NOT NULL GROUP BY deal_id) e ON e.deal_id = d.id SET d.contract_address = e.contract_address WHERE d.contract_address IS NULL`);
}

const indexer = new Indexer(pool, client, {
  escrow: cfg.deployment.escrow,
  startBlock: cfg.deployment.startBlock,
  confirmations: cfg.confirmations,
  chunk: cfg.logChunk,
  reorgDepth: cfg.reorgDepth,
});
const v2Indexer = cfg.v2Deployment ? new Indexer(pool, client, {
  escrow: cfg.v2Deployment.escrow,
  startBlock: cfg.v2Deployment.startBlock,
  confirmations: cfg.confirmations,
  chunk: cfg.logChunk,
  reorgDepth: cfg.reorgDepth,
  abi: v2EscrowAbi as never,
  cursorPrefix: "v2",
  contractAddress: cfg.v2Deployment.escrow,
}) : null;

const app = await buildApp({
  cfg, db: pool, client, indexer, v2Indexer, emailNotifier, identityProofing,
  notificationSetup: {
    sendEmail: emailProvider ? async (to, code) => {
      await emailProvider.send({ to, dealId: "contact-verification", event: "deal.created", summary: `Your TradeEscrow verification code is ${code}. It expires in 10 minutes.` });
    } : undefined,
    sms: smsProvider,
  },
});
(indexer as unknown as { log: unknown }).log = app.log; // route indexer logs through the app logger
if (applied.length) app.log.info({ migrations: applied }, "applied database migrations");

if (cfg.deployment.deployed) {
  indexer.start(cfg.pollMs);
  deliveryWorker.start();
  app.log.info({ escrow: cfg.deployment.escrow, startBlock: cfg.deployment.startBlock }, "V1 indexer started");
} else {
  app.log.warn(`No V1 deployment found for chain ${cfg.chain.id}. API is up; V1 indexer is idle.`);
}
if (v2Indexer) {
  v2Indexer.start(cfg.pollMs);
  app.log.info({ escrow: cfg.v2Deployment?.escrow, startBlock: cfg.v2Deployment?.startBlock }, "V2 indexer started");
}

const shutdown = async () => {
  indexer.stop();
  v2Indexer?.stop();
  deliveryWorker.stop();
  await app.close();
  await pool.end();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await app.listen({ port: cfg.port, host: cfg.host });
