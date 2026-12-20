# TradeEscrow

Non-custodial stablecoin escrow for cross-border trade. An importer's payment is locked in a smart contract and released only when the goods are accepted, refunded if nothing ships, or split by an arbiter if the two sides disagree. No bank and no middleman ever holds the money.

**Maintainer:** [@sadiyamulani03](https://github.com/sadiyamulani03)

**Status:** working prototype for a test network (Polygon Amoy, chain 80002). The token is a mock with no value. The contracts are not audited. See [docs/KNOWN-LIMITATIONS.md](docs/KNOWN-LIMITATIONS.md).

## How a deal ends

| Situation | Outcome |
|---|---|
| Exporter ships, importer approves | Exporter is paid **immediately** (minus fee) |
| Importer says nothing | After the inspection window, anyone can release payment to the exporter |
| Nothing ships by the deadline | Importer takes a full refund, no fee |
| They disagree | Arbiter splits the money by percentage (0 to 100%) |
| Arbiter never rules | Anyone can settle 50/50 after the arbiter window |

The owner can pause **new** deals and set the fee for **new** deals (hard cap 3%, snapshotted per deal). No function exists that moves, freezes or redirects money already in a deal.

## What's in the repo

```
contracts/    Solidity 0.8.20, Foundry, OpenZeppelin 5   TradeEscrow, MockDDSC
backend/      Fastify, TypeScript, viem, MySQL 8         event indexer, REST API, wallet sign-in
frontend/     Next.js 16, React 19, Tailwind 4, wagmi    dashboard, deal wizard, deal page, public activity feed
scripts/      deploy recorder, local demo, smoke test
deployments/  one JSON per chain: the single source of truth for addresses
docs/         architecture, security, deployment, demo script, pitch
```

## Run it locally (about 5 minutes)

Requires Node 22.13+ and [Foundry](https://book.getfoundry.sh/getting-started/installation).

```bash
npm install
(cd contracts && npm install)

# terminal 0: MySQL 8 (or use any MySQL 8 server you already have)
docker compose up -d mysql

# terminal 1: a local chain
npm run chain:local

# terminal 2: deploy, then run a happy-path and a dispute-path deal on it
npm run deploy:local
CHAIN_ID=31337 npm run demo

# terminal 3: API
cd backend
CHAIN_ID=31337 RPC_URL=http://127.0.0.1:8545 JWT_SECRET=$(openssl rand -hex 32) \
DATABASE_URL=mysql://tradeescrow:tradeescrow@127.0.0.1:3306/tradeescrow npm run dev

# terminal 4: website
cd frontend
NEXT_PUBLIC_CHAIN_ID=31337 npm run dev      # http://localhost:3000
```

Point MetaMask at `http://127.0.0.1:8545` (chain 31337) and import one of Anvil's well-known dev keys to try the UI. Never use those keys anywhere that holds value.

## Tests

Run the relevant checks from the repository root:

```bash
npm run contracts:test
npm run contracts:coverage
npm test
npm run typecheck && npm run build
npm run smoke
```

### Recorded contract-test evidence

The execution evidence captured for this project records the following results:

| Test area | Recorded result |
|---|---|
| Foundry contract suite | 44 passed, 0 failed, 0 skipped |
| Fuzz testing | Three displayed fuzz tests completed with 512 runs each |
| Invariant testing | 128 invariant runs and 8,192 calls; both displayed invariants passed |
| Line coverage | 90.29% |
| Statement coverage | 91.58% |
| Branch coverage | 98.36% |
| Function coverage | 92.73% |

The test suite total above is the executed result shown in the captured terminal output. Older project documentation referred to 45 tests and 100% coverage; those figures are not the results recorded in this execution evidence. Fuzz runs and invariant calls are additional execution metrics, not extra tests to add to the 44-test total.

Backend and frontend test commands are also provided above. Their results should be reported only with output captured from the exact submitted commit and project directory. A test run from a different working copy is not evidence for this revision.

## Manual workflow verification

The following table records only the manual outcomes supported by the available application screenshots. Items marked **Not verified** require a separate demonstration before they can be reported as passed.

| ID | Scenario | Expected result | Recorded observation |
|---|---|---|---|
| T01 | Exporter opens a deal | Deal appears as Unfunded | Deal creation is visible in the transaction history. |
| T02 | Importer funds the deal | Funds are locked; state becomes Funded | Importer funding and the locked-deal state are visible in the transaction history. |
| T03 | Exporter marks the deal as shipped | Evidence hash is recorded; state becomes Shipped | Shipment marking and shipping evidence are visible in the deal history. |
| T04 | Importer approves the goods | Funds are released to the exporter | Approval and the settled/Paid Out state are visible. |
| T05 | No shipment by the deadline | Importer can reclaim the funds | Not verified in the available screenshot evidence. |
| T06 | A party raises a dispute | State becomes Disputed | Disputed state is visible in the deployed application. |
| T07 | Arbiter resolves a 40/60 dispute | Split settlement is recorded | Arbiter resolution and settlement state are visible; the exact 40/60 split is not independently verified. |
| T08 | Arbiter timeout | 50/50 settlement becomes available | Not verified in the available screenshot evidence. |

These are screenshot-based observations, not a claim that every scenario has been independently re-executed on every deployment. In particular, T05, T07's exact percentage split, and T08 need additional transaction-level evidence before being marked fully verified.

## Deploy to Polygon Amoy

For a production backend connected to an already-deployed contract, set `START_BLOCK` to the contract’s actual deployment block. The backend now refuses to start a production indexer with `startBlock: 0`, which would otherwise scan unrelated chain history. Do not guess this value; obtain it from the deployment transaction on the chain explorer.

Step by step in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md): fund a deployer with test POL, run `npm run deploy:amoy`, put the API on Render and the site on Vercel.

## Choices worth knowing

- **MySQL 8 is the only database.** It stores indexed chain events, derived deal rows, sign-in nonces and private deal notes (schema: [docs/DATABASE.md](docs/DATABASE.md), `backend/db/schema.sql`). Deal data is a cache: wipe it and the indexer rebuilds every deal from the chain. Money amounts are exact `DECIMAL(30,0)` values, never floats.
- **The server can't move funds.** It holds no private key and sends no transactions. Wallets sign everything in the browser.
- **Truth comes from the chain.** The deal page reads state directly from the contract. The indexer only powers lists, history and totals, and `/api/deals/:id` reports whether it agrees with the chain.
- **Chain-agnostic.** Switching chain is configuration (`CHAIN_ID`, `deployments/<id>.json`), not code. Amoy, Sepolia, Base Sepolia and local Anvil are wired in.

Signing in: connect an injected wallet (MetaMask, Rabby, …), Coinbase Wallet, or WalletConnect (when configured). Reown AppKit also supports its configured social and email login methods and can create an embedded wallet. Set `NEXT_PUBLIC_REOWN_PROJECT_ID` in the frontend environment to enable AppKit. Wallet-based private-note access is authenticated separately through Sign-In with Ethereum (SIWE).

Documentation: [Architecture](docs/ARCHITECTURE.md) · [Database](docs/DATABASE.md) · [Security](docs/SECURITY.md) · [Limitations](docs/KNOWN-LIMITATIONS.md) · [Deployment](docs/DEPLOYMENT.md) · [Demo script](docs/DEMO.md) · [Pitch notes](docs/PITCH.md)

## Indexer RPC fallback

The backend supports a primary and an optional secondary RPC provider (`RPC_URL` / `RPC_URL_FALLBACK`). If the primary provider fails, the indexer retries with exponential backoff and transparently fails over to the secondary. RPC outages are never mistaken for chain reorganisations: indexed history is only rewritten when a stored block hash actually differs from the chain.

## Cursor-based pagination

`GET /api/deals` supports an opaque `cursor` parameter for stable, duplicate-free pagination alongside the existing `offset`-based mode (kept for backward compatibility). Maximum page size is 100.

## Deal PDF export

Any deal page has an "Export as PDF" button that uses the browser's print-to-PDF. The printed view shows only deal details (parties, amounts, status, deadlines, hashes, settlement) and hides navigation. Blockchain-verified fields are shown alongside off-chain private notes so the distinction is clear on paper.

## Email notifications (optional)

An email notification interface (`backend/src/email.ts`) is wired in. By default a no-op provider is used -- no email is sent. To enable, set `EMAIL_PROVIDER` to `smtp`, `resend` or `sendgrid` plus the matching `SMTP_*` / `RESEND_*` credentials. Notifications are idempotent (recorded per deal + event) and are only dispatched after the corresponding on-chain event is confirmed. Never commit email credentials.

## Transaction state handling

The frontend tracks each transaction through explicit states: `idle`, `preparing`, `awaiting_wallet`, `submitted`, `confirming`, `confirmed`, `reverted`, `replaced`, `cancelled`, `error`. Wallet rejections, insufficient balance/gas, wrong network, RPC timeouts and failed receipts produce plain-language messages. Success is never reported before a transaction is confirmed on-chain.

## Responsive UI

The frontend includes a collapsible mobile navigation and touch-friendly controls. Verify the landing page, dashboard, deal creation form, deal detail page, activity feed, and wallet connection flow at 320px, 375px, 390px, 768px, and desktop widths. Test both light and dark themes and ensure transaction dialogs remain usable on small screens.

## Report Screenshots

### Project Implementation Screenshots

Chapter 7 — Project Implementation. Captured from the running TradeEscrow prototype (sadiyamulani03/TradeEscrow).

1. Figure 7.1 — Landing page  
   <img src="docs/screenshots/07-implementation/figure-7.1-landing-page.jpg" width="700" alt="TradeEscrow landing page">

2. Figure 7.2 — Exporter dashboard  
   <img src="docs/screenshots/07-implementation/figure-7.2-exporter-dashboard.jpg" width="700" alt="Exporter dashboard">

3. Figure 7.3 — Deal creation  
   <img src="docs/screenshots/07-implementation/figure-7.3-deal-creation.jpg" width="700" alt="Deal creation form">

4. Figure 7.4 — Funded deal  
   <img src="docs/screenshots/07-implementation/figure-7.4-funded-deal.jpg" width="700" alt="Funded deal">

5. Figure 7.5 — Deal details  
   <img src="docs/screenshots/07-implementation/figure-7.5-deal-details.jpg" width="700" alt="Deal details page">

6. Figure 7.6 — Shipment evidence  
   <img src="docs/screenshots/07-implementation/figure-7.6-shipment-evidence.jpg" width="700" alt="Shipment evidence upload">

7. Figure 7.7 — Disputed deal  
   <img src="docs/screenshots/07-implementation/figure-7.7-disputed-deal.jpg" width="700" alt="Disputed deal">

8. Figure 7.8 — Settlement  
   <img src="docs/screenshots/07-implementation/figure-7.8-settlement.jpg" width="700" alt="Deal settlement">

9. Figure 7.9 — Transaction history  
   <img src="docs/screenshots/07-implementation/figure-7.9-transaction-history.jpg" width="700" alt="Transaction history">

10. Figure 7.10 — GitHub repository  
    <img src="docs/screenshots/07-implementation/figure-7.10-github-repository.jpg" width="700" alt="TradeEscrow GitHub repository">

### Software Testing Evidence

Chapter 8 — Software Testing. Captured from the test runs for TradeEscrow (sadiyamulani03/TradeEscrow).

1. Figure 8.1 — Coverage  
   <img src="docs/screenshots/08-testing/figure-8.1-coverage.jpg" width="700" alt="Test coverage report">

2. Figure 8.2 — Foundry fuzz tests  
   <img src="docs/screenshots/08-testing/figure-8.2-foundry-fuzz-tests.jpg" width="700" alt="Foundry fuzz test output">

3. Figure 8.3 — Invariant tests  
   <img src="docs/screenshots/08-testing/figure-8.3-invariant-tests.jpg" width="700" alt="Invariant test output">

4. Figure 8.4 — Backend test output  
   <img src="docs/screenshots/08-testing/figure-8.4-backend-test-output.jpg" width="700" alt="Backend test output">

5. Figure 8.5 — Backend integration output  
   <img src="docs/screenshots/08-testing/figure-8.5-backend-integration-output.jpg" width="700" alt="Backend integration test output">

6. Figure 8.6 — Frontend tests  
   <img src="docs/screenshots/08-testing/figure-8.6-frontend-tests.jpg" width="700" alt="Frontend test output">

7. Figure 8.7 — Typecheck and build  
   <img src="docs/screenshots/08-testing/figure-8.7-typecheck-build.jpg" width="700" alt="Typecheck and build output">

## License

MIT
