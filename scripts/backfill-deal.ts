#!/usr/bin/env node
// One-time targeted backfill: index a single DealOpened event from a
// specific transaction hash into the deals table without touching the
// global indexer cursor.
//
// Usage:
//   BACKEND_URL=... DATABASE_URL=... RPC_URL=... CHAIN_ID=80002 \
//     node --experimental-strip-types scripts/backfill-deal.ts \
//     0xaa3e80a39effd010dea18fa9cbf547e413e267c57583dd5e9201568b2e03fd57
//
// The script loads configuration the same way the backend server does
// (loadConfig from backend/src/config.js), so all environment variables
// and deployment files are honored. It does NOT modify the indexer cursor
// (last_block / last_hash in the kv table). The normal indexer can later
// process the same event safely because INSERT IGNORE skips already-present
// rows. Running the script twice is a no-op.

import { createPublicClient, http } from "viem";
import { loadConfig } from "../backend/src/config.js";
import { createPool } from "../backend/src/db.js";
import { backfillDeal } from "../backend/src/backfill.js";

const txHash = process.argv[2];
if (!txHash || !/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
  console.error("Usage: node --experimental-strip-types scripts/backfill-deal.ts <tx-hash>");
  console.error("  <tx-hash>: 66-character hex transaction hash (0x-prefixed)");
  process.exit(1);
}

async function main(): Promise<void> {
  const cfg = loadConfig();
  const pool = createPool(
    cfg.databaseUrl,
    cfg.databaseSsl,
    cfg.databaseAllowPublicKeyRetrieval,
    cfg.databaseSslRejectUnauthorized,
  );
  const client = createPublicClient({
    chain: cfg.chain,
    transport: http(cfg.rpcUrl),
  });

  try {
    console.log(
      `Backfilling deal from tx ${txHash} on chain ${cfg.chain.name} (${cfg.chain.id}) ...`,
    );
    console.log(`  Escrow: ${cfg.deployment.escrow}`);

    const result = await backfillDeal(pool, client, cfg.deployment.escrow, txHash);

    if (result.inserted) {
      console.log(`\n  ✔ Deal ${result.dealId} indexed from transaction ${txHash}`);
    } else {
      console.log(`\n  ℹ Deal ${result.dealId} already present in database (idempotent skip)`);
    }
  } finally {
    await pool.end();
  }
}

main().catch((err: Error) => {
  console.error(`\n✘ Backfill failed: ${err.message}`);
  process.exit(1);
});
