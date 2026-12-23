# Neutral Arbiter Registry and Assignment Architecture

## Purpose

This document defines how TradeEscrow should assign a neutral arbiter to a disputed deal without allowing either the exporter or importer to choose or influence the assignment.

## Current contract constraint

The current escrow contract receives an arbiter address when a deal is opened and stores that address in the deal. The stored address is authorized to resolve the dispute. This means the current contract cannot provide unbiased assignment by changing only the frontend or backend.

A new contract version is required. Existing deployed deals must continue to use the arbiter address already stored in their original contract state.

## Core rules

1. Neither exporter nor importer chooses, nominates, or replaces the arbiter for their own deal.
2. The arbiter is selected only after a dispute is raised.
3. Only active, approved, available arbiters in the registry are eligible.
4. The selection process must be reproducible and independently verifiable.
5. The selection process must exclude conflicts of interest.
6. The selected arbiter must accept the assignment within a defined response window.
7. If the selected arbiter declines, becomes unavailable, or misses the deadline, the system runs a fresh selection.
8. No private key or backend administrator may silently substitute an arbiter.
9. The contract remains the authority for who can submit a final decision.
10. Selection failures must never cause escrow funds to become stuck permanently.

## Arbiter admission

An arbiter must have:
- A verified person identity and DID.
- An approved arbiter credential.
- Evidence of relevant trade, legal, mediation, or domain expertise.
- A signed conflict-of-interest and impartiality declaration.
- Completed platform training and accepted the decision policy.
- An active status and a valid credential at the time of assignment.

The registry should track:
- Arbiter DID and verified wallet(s).
- Credential status and expiry.
- Expertise categories and supported jurisdictions.
- Availability status.
- Current assignment count and capacity.
- Historical completion, response-time, appeal, and reversal metrics.
- Suspension, removal, and reinstatement records.

An importer/exporter credential must never automatically grant arbiter eligibility.

## Conflict-of-interest checks

Before an arbiter can be assigned, exclude:
- The exporter and importer wallet addresses.
- All wallets linked to the exporter and importer DIDs.
- The same verified person as either party.
- A declared employer, business, beneficial-owner, or close-associate relationship where the platform has reliable evidence.
- An arbiter who has already participated in the same deal or its related dispute.
- Suspended, expired, unavailable, over-capacity, or otherwise ineligible arbiters.

The first implementation can enforce identity/DID and wallet conflicts. More advanced business-affiliation checks require reliable verified business relationship data and must not be represented as complete until available.

## Selection mechanism

Use verifiable on-chain randomness, not a backend Math.random call, timestamp, block hash, or a value controlled by the deal creator.

Recommended flow:

1. A party raises a dispute.
2. The new escrow contract enters DisputedPendingArbiter (or an equivalent explicit state).
3. The contract emits a dispute-assignment request.
4. A randomness coordinator requests verifiable randomness from a supported provider such as Chainlink VRF, after confirming the provider supports the selected deployment network and current contract architecture.
5. The random result is combined with a snapshot of eligible registry entries.
6. A deterministic selection algorithm maps the random result to one eligible arbiter.
7. The contract records the selected arbiter and assignment deadline and emits an assignment event.
8. The arbiter accepts the assignment by signing an on-chain transaction.
9. Only the accepted assigned arbiter can submit a ruling during the ruling window.

The eligible set must be fixed for the request or represented by a registry version/hash. Otherwise, registry changes while randomness is pending could make the result ambiguous or manipulable.

The random request must be bound to the chain ID, escrow contract, deal ID, dispute sequence number, and registry snapshot/version to prevent replay across deals or networks.

## Fairness and manipulation resistance

- Do not allow either party to choose the random seed or eligible-set index.
- Do not allow the coordinator to select an arbitrary registry entry after seeing the random result.
- Do not allow a party to cancel and recreate disputes to grind for a preferred arbiter.
- Rate-limit repeated assignment requests at the contract state-machine level.
- Use deterministic rejection sampling or a documented unbiased mapping to avoid modulo bias when mapping randomness to the eligible set.
- Emit enough data for independent verification: request ID, registry version/hash, random request/result reference, selected arbiter, and assignment sequence.
- Keep the registry update process governed and auditable.

A randomness provider does not itself guarantee a neutral registry. Registry admission, identity proofing, conflict data, and governance remain essential trust assumptions.

## Assignment failure and fallback

Define explicit states and deadlines:
- Waiting for randomness.
- Arbiter assigned.
- Awaiting arbiter acceptance.
- Arbiter accepted.
- Awaiting decision.
- Reassignment pending.
- Resolved.
- Timeout fallback.

If randomness delivery fails, retry according to provider guidance without substituting insecure randomness. If an arbiter declines or does not accept, request a new random selection from the eligible set while excluding the previous selection for that dispute.

If no eligible arbiters exist, keep the dispute pending and expose a clear state. A pre-defined governance recovery process may add qualified arbiters, but neither trade party can appoint one. The contract must retain a deterministic timeout settlement path so funds cannot be trapped indefinitely; the settlement policy must be explicit, disclosed before funding, and tested.

## Decision process

For the first release, use one assigned arbiter to match the existing contract's simple resolution model, but require:
- Evidence submission by both parties.
- Evidence submission deadline and immutable evidence hashes.
- A clear response window for the arbiter.
- A reasoned decision reference.
- A valid settlement percentage within the contract's permitted range.
- On-chain enforcement that only the assigned, accepted arbiter can resolve.
- A timeout path if no ruling is submitted.

A later version may add a three-member panel with majority voting, independent random selection, quorum, and an appeal mechanism. Do not add a committee until the single-arbiter workflow is secure and operationally tested.

## Reputation and incentives

Do not use a simple popularity score to select arbiters. Reputation should be transparent, bounded, and resistant to Sybil manipulation. Track objective service metrics separately from party satisfaction. Any stake/bond or slashing mechanism requires an explicit economic and legal design; it should not be introduced as an unexplained penalty.

## Contract migration

- Create a new versioned escrow contract rather than changing the meaning of existing deployed deals.
- Keep the old contract and its original arbiter permissions intact for historical deals.
- The new contract should not accept an arbiter address from the exporter or importer.
- The registry and randomness coordinator must be explicitly configured and replaceable only through documented governance controls.
- Test assignment, rejection, no-response, empty registry, provider failure, duplicate callback, reorg, and timeout paths.
- Deploy and verify on a test network before any production deployment.
- Do not migrate balances by an administrator. Any migration must be user-authorized and separately audited.

## Acceptance criteria

- No deal participant can choose their own arbiter.
- The backend cannot override the on-chain selection.
- Only an approved and active arbiter can be selected.
- Wallet and DID conflicts are excluded.
- Selection is reproducible from published request data and verifiable randomness.
- A registry snapshot prevents eligible-set manipulation during selection.
- Duplicate callbacks and replayed randomness requests cannot assign multiple arbiters.
- A declined or unresponsive arbiter triggers a fresh fair selection.
- No-eligible-arbiter and randomness-provider outage states are visible and recoverable.
- Only the assigned and accepted arbiter can resolve the dispute.
- Existing deals remain resolvable under their original contract rules.
- All state transitions are covered by unit, fuzz, invariant, and integration tests.
