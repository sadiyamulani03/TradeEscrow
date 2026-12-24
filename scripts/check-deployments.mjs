// Ensure the canonical deployment records and the copies consumed by each app stay in sync.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { resolve, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const canonicalDir = resolve(root, "deployments");
const appDirs = ["backend/deployments", "frontend/src/deployments"];
const canonicalFiles = readdirSync(canonicalDir).filter((name) => /^\d+\.json$/.test(name));

if (canonicalFiles.length === 0) {
  throw new Error("No canonical deployment JSON files were found.");
}

for (const filename of canonicalFiles) {
  const canonicalPath = resolve(canonicalDir, filename);
  const canonical = JSON.parse(readFileSync(canonicalPath, "utf8"));
  if (String(canonical.chainId) !== basename(filename, ".json")) {
    throw new Error(`${filename}: chainId does not match its filename.`);
  }

  for (const dir of appDirs) {
    const copyPath = resolve(root, dir, filename);
    let copy;
    try {
      copy = JSON.parse(readFileSync(copyPath, "utf8"));
    } catch {
      throw new Error(`Missing or invalid deployment copy: ${dir}/${filename}`);
    }
    // Backend keeps the actual indexer start block; the root/frontend V1
    // manifests historically use zero because the frontend does not index logs.
    for (const key of ["chainId", "deployed", "token", "escrow", "explorer"]) {
      if (copy[key] !== canonical[key]) {
        throw new Error(`Deployment mismatch: ${dir}/${filename} field ${key} differs from deployments/${filename}.`);
      }
    }
  }
}

console.log(`Verified ${canonicalFiles.length} deployment record(s) across root, backend, and frontend.`);

const v2CanonicalDir = resolve(canonicalDir, "v2");
if (existsSync(v2CanonicalDir)) {
  const v2Files = readdirSync(v2CanonicalDir).filter((name) => /^\d+\.json$/.test(name));
  for (const filename of v2Files) {
    const canonical = JSON.parse(readFileSync(resolve(v2CanonicalDir, filename), "utf8"));
    if (String(canonical.chainId) !== basename(filename, ".json")
      || !/^0x[0-9a-fA-F]{40}$/.test(canonical.registry ?? "")
      || !/^0x[0-9a-fA-F]{40}$/.test(canonical.selector ?? "")
      || !/^0x[0-9a-fA-F]{40}$/.test(canonical.escrow ?? "")
      || !/^0x[0-9a-fA-F]{40}$/.test(canonical.traceabilityAnchor ?? "")
      || !Number.isSafeInteger(canonical.startBlock) || canonical.startBlock <= 0) {
      throw new Error(`Invalid V2 deployment manifest: deployments/v2/${filename}`);
    }
    for (const dir of appDirs) {
      const copyPath = resolve(root, dir, "v2", filename);
      let copy;
      try {
        copy = JSON.parse(readFileSync(copyPath, "utf8"));
      } catch {
        throw new Error(`Missing or invalid V2 deployment copy: ${dir}/v2/${filename}`);
      }
      if (JSON.stringify(copy) !== JSON.stringify(canonical)) {
        throw new Error(`V2 deployment mismatch: ${dir}/v2/${filename} differs from deployments/v2/${filename}.`);
      }
    }
  }
  console.log(`Verified ${v2Files.length} V2 deployment record(s) across root, backend, and frontend.`);
}
