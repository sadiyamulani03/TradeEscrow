# Reliability and mobile-readiness changes

This update makes a small set of targeted changes without changing the contract ABI or deployed contract addresses.

## Applied changes

- The login page no longer marks a wallet as SIWE-authenticated before the SIWE effect runs. It tracks the wallet address for which a signature attempt has started, preventing duplicate prompts from rerenders/React Strict Mode.
- Indexer reorganisation detection now allows an RPC block lookup failure to surface as an indexer error. A temporary RPC outage is not treated as proof of a reorganisation and no indexed rows are deleted in that case.
- Production backend startup now fails closed when a deployed contract has `startBlock: 0`. Set `START_BLOCK` to the exact contract deployment block before deploying this version.
- Session cookies use `SameSite=Lax` in development and `SameSite=None; Secure` in production to support the cross-site Vercel-to-Render API session.
- The header has an accessible collapsible mobile navigation. Global mobile styles improve tap targets, input sizing, overflow handling, and reduced-motion behaviour.
- README and security documentation now describe the current Reown AppKit + SIWE setup and production indexer configuration.
- RPC failover with exponential backoff: a primary and optional secondary RPC provider (`RPC_URL` / `RPC_URL_FALLBACK`). Transient RPC failures are retried; failover never rewrites indexed history.
- Cursor-based pagination on `GET /api/deals` (stable, duplicate-free) alongside backward-compatible `offset`-based paging; max page size 100.
- Deal PDF export via browser print-to-PDF; blockchain-verified fields distinguished from off-chain notes.
- Email notification interface with a no-op default provider; idempotent, confirmed-events-only delivery. Credentials only from env vars.
- Transaction state machine (`idle` → `preparing` → `awaiting_wallet` → `submitted` → `confirming` → `confirmed`/`reverted`/`replaced`/`cancelled`/`error`) with plain-language messages for wallet rejection, insufficient balance/gas, wrong network, RPC timeout, and failed receipts. Success is never shown before on-chain confirmation.
- File upload validation: max 10 MB, allowed types (PDF, PNG, JPG, TXT), read-error handling, loading state, empty-file rejection. Only a Keccak-256 fingerprint is ever recorded on-chain; the file never leaves the browser.

## Required deployment action

Find the transaction that deployed the currently configured TradeEscrow contract on Polygon Amoy. Copy its block number and set that exact integer as `START_BLOCK` in the Render backend environment. Do not set an estimated value. The three deployment JSON files still contain `startBlock: 0` as a visible reminder that the canonical value has not been established in this source archive. The production guard prevents the backend from silently scanning from genesis.

If the existing MySQL database has already advanced an incorrect cursor, do not blindly reset the cursor or delete tables. Take a database backup first, then use a controlled rebuild procedure that preserves or exports private `deal_meta` records. Blockchain-derived event/deal tables can be reconstructed from the contract deployment block; private notes cannot.

## Manual mobile QA checklist

- [ ] 320px / 375px / 390px viewport: no horizontal page scrolling.
- [ ] Header menu opens, closes, and closes after navigation.
- [ ] Wallet connect control remains reachable beside the menu button.
- [ ] Dashboard deal rows wrap without hiding amount, status, or action text.
- [ ] Deal creation inputs and datetime picker fit the viewport.
- [ ] Deal detail actions and evidence upload remain usable.
- [ ] AppKit modal and wallet approval flow are usable on a mobile browser.
- [ ] Light and dark themes remain readable.
- [ ] Keyboard focus and reduced-motion preferences work.

## Not claimed as complete

This is not a full security audit or proof of production readiness. The frontend/backend test suites and production build must still be run in an environment with dependencies installed. The actual deployment block must be supplied by the project operator.
