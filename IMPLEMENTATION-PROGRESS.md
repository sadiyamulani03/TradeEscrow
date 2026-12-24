# TradeEscrow implementation progress

## Implemented in this working source

### One TradeEscrow application
- The application has one primary deal-creation entry point at `/deals/new` and one canonical assigned-deal detail route.
- The separate neutral-arbiter navigation and duplicate homepage call-to-action were removed. Old internal URLs redirect for compatibility; there is no separate user-facing V1/V2 product.
- Existing deployed escrow deals remain on their original immutable contract and continue to use the existing deal reader and database. New neutral-assignment deals use the new contract address within the same application.

### Identity and neutral arbiter assignment
- A trusted provider-derived stable subject maps to one privacy-preserving DID; the database uniqueness constraint prevents a provider subject from registering twice.
- One DID can have multiple separately reviewed roles: importer, exporter and arbiter. A wallet is an access credential, not a person identity.
- Additional wallets require a fresh SIWE signature off-chain and a two-party on-chain link acceptance flow.
- Role claims require provider-issued opaque credential references, private evidence-vault references and a future expiry. Independent reviewers approve or reject each role; reviewers cannot review their own identity.
- Rejected, suspended and revoked roles cannot be silently restored by another provider sync. Expired roles require fresh provider evidence and review.
- Public `did:web` resolution is implemented at `/users/:subjectHash/did.json`. The document contains only the DID identifier; linked wallets, roles, provider references and evidence are not exposed.
- The on-chain registry stores DID hashes, role commitments and expiry, not identity documents or personal data.
- Deal requests require approved exporter/importer roles and reject parties that share a DID. Neither party supplies or chooses an arbiter.
- The selector snapshots the vetted arbiter pool, filters by role, availability, capacity, skills and DID-scoped conflicts, then uses Chainlink VRF v2.5 randomness and rechecks eligibility before reserving capacity.

### Contract and indexer compatibility
- The original escrow contract remains unchanged for existing deals; the neutral-assignment escrow is deployed separately because Solidity deployments are immutable.
- Both contract histories are indexed into the existing MySQL database. Source contract addresses are retained on indexed events, deals and lifecycle notifications.
- Reorg recovery is scoped by contract cursor and preserves the originating contract address.
- Dashboard, activity and notification links route to the correct contract reader using the source address.
- Database changes are additive migrations; no replacement database or hosting service is introduced.

### Product traceability
- The traceability anchor verifies exporter registration against an existing deal on either escrow contract.
- Product registration and checkpoints are anchored as hashes; off-chain records retain the detailed journey and private data.
- The public tracking API compares the on-chain checkpoint head/count with the off-chain hash chain and reports integrity status.
- Amoy deployment now requires the legacy escrow address so the anchor can verify existing deals, and requires independent registry governance.

### Notifications
- Durable email/SMS/FCM delivery queue with verified, consented, enabled contacts, idempotent delivery rows, bounded retries and recovery of stale sending claims.
- Email/SMS contact verification uses expiring HMAC-protected codes, attempt limits and resend throttling.
- Resend and MSG91 transports are implemented. Browser push enrollment remains disabled until a compatible browser subscription integration is configured; the server-side FCM transport alone is not presented as live browser push.

## Remaining production gates

- Configure and onboard a real trusted identity-proofing provider. The generic HTTPS adapter is fail-closed until its endpoint, API key, issuer, subject-hash secret and permanent DID domain are supplied.
- Point the permanent DID hostname to the existing backend service or route the DID document path to it.
- Configure independent reviewer wallets in the existing backend and on-chain registry. The registry owner must be a governance wallet independent of identity subjects.
- Create/fund the Chainlink VRF v2.5 subscription and add the deployed selector as a consumer.
- Deploy the identity registry, selector, neutral-assignment escrow and traceability anchor to Polygon Amoy. No deployment transaction has been submitted.
- Configure the printed contract addresses and start block in the existing Render and Vercel services; preserve their current database and project identities.
- Configure Resend/MSG91 credentials for live notifications. Browser push requires a completed browser subscription flow.
- Run end-to-end Amoy tests with real reviewer wallets, verified role records, eligible arbiter pool and funded VRF.

## Verification and release state

- GitHub Actions run #318 passed frontend, backend and contracts jobs on the merged `main` commit `ac78896939ced5b4f372b4964deb945acc13c567`.
- PR #16 was merged into `main` on 24 December 2026. The unified implementation is now present on the default branch.
- Vercel reported a team-level Free-plan deployment limit (more than 100 deployments in 24 hours) for the production project `tradeescrow-dapp`; the main-branch deployment was therefore not created. Existing preview deployments were marked Ready, but they are not the production alias.
- Render production deployment and live backend health could not be independently confirmed from the available integration. Do not claim that Render has deployed the new main commit.
- No on-chain deployment transaction has been submitted; new contract addresses, reviewer governance, trusted identity provider and funded VRF subscription remain external release gates.

The application must remain fail-closed for new neutral-assignment deals until the identity provider, reviewer governance, contract deployment and VRF subscription are configured and verified.
