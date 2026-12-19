import mysql, { type Pool, type PoolConnection, type ResultSetHeader } from "mysql2/promise";

export type { Pool, PoolConnection };
/** Anything that can run a query: the pool, or one connection inside a transaction. */
export type Q = Pool | PoolConnection;

export function parseDatabaseUrl(url: string) {
  const u = new URL(url);
  if (u.protocol !== "mysql:") throw new Error("DATABASE_URL must start with mysql://");
  return {
    host: u.hostname,
    port: Number(u.port || 3306),
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: u.pathname.replace(/^\//, "") || undefined,
  };
}

/**
 * MySQL 8 connection pool. The database is a CACHE of on-chain events plus a little
 * off-chain data (sign-in nonces, private deal notes): every deal can be rebuilt from the chain.
 */
export function createPool(url: string, ssl = false, allowPublicKeyRetrieval = false, sslRejectUnauthorized = true): Pool {
  const conn = parseDatabaseUrl(url);
  // MySQL 8's default login (caching_sha2_password) needs either TLS or the server's RSA key for a first login.
  // Fetching that key over plain TCP is only safe on this machine, so it is allowed automatically for localhost
  // and otherwise needs TLS (DATABASE_SSL=true) or an explicit opt-in for a private network.
  const isLocal = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(conn.host);
  return mysql.createPool({
    ...conn,
    ssl: ssl ? { rejectUnauthorized: sslRejectUnauthorized } : undefined,
    allowPublicKeyRetrieval: allowPublicKeyRetrieval || (isLocal && !ssl),
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    charset: "utf8mb4",
    timezone: "Z",
    supportBigNumbers: true,
    bigNumberStrings: false, // BIGINT comes back as number while it is safe; DECIMAL always as string (exact)
    connectTimeout: 10_000,
    enableKeepAlive: true,
  });
}

export async function rows<T = Record<string, unknown>>(q: Q, sql: string, params: unknown[] = []): Promise<T[]> {
  const [r] = await (q as Pool).query(sql, params);
  return r as unknown as T[];
}

export async function one<T = Record<string, unknown>>(q: Q, sql: string, params: unknown[] = []): Promise<T | undefined> {
  return (await rows<T>(q, sql, params))[0];
}

export async function exec(q: Q, sql: string, params: unknown[] = []): Promise<ResultSetHeader> {
  const [r] = await (q as Pool).query(sql, params);
  return r as ResultSetHeader;
}

export async function tx<T>(pool: Pool, fn: (c: PoolConnection) => Promise<T>): Promise<T> {
  const c = await pool.getConnection();
  try {
    await c.beginTransaction();
    const out = await fn(c);
    await c.commit();
    return out;
  } catch (err) {
    await c.rollback().catch(() => {});
    throw err;
  } finally {
    c.release();
  }
}

export async function kvGet(q: Q, k: string): Promise<string | undefined> {
  return (await one<{ v: string }>(q, "SELECT v FROM kv WHERE k = ?", [k]))?.v;
}

export async function kvSet(q: Q, k: string, v: string): Promise<void> {
  await exec(q, "INSERT INTO kv (k, v) VALUES (?, ?) ON DUPLICATE KEY UPDATE v = VALUES(v)", [k, v]);
}

/** JSON columns come back parsed from mysql2; accept either form. */
export function parseJson<T>(v: unknown): T {
  return (typeof v === "string" ? JSON.parse(v) : v) as T;
}
