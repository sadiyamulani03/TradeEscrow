import { randomBytes } from "node:crypto";
import type { PublicClient } from "viem";
import { parseSiweMessage } from "viem/siwe";
import { exec, one, type Pool } from "./db.js";

const NONCE_TTL_S = 10 * 60;

export async function issueNonce(pool: Pool, now = Math.floor(Date.now() / 1000)): Promise<string> {
  await exec(pool, "DELETE FROM nonces WHERE expires_at < ?", [now]);
  const nonce = randomBytes(16).toString("hex");
  await exec(pool, "INSERT INTO nonces (nonce, expires_at) VALUES (?, ?)", [nonce, now + NONCE_TTL_S]);
  return nonce;
}

/**
 * Nonces are single-use. The DELETE is atomic: if two requests race with the same nonce,
 * only one sees affectedRows = 1, so a nonce can never be accepted twice.
 */
async function consumeNonce(pool: Pool, nonce: string, now: number): Promise<boolean> {
  const row = await one<{ expires_at: number }>(pool, "SELECT expires_at FROM nonces WHERE nonce = ?", [nonce]);
  const res = await exec(pool, "DELETE FROM nonces WHERE nonce = ?", [nonce]);
  return !!row && res.affectedRows === 1 && Number(row.expires_at) >= now;
}

export class AuthError extends Error {}

export async function verifySiwe(opts: {
  db: Pool;
  client: PublicClient;
  message: string;
  signature: `0x${string}`;
  allowedDomains: string[];
  chainId: number;
}): Promise<`0x${string}`> {
  const { db, client, message, signature, allowedDomains, chainId } = opts;
  const parsed = parseSiweMessage(message);
  if (!parsed.address || !parsed.nonce || !parsed.domain) throw new AuthError("Malformed sign-in message");
  if (!allowedDomains.includes(parsed.domain)) throw new AuthError("Sign-in message is for a different site");
  if (parsed.chainId !== chainId) throw new AuthError("Sign-in message is for a different network");

  const now = Math.floor(Date.now() / 1000);
  if (!(await consumeNonce(db, parsed.nonce, now))) throw new AuthError("Sign-in expired. Try again.");

  const ok = await client.verifySiweMessage({
    message,
    signature,
    domain: parsed.domain,
    nonce: parsed.nonce,
    time: new Date(),
  });
  if (!ok) throw new AuthError("Signature does not match this wallet");
  return parsed.address.toLowerCase() as `0x${string}`;
}
