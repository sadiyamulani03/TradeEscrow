# Notifications and Product Traceability Architecture

## Scope

This document defines the event-driven notification system and end-to-end product/batch traceability model. It does not claim that external notification delivery or supply-chain event capture is already implemented.

# Part A — Notifications

## Current implementation findings

The backend contains an email notification abstraction and an email notification history table. However:
- The server currently constructs the notifier with a null provider, so it uses a no-op sender.
- The indexed chain events are persisted, but the indexer does not enqueue notifications.
- There is no verified contact-address model, notification preference model, push subscription model, or SMS provider integration.
- The current email history key is deal plus event, which is not sufficient for multiple recipients, retries, or multiple channels.

A working notification feature therefore needs recipient/contact verification and a durable delivery pipeline, not only a call to an email API.

## Event sources

Only confirmed on-chain events should trigger notifications for escrow state changes. Do not notify on an unconfirmed transaction submitted by the browser.

Expected events include:
- Deal opened.
- Deal funded.
- Shipment marked.
- Delivery approved.
- Funds released.
- Funds reclaimed/refunded.
- Dispute raised.
- Arbiter assigned.
- Arbiter accepts or declines.
- Arbiter decision recorded.
- Deal completed.

Off-chain events may trigger notifications only after the backend validates the authenticated actor, authorization, payload, and persistence operation. Examples include product checkpoint added, evidence requested, and contact verification completed.

## Architecture: transactional outbox

1. The chain indexer stores each confirmed chain event.
2. In the same database transaction, the backend inserts a notification-outbox row for the event and intended recipients.
3. A background worker claims pending outbox rows using a lease/lock so multiple backend instances cannot deliver the same item concurrently.
4. The worker checks user preferences and verified contact methods.
5. A channel adapter sends email, SMS, browser push, or mobile push.
6. Delivery state, provider message ID, attempt count, next retry time, and sanitized failure reason are recorded.
7. Failed transient deliveries retry with bounded exponential backoff; permanent failures are marked failed and visible to the user.
8. The in-app inbox reads from the same notification records and supports read/unread state.

Do not call an external provider inside the indexer's database transaction. Persist the outbox row first so provider outages cannot stop chain indexing.

## Idempotency and reorg handling

Use a stable event identity such as chain ID + contract address + transaction hash + log index + recipient + channel. Enforce a unique constraint on that identity.

A notification must not be delivered for an event that is later removed by a chain reorganization. The indexer already waits for configured confirmations; outbox creation should happen only after the event is accepted into the confirmed event store. If the indexer rewinds a reorged range, pending outbox rows for removed events must be cancelled before delivery. Already delivered messages cannot be recalled, so use confirmation depth appropriate to the chain and clearly phrase notifications as confirmed activity.

## Contact verification and preferences

- Email addresses must be verified using a single-use, expiring token.
- Phone numbers must be verified using an OTP with strict rate limits and attempt limits.
- Push subscriptions must be bound to an authenticated user and removable.
- Users choose channel preferences per event category.
- Security-critical events (for example, arbiter assignment or a dispute decision) should remain visible in the in-app inbox even if optional channels are disabled.
- Never infer an email address or phone number from a wallet address.
- Do not expose contact details to deal counterparties.
- Do not include sensitive private notes, identity documents, or full evidence in notification content.

## Channel adapters

Implement provider adapters behind interfaces:
- Email: Resend or SMTP; select one supported provider for the first release and verify sender-domain configuration.
- SMS: Twilio or another configured provider, with delivery callbacks and cost controls.
- Browser push: Web Push with VAPID keys and per-device subscription management.
- Mobile push: Firebase Cloud Messaging for installed mobile clients.
- In-app: durable inbox stored in MySQL.

Provider credentials and signing keys must be deployment secrets, never committed or exposed to the browser. Provider webhooks must be signature-verified and idempotent.

## Notification states

Use explicit states such as pending, processing, sent, retry_scheduled, failed, cancelled, and delivered where provider delivery receipts are available. Keep "sent to provider" distinct from "delivered to device".

## Acceptance criteria

- Confirmed chain events create notifications exactly once per recipient/channel.
- Indexing continues when a notification provider is unavailable.
- Transient failures retry without creating duplicates.
- Reorged, not-yet-delivered events are cancelled.
- Email, phone, and push endpoints are verified before use.
- Users can manage channel and category preferences.
- In-app notifications remain available as a durable record.
- Provider secrets never appear in frontend bundles, logs, or Git.
- Delivery failures are observable without leaking private content.

# Part B — Product and batch traceability

## Purpose

Track the physical product journey independently of the escrow payment state. Escrow events describe payment and dispute state; traceability events describe custody, movement, inspection, and delivery of goods.

## Product and batch model

A deal may reference one or more products and batches. Each batch has:
- Stable product/batch identifier.
- Deal reference.
- Product description and quantity/unit.
- Origin/manufacturing location.
- Current lifecycle state.
- Creator and responsible verified business identity.
- Created and updated timestamps.

Do not assume one deal always means one product or one batch.

## Traceability checkpoints

Support configurable event types, for example:
- Product registered.
- Manufacturing completed.
- Quality inspection completed.
- Packed.
- Handed to carrier.
- Departed origin facility.
- Customs/export clearance.
- Arrived at transit facility.
- Customs/import clearance.
- Received by importer.
- Final delivery completed.
- Exception, damage, delay, or rejected inspection recorded.

Each checkpoint should contain:
- Product and batch ID.
- Event type and schema version.
- Event timestamp and server receipt timestamp.
- Location (structured country/region/city/site fields; precise GPS only when justified and consented).
- Actor wallet and linked DID/verified role where available.
- Responsible organization reference.
- Previous checkpoint reference.
- Evidence content hash and private storage reference, if evidence exists.
- Optional carrier/tracking reference.
- Event status and correction/supersession reference.

The system must distinguish the actor's claimed event time from the backend's received time. Do not silently overwrite a checkpoint; corrections should append a superseding record with an audit trail.

## Authorization

- Only authenticated deal participants with the appropriate verified role may add the corresponding checkpoints.
- Exporter-side actors may register products, packing, origin handoff, and export-side checkpoints.
- Carrier actors require a separate verified carrier role before they can independently attest transit checkpoints.
- Importer-side actors may attest arrival, inspection, acceptance, and final receipt.
- Arbiters may view authorized evidence during a dispute but must not edit supply-chain history.
- Public viewers may see only fields explicitly marked public.
- Until role verification exists, do not label a wallet-authenticated checkpoint as a verified business attestation.

## Data integrity and blockchain anchoring

Store detailed traceability records and documents off-chain. Compute a canonical, versioned hash for each checkpoint. Link each checkpoint to the prior checkpoint hash to make later alteration detectable.

For the first release, persist the checkpoint and hash in the backend with append-only permissions and audit logs. A later contract version may anchor checkpoint hashes or periodic Merkle roots on-chain. Do not imply that an off-chain database record is blockchain-verified until an anchoring transaction is confirmed and its contract/event reference is stored.

The canonical serialization must be deterministic (fixed field ordering, normalized text, timestamps in UTC, explicit schema version) so independent clients calculate the same hash.

## QR and tracking view

Generate an opaque, non-guessable tracking identifier and QR code for a product/batch. The QR should open a public tracking page that reveals only public fields. Sensitive invoices, private notes, personal details, exact warehouse coordinates, and identity documents must require authorization and must never be exposed by the QR URL.

The tracking page should show:
- Product/batch summary.
- Ordered timeline of checkpoints.
- Location and timestamp with clear source labels.
- Responsible organization/verified identity status.
- Evidence verification status (hash match), not public evidence files by default.
- Clear distinction between backend-recorded and blockchain-anchored events.

## Offline and correction handling

- Reject malformed, unauthorized, or out-of-order transitions according to a documented lifecycle state machine.
- Allow legitimate correction by appending a correction record; never silently edit history.
- Make duplicate submissions idempotent using client-generated idempotency keys scoped to the authenticated actor.
- Preserve an audit trail for rejected and corrected events.
- Record server receipt time and avoid trusting device clocks for ordering.
- Provide an exception workflow for damaged, delayed, split, merged, or partially delivered batches.

## Acceptance criteria

- One deal can contain multiple products and batches.
- Only authorized actors can create relevant checkpoints.
- Each checkpoint is append-only and linked to the previous checkpoint.
- Corrections create superseding records rather than deleting history.
- Canonical hashes are deterministic and independently testable.
- Public QR pages expose no private data.
- Evidence hashes can be checked without publishing evidence files.
- The UI clearly distinguishes off-chain records from confirmed on-chain anchors.
- Product lifecycle events do not incorrectly change escrow payment status.
- Reorg handling and event indexing do not erase independent supply-chain records.
