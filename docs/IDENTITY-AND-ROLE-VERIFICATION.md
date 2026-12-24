# Identity, DID and Role Verification Architecture

## Status

The backend now implements provider-gated DID issuance, SIWE wallet linking, independent role-review workflows, DID document resolution, and on-chain registry synchronization. Production issuance remains disabled until a trusted proofing provider, permanent DID domain, independent reviewers, and contract deployment are configured. Business verification and arbiter admission still depend on real provider evidence and human governance; passing a wallet check alone is never sufficient.

## Goals

- Give each verified natural person one persistent TradeEscrow identity and one DID.
- Allow the same identity to hold more than one role: importer, exporter, and/or arbiter.
- Require evidence and an explicit review decision before a role becomes active.
- Keep identity documents and personal information off-chain.
- Make credentials verifiable, expirable, suspendable, and revocable.
- Avoid treating a wallet address, email address, or social login as proof of a unique real-world person.
- Keep existing wallet-based deal authorization working during migration.

## Identity model

A wallet is an authentication method and a transaction-signing key; it is not the person's identity.

The model separates:

1. **Person identity** — one internal immutable person record, created only after a trusted identity-proofing process.
2. **DID** — a persistent identifier for that person. The DID is not derived from a single wallet address.
3. **Wallet links** — one person may link multiple verified wallet addresses. A wallet may be linked to only one person at a time.
4. **Role applications** — a person may separately apply for importer, exporter, and arbiter roles.
5. **Verifiable credentials** — issued only after a role application is approved. Each credential is scoped to one role and has issuer, issue time, expiry, status, and evidence references.

The uniqueness guarantee is only as strong as the trusted proofing provider. A database uniqueness constraint prevents reuse of the same verified subject reference, but it cannot prove that two unrelated identity-provider accounts belong to different humans. The identity-proofing provider and its duplicate-person controls must be selected before production DID issuance is enabled.

## DID method recommendation

Use **did:web** for the first production-capable implementation, with a dedicated, controlled TradeEscrow identity domain.

Reasons:

- It is a recognized DID method with a deterministic HTTPS resolution model.
- TradeEscrow can publish DID Documents from its own resolver endpoint.
- It does not bind a person's identity to one wallet or chain.
- It supports key rotation and service-endpoint updates through controlled DID Document publication.

Do not invent a did:tradeescrow method. Do not use did:pkh as the person's canonical DID because it identifies a blockchain account and would create separate identifiers when a person uses multiple wallets.

The exact DID domain must be configured and controlled by the project before issuance. A temporary hosting domain or a Vercel preview URL must not become a permanent DID namespace.

## Authentication and wallet linking

- Continue using SIWE for external wallet authentication.
- Continue accepting only wallet addresses verified by the existing authentication flow; never trust a wallet address supplied only in a request body.
- After sign-in, allow a user to request a wallet-link challenge.
- Require a fresh SIWE signature from the wallet being linked.
- Require an authenticated session from the existing identity owner.
- Enforce a unique database constraint on normalized wallet address.
- Provide a wallet unlink operation only when another recovery/authentication method remains and the wallet is not required by an active deal or pending action.
- Never merge two person records based only on matching names, email addresses, or self-asserted claims.

## Identity proofing and one-person/one-DID rule

Before production issuance, select a trusted proofing issuer/provider capable of producing a stable, privacy-preserving subject reference and handling duplicate-person checks.

TradeEscrow should store only:
- Provider/issuer identifier.
- Opaque provider subject reference or keyed hash of that reference.
- Verification result and timestamp.
- Minimal audit metadata needed for disputes and compliance.

Do not store Aadhaar numbers, passport numbers, tax identifiers, raw identity documents, or raw provider tokens in the DID registry. Do not place such data on-chain.

A unique constraint on (proofing_issuer, proofing_subject_hash) ensures that the same verified subject cannot create a second person record in TradeEscrow. The hash must be keyed with a server-side secret, not a plain hash of a low-entropy identifier. The key must be stored in the deployment secret manager and must never be committed.

If a user loses access to a wallet, recovery must be handled through the proofing issuer's recovery process, not by creating a second DID.

### Identity proofing gateway integration

The backend includes an HTTPS server-to-server gateway adapter. Configure `IDENTITY_PROOFING_VERIFY_URL`, `IDENTITY_PROOFING_API_KEY`, `IDENTITY_PROOFING_ISSUER`, `IDENTITY_SUBJECT_HASH_SECRET`, and `DID_WEB_DOMAIN` together; partial configuration prevents startup. The gateway receives the provider proof and authenticated wallet address and must return `verified: true`, the exact configured issuer, a stable opaque `subjectId`, and the same `walletAddress`. Optional role claims must already have been verified by the issuer and include only opaque credential/evidence references.

The gateway must cryptographically bind each proof to the requesting wallet and enforce provider nonce/replay controls. A proof for one wallet cannot be replayed to attach another wallet. Additional wallets must be linked by signing a fresh SIWE message from the new wallet while authenticated with an existing verified wallet. The generic adapter is ready, but a real provider/gateway account and its credentials are still required before identity issuance can be enabled.

### DID Document resolution

A DID such as `did:web:identity.example.com:users:<64-character-subject-hash>` resolves at `https://identity.example.com/users/<64-character-subject-hash>/did.json`. The backend serves this route only when the matching provider-scoped subject exists and remains verified. The returned DID Core document contains only the DID identifier; linked wallets, role claims, provider references, and identity evidence are deliberately excluded from public resolution.

Point the permanent `DID_WEB_DOMAIN` hostname to the existing backend service (or route this path to it through the project's reverse proxy) before enabling issuance. Do not use a preview hostname. The identity page exposes the resolver URL so an owner can verify that their DID document is reachable.

## Role verification

### Exporter

Require applicable business evidence, such as:
- Business registration/incorporation proof.
- Tax/business registration where applicable.
- Business address and authorized representative evidence.
- Evidence that the applicant is authorized to act for the business.

### Importer

Require applicable business evidence, such as:
- Business registration/incorporation proof.
- Import/export authorization such as IEC where applicable to the jurisdiction and activity.
- Business address and authorized representative evidence.

### Arbiter

Arbiter approval is a separate, stricter process. Require:
- Verified person identity.
- Relevant trade, legal, mediation, or domain expertise evidence.
- Conflict-of-interest declaration.
- Agreement to the TradeEscrow rules and decision timelines.
- Explicit admission by the platform's independent arbiter-governance process.

An applicant must never become an eligible arbiter merely by selecting the role in the UI. Importers and exporters must not nominate or select the arbiter for their own dispute.

Role applications have the states: draft, submitted, under_review, approved, rejected, suspended, and revoked. Review decisions must record reviewer identity, timestamp, reason code, and an append-only audit event. Rejected applicants may reapply after the configured remediation period.

## Evidence storage and privacy

Evidence documents must be stored in private object storage with encryption at rest, short-lived signed access URLs, access auditing, retention rules, and deletion workflows. The relational database stores opaque object references, content hashes, MIME type, size, and review metadata only.

Do not store identity evidence in public GitHub, public URLs, deal notes, DID Documents, or public blockchain storage. Do not accept arbitrary remote URLs as evidence because that creates SSRF and data-leak risks.

The project must choose and configure a private storage provider before implementing evidence upload. Until then, role applications must not accept real sensitive document uploads.

## Verifiable credentials

Issue a role credential only after approval. Credential claims should be minimal:
- DID subject.
- Role.
- Issuer DID.
- Issued-at and expiry timestamps.
- Credential status/revocation reference.
- Jurisdiction or scope where applicable.

Do not put sensitive business or personal documents into the credential. Provide a status-check mechanism so relying parties can detect expired, suspended, or revoked credentials.

The signing key for credential issuance must be held in a secret manager or managed KMS/HSM. It must not be stored in source code, a frontend environment variable, or the general application database.

## On-chain boundary

The first release should keep personal data and full credentials off-chain. On-chain contracts may consume only the minimum eligibility result needed for a specific action, such as an approved participant/arbiter registry entry or a revocable status reference.

The contract must not trust a frontend role flag. Any role required for contract authorization must be enforced by contract state or a verifiable, authenticated authorization mechanism.

### Publishing approved credentials to the V2 registry

The Identity & Roles page now has a reviewer-only synchronization panel. It reads the configured registry, checks whether the DID and role commitment are already present, and asks the connected on-chain reviewer wallet to submit the required transactions. The backend returns only the DID, a linked wallet address, role, expiry, and a SHA-256 commitment; it never returns the provider's credential/evidence references. The commitment is calculated over the versioned canonical tuple `["tradeescrow-role-credential-v1", did, role, issuer, credentialRef, evidenceRef, expiresAt]`. It is an audit commitment to the provider-verified database record, not a substitute for the provider's original proof or independent due diligence.

The registry owner can manage the on-chain reviewer allowlist from the Identity & Roles page. Each reviewer must also be included in the same backend `IDENTITY_REVIEWER_WALLETS` setting on Render; the UI checks both allowlists before a reviewer can synchronize credentials. The frontend must be configured with `NEXT_PUBLIC_IDENTITY_ARBITER_REGISTRY_ADDRESS`, and the backend with `IDENTITY_ARBITER_REGISTRY_ADDRESS`. The V2 deploy recorder prints both values. The first role synchronization for a DID registers its primary wallet and DID hash, then publishes the role commitment. Subsequent roles reuse the registered DID controller. A role already rejected, suspended, or revoked on-chain is deliberately blocked from automatic re-approval; it requires a fresh provider credential and independent off-chain review. Secondary wallets still need the on-chain wallet-link request/acceptance flow before they can transact as that DID.

### On-chain registry enforcement

The V2 `IdentityArbiterRegistry` enforces DID-hash uniqueness, requires a newly linked wallet to accept its own wallet-link request, and checks approved, unexpired role credentials at the point of use. A reviewer cannot approve, suspend, or revoke a role belonging to the reviewer's own registered DID, including through another wallet linked to that DID. Approved credentials can be suspended or permanently revoked. Arbiter profile updates replace the complete expertise set rather than silently retaining skills that were removed from the profile.

These contract controls do not automatically synchronize the off-chain identity database. The registry, reviewer allowlist, identity hashes, and approved role commitments still require a governed on-chain registration/synchronization operation before V2 production use. Do not treat an off-chain approval alone as proof that a wallet is eligible in V2.

## Migration and backward compatibility

- Existing deals and their current exporter, importer, and arbiter addresses remain valid.
- Existing wallet sign-in remains available.
- New identity records are linked to wallets only after proofing and a wallet-link signature.
- New deal creation can progressively require approved role credentials after the policy and contract changes are deployed.
- Do not retroactively rewrite historical deal participants or claim that existing addresses are verified people.
- Do not replace the deployed Polygon Amoy contract until the new contract, migration plan, and compatibility tests are complete.

## Required implementation sequence

1. Select the proofing issuer and confirm its duplicate-person and recovery guarantees.
2. Select and control the permanent DID domain.
3. Select private encrypted evidence storage and retention policy.
4. Define reviewer/governance authority and operational recovery.
5. Add append-only database migrations for people, DIDs, wallet links, role applications, credentials, and audit events.
6. Add authenticated APIs with strict authorization, rate limits, validation, and audit logging.
7. Add private evidence upload and review workflows.
8. Add credential issuance, status, expiry, suspension, and revocation.
9. Add frontend identity and role-management screens.
10. Integrate role eligibility into deal creation and the future arbiter registry.
11. Add tests for duplicate identities, wallet-link takeover, unauthorized review, expired credentials, revocation, and privacy boundaries.

## Security acceptance criteria

- A person cannot create a second DID using the same verified proofing subject.
- A wallet cannot be attached to two people.
- A wallet link requires proof of control by SIWE.
- A role is inactive until an authorized reviewer approves it.
- A user cannot approve their own role application.
- An exporter/importer role cannot implicitly grant arbiter eligibility.
- Credential expiry and revocation are enforced by every relying endpoint.
- Sensitive documents are never publicly accessible and are never written on-chain.
- All reviewer decisions and credential state changes are auditable.
- Existing deals remain operable during the identity migration.
