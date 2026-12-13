// Copies ABIs (and bytecode for tests/demo) from forge output into the app packages.
// Run after `forge build`. Generated files are committed so the apps build without Foundry.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const names = ["TradeEscrow", "MockDDSC"];
for (const out of ["backend/src/abi", "frontend/src/lib/abi", "contracts/artifacts"]) {
  mkdirSync(resolve(root, out), { recursive: true });
}
for (const n of names) {
  const j = JSON.parse(readFileSync(resolve(root, `contracts/out/${n}.sol/${n}.json`), "utf8"));
  const abi = JSON.stringify(j.abi, null, 2);
  writeFileSync(resolve(root, `backend/src/abi/${n}.json`), abi);
  writeFileSync(resolve(root, `frontend/src/lib/abi/${n}.json`), abi);
  writeFileSync(
    resolve(root, `contracts/artifacts/${n}.json`),
    JSON.stringify({ abi: j.abi, bytecode: j.bytecode.object }, null, 2),
  );
  console.log("exported", n);
}
