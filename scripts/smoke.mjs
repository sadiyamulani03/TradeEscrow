// Post-deploy smoke test. Usage:
//   FRONTEND_URL=https://your-app.vercel.app node scripts/smoke.mjs
//   (BACKEND_URL optional; if set, also checks the API directly)
const front = (process.env.FRONTEND_URL ?? "http://localhost:3000").replace(/\/$/, "");
const back = process.env.BACKEND_URL?.replace(/\/$/, "");
let failed = 0;
const check = async (name, fn) => {
  try { const detail = await fn(); console.log(`  ok   ${name}${detail ? ` (${detail})` : ""}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}: ${e.message}`); }
};
const get = async (url) => { const r = await fetch(url); if (!r.ok) throw new Error(`HTTP ${r.status} from ${url}`); return r; };

console.log(`Smoke test → ${front}`);
await check("landing page renders", async () => { const t = await (await get(front + "/")).text(); if (!t.includes("TradeEscrow")) throw new Error("missing brand"); });
await check("dashboard route renders", async () => { await get(front + "/dashboard"); });
await check("API reachable through the frontend proxy", async () => {
  const c = await (await get(front + "/api/config")).json();
  if (!c.deployed) throw new Error("backend says contracts are not deployed on its chain");
  return `${c.chainName}, escrow ${c.escrow.slice(0, 10)}…`;
});
await check("indexer is healthy", async () => {
  const r = await fetch((back ?? front) + (back ? "/ready" : "/api/config"));
  const j = await r.json();
  const ix = back ? j.indexer : j.indexer;
  if (ix.lastError) throw new Error(ix.lastError);
  return `last block ${ix.lastBlock}, lag ${ix.lag}`;
});
await check("sign-in endpoint issues nonces", async () => {
  const r = await fetch(front + "/api/auth/nonce", { method: "POST" });
  if (!r.ok || !(await r.json()).nonce) throw new Error(`HTTP ${r.status}`);
});
await check("private notes are protected", async () => {
  const r = await fetch(`${front}/api/deals/0x${"00".repeat(32)}/meta`);
  if (r.status !== 401) throw new Error(`expected 401, got ${r.status}`);
});
console.log(failed ? `\n${failed} check(s) failed` : "\nAll checks passed");
process.exit(failed ? 1 : 0);
