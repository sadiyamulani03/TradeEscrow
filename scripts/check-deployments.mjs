// Ensure the canonical deployment records and the copies consumed by each app stay in sync.
import { readFileSync, readdirSync } from "node:fs";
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
    if (JSON.stringify(copy) !== JSON.stringify(canonical)) {
      throw new Error(`Deployment mismatch: ${dir}/${filename} differs from deployments/${filename}. Run the deployment recorder or synchronize the records.`);
    }
  }
}

console.log(`Verified ${canonicalFiles.length} deployment record(s) across root, backend, and frontend.`);
