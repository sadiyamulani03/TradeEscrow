// End-to-end demo against any deployed chain: runs a HAPPY path and a DISPUTE path
// and prints explorer links. Usage:
//   CHAIN_ID=80002 RPC_URL=... DEMO_EXPORTER_KEY=0x.. DEMO_IMPORTER_KEY=0x.. DEMO_ARBITER_KEY=0x.. npm run demo
//   CHAIN_ID=31337 npm run demo        (local anvil, uses public dev keys)
import { readFileSync, existsSync } from "node:fs";
import { createPublicClient, createWalletClient, http, keccak256, toHex, formatEther, type Abi, type Chain } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import * as chains from "viem/chains";

const chainId = Number(process.env.CHAIN_ID ?? 80002);
const chain = Object.values(chains).find((c) => (c as Chain).id === chainId) as Chain | undefined;
if (!chain) throw new Error(`Unknown CHAIN_ID ${chainId}`);
const rpc = process.env.RPC_URL ?? chain.rpcUrls.default.http[0]!;

const depFile = new URL(`../deployments/${chainId}.json`, import.meta.url);
if (!existsSync(depFile)) throw new Error(`No deployments/${chainId}.json. Deploy first (see docs/DEPLOYMENT.md).`);
const dep = JSON.parse(readFileSync(depFile, "utf8")) as { escrow: `0x${string}`; token: `0x${string}`; explorer: string };
const art = (n: string) => JSON.parse(readFileSync(new URL(`../contracts/artifacts/${n}.json`, import.meta.url), "utf8")) as { abi: Abi };
const escrowAbi = art("TradeEscrow").abi;
const tokenAbi = art("MockDDSC").abi;

const LOCAL = {
  exporter: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  importer: "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
  arbiter: "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
};
const key = (name: "exporter" | "importer" | "arbiter") => {
  const env = process.env[`DEMO_${name.toUpperCase()}_KEY`];
  if (env) return env as `0x${string}`;
  if (chainId === 31337) return LOCAL[name] as `0x${string}`;
  throw new Error(`Set DEMO_${name.toUpperCase()}_KEY (a throwaway testnet key funded with gas)`);
};

const pub = createPublicClient({ chain, transport: http(rpc) });
const A = { exporter: privateKeyToAccount(key("exporter")), importer: privateKeyToAccount(key("importer")), arbiter: privateKeyToAccount(key("arbiter")) };
const W = Object.fromEntries(Object.entries(A).map(([k, a]) => [k, createWalletClient({ account: a, chain, transport: http(rpc) })])) as Record<keyof typeof A, ReturnType<typeof createWalletClient>>;

const link = (hash: string) => (dep.explorer ? `${dep.explorer}/tx/${hash}` : hash);
async function call(who: keyof typeof A, address: `0x${string}`, abi: Abi, fn: string, args: unknown[], label: string) {
  const hash = await W[who]!.writeContract({ address, abi, functionName: fn, args, account: A[who], chain });
  await pub.waitForTransactionReceipt({ hash });
  console.log(`  ✔ ${label.padEnd(28)} ${link(hash)}`);
}
const esc = (who: keyof typeof A, fn: string, args: unknown[], label: string) => call(who, dep.escrow, escrowAbi, fn, args, label);
const bal = async (a: `0x${string}`) => (await pub.readContract({ address: dep.token, abi: tokenAbi, functionName: "balanceOf", args: [a] })) as bigint;
const fmt = (n: bigint) => (Number(n) / 100).toFixed(2);

async function newDeal(amount: bigint, tag: string) {
  const now = Number((await pub.getBlock()).timestamp);
  const deadline = now + 7 * 86400;
  const salt = keccak256(toHex(`${tag}-${Date.now()}`));
  const args = [A.importer.address, A.arbiter.address, amount, deadline, 3600, salt];
  const id = (await pub.readContract({
    address: dep.escrow, abi: escrowAbi, functionName: "computeDealId",
    args: [A.exporter.address, ...args.slice(0, 2), amount, deadline, 3600, salt],
  })) as `0x${string}`;
  await esc("exporter", "openDeal", args, "exporter opens deal");
  return id;
}

console.log(`\nTradeEscrow demo on ${chain.name} (${chainId})\nescrow ${dep.escrow}\ntoken  ${dep.token}\n`);
for (const k of ["exporter", "importer", "arbiter"] as const) {
  const eth = await pub.getBalance({ address: A[k].address });
  console.log(`${k.padEnd(9)} ${A[k].address}  gas: ${formatEther(eth).slice(0, 8)}`);
  if (eth === 0n) throw new Error(`${k} has no gas. Fund ${A[k].address} from a faucet first.`);
}

const AMOUNT = 250_00n;
await call("importer", dep.token, tokenAbi, "mint", [A.importer.address, 1_000_00n], "importer mints test mDDSC");
await call("importer", dep.token, tokenAbi, "approve", [dep.escrow, 2n ** 255n], "importer approves escrow");

console.log("\n── Happy path: ship → approve → paid immediately");
const t0 = await bal(A.exporter.address);
let id = await newDeal(AMOUNT, "happy");
await esc("importer", "fund", [id], "importer funds (locked)");
await esc("exporter", "markShipped", [id, keccak256(toHex("bill-of-lading-HP-2026-001"))], "exporter marks shipped");
await esc("importer", "approve", [id], "importer approves → paid");
console.log(`  exporter received ${fmt((await bal(A.exporter.address)) - t0)} mDDSC (after 1% fee)   deal ${id}`);

console.log("\n── Dispute path: arbiter splits 40% importer / 60% exporter");
const i0 = await bal(A.importer.address), e0 = await bal(A.exporter.address);
id = await newDeal(AMOUNT, "dispute");
await esc("importer", "fund", [id], "importer funds (locked)");
await esc("exporter", "markShipped", [id, keccak256(toHex("bill-of-lading-HP-2026-002"))], "exporter marks shipped");
await esc("importer", "dispute", [id], "importer disputes");
await esc("arbiter", "resolve", [id, 4000], "arbiter resolves 40/60");
console.log(`  importer net ${fmt((await bal(A.importer.address)) - i0)} (got 100.00 back of the 250.00 locked), exporter +${fmt((await bal(A.exporter.address)) - e0)}   deal ${id}`);
console.log("\nDone. Open the app dashboard with the exporter or importer wallet to see both deals.\n");
