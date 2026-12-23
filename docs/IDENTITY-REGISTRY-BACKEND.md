# Identity registry backend operations

This branch adds the backend workflow on top of the identity schema foundation in PR #12.

## API

- `GET /api/identity/me` — returns the authenticated wallet's DID, linked wallets and role-credential states. Expired approvals are reported as `expired`.
- `POST /api/identity/verify` — accepts a provider proof only when a trusted `IdentityProofingProvider` is injected into `buildApp`. The production server does not inject a provider by default, so this endpoint deliberately returns `503` until a real provider adapter is configured.
- `POST /api/identity/wallets` — links another wallet after fresh SIWE signature verification, only for an already verified identity.
- `GET /api/identity/reviews/pending` — reviewer-only queue; does not expose evidence references.
- `POST /api/identity/roles/:id/review` — reviewer-only approval/rejection with a mandatory reason. Approval requires an explicit future expiry timestamp.

## Provider integration contract

Implement `IdentityProofingProvider` in `src/identity-provider.ts`. Its `verifyProof` method must validate the provider's signature, issuer, audience, expiry, nonce/replay protection and immutable subject identifier before returning. Do not derive identity from a wallet, email address, display name or frontend-supplied profile fields.

The service HMACs the provider-scoped subject using `subjectHashSecret`, then derives a stable `did:web` identifier under the permanent `didWebDomain`. The raw provider subject is never persisted. Provider-supplied role evidence is stored as pending and cannot grant permissions until an independent reviewer approves it.

The provider adapter must store evidence in a private evidence vault and return only opaque references. Never return raw evidence or evidence references through public APIs. Do not change the subject-hash secret or DID domain after issuance without a planned identity migration.

## Reviewer configuration

Set `IDENTITY_REVIEWER_WALLETS` server-side to a comma-separated allowlist of independently controlled reviewer wallet addresses. An empty value disables role-review APIs. Do not use importer/exporter/arbiter participant wallets as reviewers. A reviewer also cannot review a credential belonging to an identity linked to one of their wallets.

Every decision is committed with an append-only row in `identity_role_review_events` in the same database transaction as the credential state change. Pending-only review prevents a credential from being approved/rejected twice.

## Security boundaries

- One provider-scoped subject maps to one DID; one DID can hold multiple wallets and separate role credentials.
- A wallet can belong to only one identity.
- Wallet signatures prove wallet control only; they do not prove a real-world identity or role.
- The importer/exporter cannot choose or nominate an arbiter. Arbiter admission and neutral deal assignment remain separate work.
- No raw identity data or evidence is stored on-chain.
- Provider verification and reviewer authorization are disabled unless explicitly configured.
