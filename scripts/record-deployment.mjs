// Reads forge broadcast output and writes deployments/<chainId>.json (+ the copies the apps read).
// Usage: node scripts/record-deployment.mjs 80002
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const chainId = process.argv[2];
if (!chainId) throw new Error("usage: record-deployment.mjs <chainId>");

const run = JSON.parse(
  readFileSync(resolve(root, `contracts/broadcast/Deploy.s.sol/${chainId}/run-latest.json`), "utf8"),
);
const creates = run.transactions.filter((t) => t.transactionType === "CREATE");
const byName = Object.fromEntries(creates.map((t) => [t.contractName, t]));
if (!byName.TradeEscrow || !byName.MockDDSC) {
  throw new Error("Deploy run did not create both TradeEscrow and MockDDSC (custom TOKEN? edit the file by hand).");
}
const receipt = (hash) => run.receipts.find((r) => r.transactionHash === hash);
const startBlock = Math.min(...creates.map((t) => Number(BigInt(receipt(t.hash).blockNumber))));

const explorers = { 80002: "https://amoy.polygonscan.com", 31337: "" };
const dep = {
  chainId: Number(chainId),
  deployed: true,
  token: byName.MockDDSC.contractAddress,
  escrow: byName.TradeEscrow.contractAddress,
  startBlock,
  deployer: byName.TradeEscrow.transaction.from,
  txHashes: { token: byName.MockDDSC.hash, escrow: byName.TradeEscrow.hash },
  explorer: explorers[chainId] ?? "",
  recordedAt: new Date().toISOString(),
};
const json = JSON.stringify(dep, null, 2) + "\n";
for (const dir of ["deployments", "backend/deployments", "frontend/src/deployments"]) {
  mkdirSync(resolve(root, dir), { recursive: true });
  writeFileSync(resolve(root, dir, `${chainId}.json`), json);
}
console.log(json);
