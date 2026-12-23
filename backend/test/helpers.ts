import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:net";
import {
  createPublicClient, createTestClient, createWalletClient, http, keccak256, toHex,
  type Abi, type PublicClient, type WalletClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import mysql from "mysql2/promise";
import type { Config } from "../src/config.js";
import { createPool, parseDatabaseUrl } from "../src/db.js";
import { migrate } from "../src/migrations.js";

const here = dirname(fileURLToPath(import.meta.url));
const art = (n: string) =>
  JSON.parse(readFileSync(resolve(here, `../../contracts/artifacts/${n}.json`), "utf8")) as { abi: Abi; bytecode: `0x${string}` };
export const escrowArt = art("TradeEscrow");
export const tokenArt = art("MockDDSC");

// Well-known public Anvil dev keys. TEST ONLY.
const KEYS = [
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
  "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
  "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a",
] as const;
export const accounts = KEYS.map((k) => privateKeyToAccount(k));
export const [deployer, exporter, importer, arbiter, stranger] = accounts as [
  (typeof accounts)[number], (typeof accounts)[number], (typeof accounts)[number], (typeof accounts)[number], (typeof accounts)[number],
];

function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = createServer();
    s.listen(0, () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => res(p));
    });
    s.on("error", rej);
  });
}

export interface Chain {
  url: string;
  proc: ChildProcess;
  pub: PublicClient;
  test: ReturnType<typeof createTestClient>;
  wallet: (a: (typeof accounts)[number]) => WalletClient;
  escrow: `0x${string}`;
  token: `0x${string}`;
  startBlock: number;
  stop: () => void;
}

export async function startChain(): Promise<Chain> {
  const port = await freePort();
  const proc = spawn(process.env.ANVIL_BIN ?? "anvil", ["--port", String(port), "--silent"], { stdio: "ignore" });
  const url = `http://127.0.0.1:${port}`;
  const pub = createPublicClient({ chain: foundry, transport: http(url) }) as PublicClient;
  for (let i = 0; i < 100; i++) {
    try { await pub.getBlockNumber(); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
    if (i === 99) throw new Error("anvil did not start (is it on PATH? set ANVIL_BIN)");
  }
  const test = createTestClient({ chain: foundry, mode: "anvil", transport: http(url) });
  const wallet = (a: (typeof accounts)[number]) => createWalletClient({ account: a, chain: foundry, transport: http(url) });

  const dw = wallet(deployer);
  const tokenHash = await dw.deployContract({ abi: tokenArt.abi, bytecode: tokenArt.bytecode, account: deployer, chain: foundry });
  const token = (await pub.waitForTransactionReceipt({ hash: tokenHash })).contractAddress!;
  const escrowHash = await dw.deployContract({
    abi: escrowArt.abi, bytecode: escrowArt.bytecode, args: [token, deployer.address, 100], account: deployer, chain: foundry,
  });
  const escrowRcpt = await pub.waitForTransactionReceipt({ hash: escrowHash });
  const escrow = escrowRcpt.contractAddress!;

  // fund importer and approve escrow
  const imp = wallet(importer);
  await pub.waitForTransactionReceipt({
    hash: await imp.writeContract({ address: token, abi: tokenArt.abi, functionName: "mint", args: [importer.address, 50_000_00n], account: importer, chain: foundry }),
  });
  await pub.waitForTransactionReceipt({
    hash: await imp.writeContract({ address: token, abi: tokenArt.abi, functionName: "approve", args: [escrow, 2n ** 255n], account: importer, chain: foundry }),
  });

  return {
    url, proc, pub, test, wallet, escrow, token,
    startBlock: Number(escrowRcpt.blockNumber) - 1,
    stop: () => proc.kill("SIGKILL"),
  };
}

export class Driver {
  constructor(private c: Chain) {}
  private n = 0;

  async send(who: (typeof accounts)[number], fn: string, args: unknown[]) {
    const hash = await this.c.wallet(who).writeContract({
      address: this.c.escrow, abi: escrowArt.abi, functionName: fn, args, account: who, chain: foundry,
    });
    return this.c.pub.waitForTransactionReceipt({ hash });
  }

  async open(amount = 1_000_00n, windowS = 3600, deadlineIn = 7 * 86400): Promise<`0x${string}`> {
    const block = await this.c.pub.getBlock();
    const deadline = Number(block.timestamp) + deadlineIn;
    const salt = keccak256(toHex(`salt-${Date.now()}-${this.n++}`));
    const id = (await this.c.pub.readContract({
      address: this.c.escrow, abi: escrowArt.abi, functionName: "computeDealId",
      args: [exporter.address, importer.address, arbiter.address, amount, deadline, windowS, salt],
    })) as `0x${string}`;
    await this.send(exporter, "openDeal", [importer.address, arbiter.address, amount, deadline, windowS, salt]);
    return id;
  }
  fund = (id: `0x${string}`) => this.send(importer, "fund", [id]);
  ship = (id: `0x${string}`) => this.send(exporter, "markShipped", [id, keccak256(toHex("bill-of-lading"))]);
  approve = (id: `0x${string}`) => this.send(importer, "approve", [id]);
  dispute = (id: `0x${string}`) => this.send(importer, "dispute", [id]);
  resolve = (id: `0x${string}`, bps: number) => this.send(arbiter, "resolve", [id, bps]);
  async warp(seconds: number) {
    await this.c.test.increaseTime({ seconds });
    await this.c.test.mine({ blocks: 1 });
  }
}

export function testConfig(c: Chain, overrides: Partial<Config> = {}): Config {
  return {
    nodeEnv: "test", port: 0, host: "127.0.0.1", chain: foundry, rpcUrl: c.url, databaseUrl: "mysql://unused@localhost/unused", databaseSsl: false, databaseSslRejectUnauthorized: true, databaseAllowPublicKeyRetrieval: false,
    jwtSecret: "test-secret-test-secret-test-secret-123", corsOrigins: ["http://localhost:3000"],
    siweDomains: ["localhost:3000"], confirmations: 0, logChunk: 5, reorgDepth: 5, pollMs: 1000, authRateLimit: 10, identityReviewerWallets: [],
    privyAppId: null, privyJwksUrl: null, rpcUrlFallback: null,
    emailProvider: "none", smtpHost: null, smtpPort: null, smtpUser: null, smtpPass: null, smtpFrom: null, resendApiKey: null, resendFromEmail: null,
    deployment: { chainId: 31337, deployed: true, token: c.token, escrow: c.escrow, startBlock: c.startBlock, explorer: "" },
    ...overrides,
  } as Config;
}

/**
 * A throwaway MySQL database per test file. Needs a MySQL 8 server: set TEST_DATABASE_URL
 * (default mysql://root:root@127.0.0.1:3306, the docker-compose / CI database). The user must be allowed to CREATE/DROP databases.
 */
export async function createTestDb() {
  const base = (process.env.TEST_DATABASE_URL ?? "mysql://root:root@127.0.0.1:3306").replace(/\/$/, "");
  const name = `te_test_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  const admin = await mysql.createConnection({ ...parseDatabaseUrl(base), allowPublicKeyRetrieval: true });
  await admin.query(`CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4`);
  const pool = createPool(`${base}/${name}`);
  await migrate(pool);
  return {
    pool,
    name,
    async drop() {
      await pool.end();
      await admin.query(`DROP DATABASE IF EXISTS \`${name}\``);
      await admin.end();
    },
  };
}
