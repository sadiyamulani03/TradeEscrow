# Security

## Verification performed
- **Foundry:** 45 tests. Unit tests for every transition and every revert, fuzz tests (512 runs) for fund conservation and access control, invariant tests (escrow balance always equals the sum of locked deals), a reentrancy attack through a hostile token, and a fee-on-transfer token. 100% line, branch and function coverage.
- **Slither:** 0 high, 0 medium. Remaining notes and why they are accepted:
  - `reentrancy-balance` in `fund`: intentional. The balance-delta check is the fee-on-transfer guard and `fund` is `nonReentrant`.
  - `timestamp`: all windows are at least 5 minutes, so validator timestamp skew of seconds is immaterial.
  - `solc-version 0.8.20`: the listed compiler bugs concern features this code doesn't use. Move to a current 0.8.x before any mainnet deployment.
- **Backend integration tests (83):** real local chain and a real MySQL 8 server. Full deal flows, reorg recovery, sign-in replay/phishing/wrong-chain/wrong-signer rejection, participant-only access, input validation, injection-style input, CORS, rate limiting, config validation, migrations (including concurrent boot), exact storage of the largest possible token amount, transaction rollback, indexer restart recovery, duplicate-suppressed backfill.
- **Dependencies:** `npm audit --omit=dev` reports 0 vulnerabilities at release time.

## Trust model

| Actor | Can | Cannot |
|---|---|---|
| Exporter | open a deal, mark shipped, dispute, cancel (unfunded) | release funds to themselves early, change terms |
| Importer | fund, approve, dispute, reclaim after deadline | take funds back after shipment without the arbiter |
| Arbiter | rule on a **disputed** deal within its window | approve a deal, touch an undisputed deal, move funds outside 0-100% |
| Anyone | trigger time-based settlements (`claimAfterWindow`, `resolveTimeout`) | redirect where funds go: payouts always go to the deal's parties |
| Contract owner | pause **new** deals, set fee/treasury for **new** deals (≤3%) | move, freeze or redirect funds of any existing deal |
| Backend | read, index, store notes | sign or send transactions (it holds no key) |

## Application-layer controls
- Sign-in messages are bound to the site's domain and chain and use single-use server nonces that expire after 10 minutes.
- Session cookie is httpOnly. It uses SameSite=Lax in development and SameSite=None; Secure in production because the Vercel frontend and Render API are on different sites. No token is readable by page scripts.
- CORS allow-list, helmet, rate limits (stricter on sign-in), 32 KB body limit, schema validation on every route, and values are always bound as query parameters, never concatenated into SQL (the one interpolated identifier, the role column, comes from a fixed enum).
- Notes are written with `PUT` + JSON. A cross-site page can't send that without a CORS preflight, which the allow-list rejects. (`logout` is the only cookie-authenticated `POST`.)
- Private notes are visible only to the deal's three addresses.
- The frontend bundle contains only public addresses and chain config.
- RPC failover: a temporary RPC outage is never treated as a chain reorganisation. Indexed history is only rewritten when a stored block hash actually differs from the chain, so an RPC failure can never delete valid indexed data.
- Email notifications: idempotent (recorded per deal + event), only dispatched after the corresponding on-chain event is confirmed, never send private wallet information. Credentials come only from environment variables (`EMAIL_PROVIDER`, `SMTP_*`, `RESEND_*`); no-op by default so nothing is sent until explicitly configured.

## Before real money
Treat this as a checklist, not a claim of readiness:
1. Independent smart-contract audit, plus a bug bounty.
2. Replace the mock token with a regulated stablecoin; review its pause and blacklist behaviour.
3. Multi-party arbitration (e.g. 2-of-3) instead of a single arbiter.
4. Upgrade the compiler, re-run Slither and fuzzing at higher run counts, add formal checks on the settlement maths.
5. Legal review for the corridors you operate in (see KNOWN-LIMITATIONS).
