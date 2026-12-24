import { readFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import * as viemChains from "viem/chains";
import type { Chain } from "viem";

const here = dirname(fileURLToPath(import.meta.url));

export interface Deployment {
  chainId: number;
  deployed: boolean;
  token: `0x${string}`;
  escrow: `0x${string}`;
  startBlock: number;
  explorer: string;
}

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "must be a 0x address");

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  HOST: z.string().default("0.0.0.0"),
  CHAIN_ID: z.coerce.number().int().positive().default(80002),
  RPC_URL: z.string().url().optional(),
  RPC_URL_FALLBACK: z.string().url().optional(),
  DATABASE_URL: z.string().regex(/^mysql:\/\//, "must be a MySQL URL like mysql://user:password@host:3306/database"),
  DATABASE_SSL: z.enum(["true", "false"]).default("false"),
  DATABASE_ALLOW_PUBLIC_KEY_RETRIEVAL: z.enum(["true", "false"]).default("false"),
  DATABASE_SSL_REJECT_UNAUTHORIZED: z.enum(["true", "false"]).default("true"),
  JWT_SECRET: z.string().min(32, "JWT_SECRET must be at least 32 characters"),
  CORS_ORIGINS: z.string().default("http://localhost:3000"),
  SIWE_DOMAINS: z.string().default("localhost:3000"),
  CONFIRMATIONS: z.coerce.number().int().min(0).optional(),
  LOG_CHUNK: z.coerce.number().int().positive().default(1000),
  REORG_DEPTH: z.coerce.number().int().positive().default(20),
  POLL_MS: z.coerce.number().int().positive().default(4000),
  AUTH_RATE_LIMIT: z.coerce.number().int().positive().default(10),
  IDENTITY_REVIEWER_WALLETS: z.string().default(""),
  IDENTITY_PROOFING_VERIFY_URL: z.string().url().optional(),
  IDENTITY_PROOFING_API_KEY: z.string().min(16).optional(),
  IDENTITY_PROOFING_ISSUER: z.string().min(1).max(160).optional(),
  IDENTITY_SUBJECT_HASH_SECRET: z.string().min(32).optional(),
  DID_WEB_DOMAIN: z.string().regex(/^(?=.{1,253}$)[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i, "must be a hostname without a scheme or path").refine((domain) => !domain.includes(".."), "must not contain consecutive dots").optional(),
  ESCROW_ADDRESS: address.optional(),
  TOKEN_ADDRESS: address.optional(),
  START_BLOCK: z.coerce.number().int().min(0).optional(),
  // Privy embedded-wallet authentication (server-side only secrets).
  // Set these in the Privy dashboard (Application → API keys / JWKS).
  PRIVY_APP_ID: z.string().optional(),
  PRIVY_JWKS_URL: z.string().url().optional(),
  EMAIL_PROVIDER: z.enum(["none", "smtp", "resend", "sendgrid"]).default("none"),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().positive().optional(),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  SMTP_FROM: z.string().email().optional(),
  RESEND_API_KEY: z.string().optional(),
  RESEND_FROM_EMAIL: z.string().email().optional(),
  MSG91_AUTH_KEY: z.string().optional(),
  MSG91_FLOW_TEMPLATE_ID: z.string().optional(),
  // Push notifications (FCM HTTP v1).
  FCM_SERVICE_ACCOUNT_JSON: z.string().optional(),
  // V2 escrow indexer (parallel versioned contract; does not touch V1).
  V2_ESCROW_ADDRESS: address.optional(),
  V2_START_BLOCK: z.coerce.number().int().min(0).optional(),
  // Traceability anchor (on-chain product checkpoint commitments).
  TRACEABILITY_ANCHOR_ADDRESS: address.optional(),
  IDENTITY_ARBITER_REGISTRY_ADDRESS: address.optional(),
});

export interface Config {
  nodeEnv: "development" | "test" | "production";
  port: number;
  host: string;
  chain: Chain;
  rpcUrl: string;
  rpcUrlFallback: string | null;
  databaseUrl: string;
  databaseSsl: boolean;
  databaseAllowPublicKeyRetrieval: boolean;
  databaseSslRejectUnauthorized: boolean;
  jwtSecret: string;
  corsOrigins: string[];
  siweDomains: string[];
  confirmations: number;
  logChunk: number;
  reorgDepth: number;
  pollMs: number;
  authRateLimit: number;
  identityReviewerWallets: string[];
  identityProofing: {
    verifyUrl: string;
    apiKey: string;
    issuer: string;
    subjectHashSecret: string;
    didWebDomain: string;
  } | null;
  privyAppId: string | null;
  privyJwksUrl: string | null;
  emailProvider: "none" | "smtp" | "resend" | "sendgrid";
  smtpHost: string | null;
  smtpPort: number | null;
  smtpUser: string | null;
  smtpPass: string | null;
  smtpFrom: string | null;
  resendApiKey: string | null;
  resendFromEmail: string | null;
  msg91AuthKey: string | null;
  msg91FlowTemplateId: string | null;
  fcmServiceAccountJson: string | null;
  v2Deployment: { escrow: `0x${string}`; startBlock: number } | null;
  traceabilityAnchorAddress: `0x${string}` | null;
  identityArbiterRegistryAddress: `0x${string}` | null;
  deployment: Deployment;
}

const DEFAULT_CONFIRMATIONS: Record<number, number> = { 31337: 0, 80002: 5 };

export function findChain(chainId: number): Chain {
  const chain = Object.values(viemChains).find((c) => (c as Chain).id === chainId) as Chain | undefined;
  if (!chain) throw new Error(`Unknown CHAIN_ID ${chainId}: not a chain known to viem`);
  return chain;
}

export function loadDeployment(chainId: number, overrides: Partial<Deployment> = {}): Deployment {
  const file = resolve(here, "..", "deployments", `${chainId}.json`);
  const base: Deployment = existsSync(file)
    ? (JSON.parse(readFileSync(file, "utf8")) as Deployment)
    : {
        chainId,
        deployed: false,
        token: "0x0000000000000000000000000000000000000000",
        escrow: "0x0000000000000000000000000000000000000000",
        startBlock: 0,
        explorer: "",
      };
  const merged = { ...base, ...overrides };
  if (overrides.escrow) merged.deployed = true;
  return merged;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid environment: ${msg}`);
  }
  const e = parsed.data;
  const identityProofingFields = [e.IDENTITY_PROOFING_VERIFY_URL, e.IDENTITY_PROOFING_API_KEY, e.IDENTITY_PROOFING_ISSUER, e.IDENTITY_SUBJECT_HASH_SECRET, e.DID_WEB_DOMAIN];
  const identityProofingConfigured = identityProofingFields.every(Boolean);
  if (identityProofingFields.some(Boolean) && !identityProofingConfigured) {
    throw new Error("Identity proofing requires IDENTITY_PROOFING_VERIFY_URL, IDENTITY_PROOFING_API_KEY, IDENTITY_PROOFING_ISSUER, IDENTITY_SUBJECT_HASH_SECRET and DID_WEB_DOMAIN");
  }
  if (identityProofingConfigured && e.NODE_ENV === "production" && new URL(e.IDENTITY_PROOFING_VERIFY_URL!).protocol !== "https:") {
    throw new Error("Identity proofing gateway must use HTTPS in production");
  }
  const reviewerWalletEntries = e.IDENTITY_REVIEWER_WALLETS.split(",")
    .map((wallet) => wallet.trim().toLowerCase())
    .filter(Boolean);
  if (reviewerWalletEntries.some((wallet) => !/^0x[0-9a-f]{40}$/.test(wallet))) {
    throw new Error("IDENTITY_REVIEWER_WALLETS must contain only valid comma-separated wallet addresses");
  }
  if (new Set(reviewerWalletEntries).size !== reviewerWalletEntries.length) {
    throw new Error("IDENTITY_REVIEWER_WALLETS must not contain duplicate wallet addresses");
  }
  const identityReviewerWallets = reviewerWalletEntries;
  const identityProofing = identityProofingConfigured ? {
    verifyUrl: e.IDENTITY_PROOFING_VERIFY_URL!,
    apiKey: e.IDENTITY_PROOFING_API_KEY!,
    issuer: e.IDENTITY_PROOFING_ISSUER!,
    subjectHashSecret: e.IDENTITY_SUBJECT_HASH_SECRET!,
    didWebDomain: e.DID_WEB_DOMAIN!,
  } : null;
  const chain = findChain(e.CHAIN_ID);
  const rpcUrl = e.RPC_URL ?? chain.rpcUrls.default.http[0];
  if (!rpcUrl) throw new Error("RPC_URL is required for this chain");

  const overrides: Partial<Deployment> = {};
  if (e.ESCROW_ADDRESS) overrides.escrow = e.ESCROW_ADDRESS as `0x${string}`;
  if (e.TOKEN_ADDRESS) overrides.token = e.TOKEN_ADDRESS as `0x${string}`;
  if (e.START_BLOCK !== undefined) overrides.startBlock = e.START_BLOCK;
  const deployment = loadDeployment(e.CHAIN_ID, overrides);

  // A deployed production indexer must start at the contract's actual
  // deployment block. Falling back to block zero can trigger an enormous
  // historical scan and leave the service permanently behind.
  if (e.NODE_ENV === "production" && deployment.deployed && deployment.startBlock === 0) {
    throw new Error(
      "START_BLOCK must be set to the actual contract deployment block in production; refusing to index from block zero.",
    );
  }

  const v2Deployment = e.V2_ESCROW_ADDRESS ? { escrow: e.V2_ESCROW_ADDRESS as `0x${string}`, startBlock: e.V2_START_BLOCK ?? 0 } : null;
  if (e.NODE_ENV === "production" && v2Deployment && v2Deployment.startBlock === 0) {
    throw new Error("V2_START_BLOCK must be set to the V2 escrow deployment block in production.");
  }
  if (e.NODE_ENV === "production" && v2Deployment && !e.IDENTITY_ARBITER_REGISTRY_ADDRESS) {
    throw new Error("IDENTITY_ARBITER_REGISTRY_ADDRESS is required when V2 is enabled in production.");
  }
  if (e.NODE_ENV === "production" && v2Deployment && !e.TRACEABILITY_ANCHOR_ADDRESS) {
    throw new Error("TRACEABILITY_ANCHOR_ADDRESS is required when V2 is enabled in production.");
  }
  if (e.NODE_ENV === "production" && v2Deployment && !identityProofing) {
    throw new Error("Trusted identity proofing must be configured before V2 is enabled in production.");
  }
  if (e.NODE_ENV === "production" && v2Deployment && identityReviewerWallets.length === 0) {
    throw new Error("IDENTITY_REVIEWER_WALLETS must contain at least one valid reviewer when V2 is enabled in production.");
  }

  return {
    nodeEnv: e.NODE_ENV,
    port: e.PORT,
    host: e.HOST,
    chain,
    rpcUrl,
    rpcUrlFallback: e.RPC_URL_FALLBACK ?? null,
    databaseUrl: e.DATABASE_URL,
    databaseSsl: e.DATABASE_SSL === "true",
    databaseAllowPublicKeyRetrieval: e.DATABASE_ALLOW_PUBLIC_KEY_RETRIEVAL === "true",
    databaseSslRejectUnauthorized: e.DATABASE_SSL_REJECT_UNAUTHORIZED === "true",
    jwtSecret: e.JWT_SECRET,
    corsOrigins: e.CORS_ORIGINS.split(",").map((s) => s.trim()).filter(Boolean),
    siweDomains: e.SIWE_DOMAINS.split(",").map((s) => s.trim()).filter(Boolean),
    confirmations: e.CONFIRMATIONS ?? DEFAULT_CONFIRMATIONS[e.CHAIN_ID] ?? 5,
    logChunk: e.LOG_CHUNK,
    reorgDepth: e.REORG_DEPTH,
    pollMs: e.POLL_MS,
    authRateLimit: e.AUTH_RATE_LIMIT,
    identityReviewerWallets,
    identityProofing,
    privyAppId: e.PRIVY_APP_ID ?? null,
    privyJwksUrl: e.PRIVY_JWKS_URL ?? null,
    emailProvider: e.EMAIL_PROVIDER ?? "none",
    smtpHost: e.SMTP_HOST ?? null,
    smtpPort: e.SMTP_PORT ?? null,
    smtpUser: e.SMTP_USER ?? null,
    smtpPass: e.SMTP_PASS ?? null,
    smtpFrom: e.SMTP_FROM ?? null,
    resendApiKey: e.RESEND_API_KEY ?? null,
    resendFromEmail: e.RESEND_FROM_EMAIL ?? null,
    msg91AuthKey: e.MSG91_AUTH_KEY ?? null,
    msg91FlowTemplateId: e.MSG91_FLOW_TEMPLATE_ID ?? null,
    fcmServiceAccountJson: e.FCM_SERVICE_ACCOUNT_JSON ?? null,
    v2Deployment,
    traceabilityAnchorAddress: (e.TRACEABILITY_ANCHOR_ADDRESS as `0x${string}` | undefined) ?? null,
    identityArbiterRegistryAddress: (e.IDENTITY_ARBITER_REGISTRY_ADDRESS as `0x${string}` | undefined) ?? null,
    deployment,
  };
}
