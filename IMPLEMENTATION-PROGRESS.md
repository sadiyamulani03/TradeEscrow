# TradeEscrow implementation progress

## Implemented in this working source

### Identity and neutral arbiter assignment
- Parallel V2 identity registry supports a unique reviewer-registered DID hash, multiple DID-scoped role credentials, wallet linking accepted by the new wallet, one arbiter profile per DID, reviewer-managed conflicts, capacity and skill eligibility.
- V2 deal requests require approved exporter/importer credentials and reject parties sharing one DID.
- Neither party submits an arbiter address. `ArbiterSelectionVRF` snapshots the eligible pool and uses Chainlink VRF v2.5 randomness with rejection sampling; it rechecks eligibility before reserving capacity.
- V2 `DealOpened` now carries the VRF request ID so the frontend can follow an asynchronous selection to the resulting deal.
- V1 contract/deal state remains separate and unchanged.

### V2 application integration
- Added a V2 create-deal page with no arbiter input, optional hashed expertise requirements, on-chain request submission, pending-selection monitoring, cancellation, and navigation to the resulting V2 deal.
- Added a V2 deal detail page that reads live V2 contract state and reuses the existing deal-action logic against the V2 address/ABI.
- Added a separate V2 backend indexer with its own cursor and ABI. It indexes V2 deal lifecycle events into the existing deal/activity tables and notification pipeline.
- Added V2 configuration (`V2_ESCROW_ADDRESS`, `V2_START_BLOCK`) and API status/config exposure. Event rows now record their source contract so V1 and V2 reorg rewinds do not delete one another's events.

### Product traceability
- `TraceabilityAnchor` now verifies that product registration is submitted by the exporter and that the parties match an existing V1 or V2 escrow deal.
- The frontend registers each product and anchors the initial checkpoint, then anchors each accepted checkpoint with its predecessor hash.
- The public tracking API reads the anchor contract and compares the on-chain head/count with the complete off-chain checkpoint chain; the public page displays the integrity result.
- Documents, evidence files, private notes and personal data remain off-chain. The anchor contract constructor changed, so any earlier test deployment of that contract must be redeployed.

### Notifications
- Durable email/SMS/FCM delivery queue with verified, consented, enabled contacts, idempotent delivery rows, bounded retries and recovery of stale sending claims.
- Email/SMS contact OTP verification, explicit consent and per-channel preferences; notification settings page added.
- Resend and MSG91 adapters support expiring, HMAC-protected email/SMS verification codes. Firebase Cloud Messaging HTTP v1 adapter remains available for FCM tokens, but browser push subscription is deliberately disabled until a compatible Firebase Messaging/Web Push integration is configured.

## Release blockers / external dependencies

- A generic HTTPS identity-proofing gateway adapter, wallet-bound proof validation and environment configuration are implemented. Trusted provider/gateway onboarding and API credentials are still unavailable, so the endpoint remains fail-closed. One-human/one-DID depends on the configured provider returning a stable, deduplicated subject identifier and enforcing duplicate-person checks.
- V2 is not deployed. It requires a funded Chainlink VRF v2.5 subscription, the selector added as a consumer, reviewer wallet setup, verified DID/role records, an arbiter pool, and the exact V2 escrow deployment block/address in backend and frontend configuration.
- The revised traceability contract requires deployment with `LEGACY_ESCROW` set if V1 deals should also use the anchor. Configure `TRACEABILITY_ANCHOR_ADDRESS` in the backend and `NEXT_PUBLIC_TRACEABILITY_ANCHOR_ADDRESS` in the frontend.
- Local dependency installation, backend/frontend typechecks and builds, all test suites, Foundry compilation and tests, MySQL migrations and both indexers have been run against a local Anvil chain and MySQL 8 and pass (see docs/FINAL-VERIFICATION-REPORT.md). End-to-end tests against Polygon Amoy have not been run and require a live RPC and funded accounts.
- The implementation work is on a draft feature branch / PR. It has not been merged to main, and no Render, Vercel or on-chain deployment has been performed.

## Required release gate

Confirm the latest CI run passes backend/frontend typechecks, all tests, builds and V1/V2 Foundry tests; test both indexers against MySQL 8 and a local chain; onboard the trusted identity provider and publish resolvable did:web documents; deploy V2 and the revised traceability anchor to Amoy; configure the VRF subscription and reviewer/arbiter registry; configure the existing Render/Vercel services; then run full browser-wallet and public-tracking smoke tests. Keep V1 deals on the V1 contract.
