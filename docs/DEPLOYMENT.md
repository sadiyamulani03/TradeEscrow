# Deployment: Polygon Amoy + Render + Vercel

You need: Node 22.13+, Foundry, a throwaway deployer wallet, an RPC URL, a MySQL 8 database, and accounts on Render and Vercel.

## 1. Get test gas and an RPC
1. Create a **new, throwaway** wallet for deployment. Never reuse a key that has ever held real funds or appeared in git.
2. Get free test POL for Amoy from the [Polygon faucet](https://faucet.polygon.technology/) (choose Amoy). Repeat for the three demo wallets (exporter, importer, arbiter).
3. Create a free Amoy endpoint at Alchemy, Infura or QuickNode. The public RPC is rate-limited and will make the indexer flaky.

## 2. Deploy the contracts
```bash
export AMOY_RPC_URL="https://polygon-amoy.g.alchemy.com/v2/<key>"
export DEPLOYER_PRIVATE_KEY=0x...        # throwaway key
# optional: export TREASURY=0x...  FEE_BPS=100
npm run deploy:amoy
```
This deploys `MockDDSC` and `TradeEscrow`, then writes `deployments/80002.json` and the copies the backend and frontend read. **Commit those files.** The old broken contract at `0x1774…` and the earlier `0x6111…` deployment are superseded by this one.

## 2A. Deploy the neutral-assignment contracts into the same TradeEscrow application

The original escrow contract is immutable, so existing deals stay on that address. The new neutral-assignment escrow, identity registry, VRF selector and traceability anchor are added to the same application and existing database. Before running the deployment, create and fund a Chainlink VRF v2.5 subscription on Amoy. Choose an independent governance wallet for role review and a controlled owner for traceability administration.

```bash
export AMOY_RPC_URL="https://polygon-amoy.g.alchemy.com/v2/<key>"
export DEPLOYER_PRIVATE_KEY=0x...       # throwaway deployer key
export TOKEN=0x362e7D07DBd944b5D3d96bf7B60Fb8e62E239672
export VRF_SUBSCRIPTION_ID=<your-funded-amoy-subscription-id>
export LEGACY_ESCROW=0x23f270cd9471Ec47Abe0b1fEc7B86f35d02c7d54
# Required: independent governance wallet (not an exporter/importer/arbiter applicant).
export REGISTRY_OWNER=0x...
# Required: controlled wallet or multisig for traceability administration.
export TRACEABILITY_OWNER=0x...
npm run deploy:amoy:v2
```

The command deploys the identity registry, VRF selector, neutral-assignment escrow, and traceability anchor, then records their addresses for the backend and frontend. On Amoy it refuses to deploy unless the existing escrow address and independent governance wallets are configured. It prints the exact environment variable values for the existing Render and Vercel services. It does not alter existing deal records or create new hosting projects.

After deployment:
1. Add the printed selector address as a consumer to the funded VRF subscription.
2. Verify the four contracts on PolygonScan.
3. Configure the printed `V2_ESCROW_ADDRESS`, `V2_START_BLOCK`, `NEXT_PUBLIC_ESCROW_V2_ADDRESS`, `TRACEABILITY_ANCHOR_ADDRESS`, and `NEXT_PUBLIC_TRACEABILITY_ANCHOR_ADDRESS` on the existing services.
4. Configure the trusted identity provider, permanent DID domain and independent reviewer wallets. The `REGISTRY_OWNER` is the initial on-chain reviewer; it must authorize any additional reviewer wallets. Keep `IDENTITY_REVIEWER_WALLETS` in Render aligned with the on-chain reviewer allowlist.
5. Register verified DID hashes and expiring role credentials in the on-chain registry before enabling new deal requests.

## 3. Verify on the explorer (so reviewers can read the code)
Get an API key from Polygonscan/Etherscan (its dashboard shows which chains a key covers), then:
```bash
cd contracts
forge verify-contract <ESCROW_ADDRESS> src/TradeEscrow.sol:TradeEscrow --chain 80002 \
  --etherscan-api-key $POLYGONSCAN_API_KEY \
  --constructor-args $(cast abi-encode "constructor(address,address,uint16)" <TOKEN_ADDRESS> <TREASURY> 100)
forge verify-contract <TOKEN_ADDRESS> src/MockDDSC.sol:MockDDSC --chain 80002 --etherscan-api-key $POLYGONSCAN_API_KEY
```
Flags vary a little between Foundry versions. If the CLI gives you trouble, use `forge flatten src/TradeEscrow.sol` and the explorer's "Verify & Publish" form (compiler 0.8.20, optimizer on, 200 runs, EVM paris).

## 4. MySQL 8 database
Render has no managed MySQL, so create the database on a MySQL host and keep the connection URL:
- **Managed MySQL:** Aiven for MySQL, DigitalOcean Managed MySQL, Amazon RDS for MySQL, Railway's MySQL template. Free tiers and trials change often, so check current terms. These hosts require TLS, so set `DATABASE_SSL=true`.
- **Your own server or VPS:** run `docker compose up -d mysql` (see `docker-compose.yml`) and put a firewall in front of it. Don't expose port 3306 to the internet.

Create an empty database and a user with full rights on it only. The URL looks like `mysql://user:password@host:3306/database` (URL-encode special characters in the password). You don't create tables by hand: the API applies its migrations on first start, and the same schema is in `backend/db/schema.sql` for review.

## 5. API on Render
1. Push the repo to GitHub. In Render choose **New → Blueprint** and select the repo (`render.yaml` is picked up).
2. Set the variables marked `sync: false`:
   - `DATABASE_URL`: the MySQL URL from step 4.
   - `RPC_URL`: your Amoy URL.
   - `SIWE_DOMAINS`: your Vercel host, e.g. `tradeescrow.vercel.app` (host only, no `https://`).
   - `CORS_ORIGINS`: `https://tradeescrow.vercel.app`.
3. Check `https://<service>.onrender.com/ready`. It should say `"ready": true` and show the indexer catching up.

All state lives in MySQL, so redeploys lose nothing. The free plan sleeps when idle; the indexer catches up when it wakes. Use the `starter` plan to keep it awake.

## 6. Website on Vercel
1. **Add New → Project**, import the repo, set **Root Directory** to `frontend`.
2. Environment variables:
   - `NEXT_PUBLIC_CHAIN_ID=80002`
   - `BACKEND_URL=https://<service>.onrender.com`
   - optional `NEXT_PUBLIC_RPC_URL` (your Amoy URL; this is visible in the browser, so use a key restricted to your domain).
3. Deploy. Addresses come from `frontend/src/deployments/80002.json`.

## 7. Smoke test and demo accounts
```bash
FRONTEND_URL=https://tradeescrow.vercel.app npm run smoke

# run both demo deals on Amoy with your three funded demo wallets
CHAIN_ID=80002 RPC_URL=$AMOY_RPC_URL \
DEMO_EXPORTER_KEY=0x... DEMO_IMPORTER_KEY=0x... DEMO_ARBITER_KEY=0x... npm run demo
```
The demo prints an explorer link for every transaction. Open the dashboard with the exporter wallet to see both deals appear.

## Troubleshooting
| Symptom | Cause / fix |
|---|---|
| Banner says contracts aren't deployed | `deployments/80002.json` still has `deployed: false`, or `NEXT_PUBLIC_CHAIN_ID` is wrong |
| Dashboard lists are empty but deal links work | Indexer is behind or the API is asleep. Check `/ready`. Lists and history lag, the deal page doesn't. |
| Sign-in says "different site" | `SIWE_DOMAINS` doesn't match the browser's host exactly |
| Wallet says wrong network | Use the banner's "Switch" button, or add Amoy (chain 80002) manually |
| `/ready` shows `rpc` problem | RPC URL wrong or rate-limited. Use a dedicated key |
| API logs "database not ready" or `/ready` shows `database` | Wrong `DATABASE_URL`, firewall, or a TLS-only host without `DATABASE_SSL=true` |
| Transactions fail with a gas message | The wallet has no test POL |
