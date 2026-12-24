// Records the parallel V2 deployment without modifying the V1 manifest.
// Usage: node scripts/record-v2-deployment.mjs 80002
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const chainId = process.argv[2];
if (!/^\d+$/.test(chainId ?? "")) throw new Error("usage: node scripts/record-v2-deployment.mjs <chainId>");

const runPath = resolve(root, `contracts/broadcast/DeployV2.s.sol/${chainId}/run-latest.json`);
const run = JSON.parse(readFileSync(runPath, "utf8"));
const creates = run.transactions.filter((tx) => tx.transactionType === "CREATE");
const byName = Object.fromEntries(creates.map((tx) => [tx.contractName, tx]));
const required = ["IdentityArbiterRegistry", "ArbiterSelectionVRF", "TradeEscrowV2", "TraceabilityAnchor"];
for (const name of required) {
  if (!byName[name]?.contractAddress || !byName[name]?.hash) {
    throw new Error(`DeployV2 broadcast is missing CREATE transaction for ${name}`);
  }
}
const receipt = (hash) => run.receipts.find((item) => item.transactionHash.toLowerCase() === hash.toLowerCase());
const deploymentBlocks = Object.fromEntries(required.map((name) => {
  const item = receipt(byName[name].hash);
  if (!item?.blockNumber) throw new Error(`Missing receipt for deployment transaction ${byName[name].hash}`);
  return [name, Number(BigInt(item.blockNumber))];
}));
const explorers = { 80002: "https://amoy.polygonscan.com", 31337: "" };
const manifest = {
  chainId: Number(chainId),
  deployed: true,
  registry: byName.IdentityArbiterRegistry.contractAddress,
  selector: byName.ArbiterSelectionVRF.contractAddress,
  escrow: byName.TradeEscrowV2.contractAddress,
  traceabilityAnchor: byName.TraceabilityAnchor.contractAddress,
  // The backend V2 indexer must start at the V2 escrow deployment, not the earlier registry deployment.\n  startBlock: deploymentBlocks.TradeEscrowV2,\n  deploymentBlocks,
  deployer: byName.IdentityArbiterRegistry.transaction.from,
  txHashes: Object.fromEntries(required.map((name) => [
    ({ IdentityArbiterRegistry: "registry", ArbiterSelectionVRF: "selector", TradeEscrowV2: "escrow", TraceabilityAnchor: "traceabilityAnchor" })[name],
    byName[name].hash,
  ])),
  explorer: explorers[chainId] ?? "",
  recordedAt: new Date().toISOString(),
};
const json = JSON.stringify(manifest, null, 2) + "\n";
for (const path of ["deployments/v2", "backend/deployments/v2", "frontend/src/deployments/v2"]) {
  const dir = resolve(root, path);
  mkdirSync(dir, { recursive: true });
  writeFileSync(resolve(dir, `${chainId}.json`), json);
}
console.log(json);
console.log("Set these deployment values in the existing Render/Vercel services:");
console.log(`V2_ESCROW_ADDRESS=${manifest.escrow}`);
console.log(`V2_START_BLOCK=${manifest.startBlock}`);
console.log(`NEXT_PUBLIC_ESCROW_V2_ADDRESS=${manifest.escrow}`);
console.log(`IDENTITY_ARBITER_REGISTRY_ADDRESS=${manifest.registry}`);
console.log(`NEXT_PUBLIC_IDENTITY_ARBITER_REGISTRY_ADDRESS=${manifest.registry}`);
console.log(`TRACEABILITY_ANCHOR_ADDRESS=${manifest.traceabilityAnchor}`);
console.log(`NEXT_PUBLIC_TRACEABILITY_ANCHOR_ADDRESS=${manifest.traceabilityAnchor}`);
