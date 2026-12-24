# External provider setup

This document distinguishes implemented transport adapters from integrations that still require provider onboarding, credentials, verified contact data, and application-level event wiring. An adapter being present does not mean a channel is active.

## Selected providers

| Capability | Provider | Current code status | Activation requirements |
|---|---|---|---|
| Email | Resend | REST transport and `EmailProvider` adapter implemented | API key, verified sender domain, recipient email verification, and event-to-recipient wiring |
| SMS | MSG91 Flow API | REST transport adapter implemented | Auth key, approved DLT/template flow, verified phone number, consent/preferences, and event-to-recipient wiring |
| Push | Firebase Cloud Messaging HTTP v1 | Service-account JWT/OAuth and send adapter implemented | Firebase project, service-account secret, browser/device token registration, consent/preferences, and event-to-recipient wiring |
| Individual/business verification | HyperVerge | Provider contract exists; production adapter is not implemented | Commercial onboarding, product-specific API credentials, exact verification workflow/API access, secure evidence handling, and callback verification |
| Verifiable randomness | Chainlink VRF v2.5 | Architecture/design only; no VRF consumer contract is deployed | Confirm current Amoy coordinator/key hash/subscription parameters, fund subscription, authorize consumer, deploy new versioned contracts, and test fulfillment/reorg/timeout behavior |

## Resend email

1. Create a Resend account and verify a sending domain.
2. Create an API key with the minimum required permissions.
3. Configure backend environment variables:

```dotenv
EMAIL_PROVIDER=resend
RESEND_API_KEY=re_...
RESEND_FROM_EMAIL=notifications@your-verified-domain.example
```

4. Restart the backend. Startup fails closed if `EMAIL_PROVIDER=resend` is selected without both required values. `EMAIL_PROVIDER=none` remains a safe no-delivery default.

The transport calls `POST https://api.resend.com/emails` and does not expose the API key to the browser.

## MSG91 SMS

Create an approved transactional Flow/template in MSG91 and configure `MSG91_AUTH_KEY` and `MSG91_FLOW_TEMPLATE_ID` in the backend secret store. The adapter uses `POST https://control.msg91.com/api/v5/flow` and expects the template variables `VAR1` (title) and `VAR2` (message). Adapt those variable names to the approved template before activation. Do not send SMS until the recipient has verified the phone number and opted in.

## Firebase push

Create a Firebase project, enable the Cloud Messaging API, and create a server-side service account with the minimum permissions needed to send messages. Store the service-account JSON as a backend secret (not in source control). The adapter uses the FCM HTTP v1 endpoint and caches OAuth access tokens in memory. Device-token registration, token rotation, consent, and notification preferences must be completed before enabling sends.

## HyperVerge identity verification

HyperVerge issues app credentials after onboarding and API/product approval. The exact product matters: individual KYC, business KYB, document OCR, CKYC, GST verification, and deduplication are separate workflows. Do not treat OCR extraction as proof of identity or business authority. Before implementing the production adapter, confirm the contracted workflows, response schema, webhook signature/authentication mechanism, data retention terms, and permitted document handling with HyperVerge. Until then, the existing identity endpoint must continue to return `503` rather than issuing a DID from unverified browser-submitted fields.

## Chainlink VRF on Polygon Amoy

The arbiter-selection consumer must be a new versioned contract; do not alter the deployed escrow contract or existing deals. Before deploying, verify the current Polygon Amoy VRF v2.5 coordinator, key hash, subscription ID, billing mode, and callback gas limit from the official Chainlink network configuration. Fund the subscription and add the consumer contract. The selection request must bind to a frozen eligible-arbiter set and a unique deal/request ID; the callback must reject stale or duplicate requests. The system must expose pending/no-eligible states and a deterministic timeout/recovery path. Never replace VRF with `Math.random`, timestamps, or an exporter/importer-supplied arbiter.

## Operational rules

- Keep every secret in the backend's secret manager/environment, never in frontend `NEXT_PUBLIC_*` variables or committed `.env` files.
- Store only provider references and verification outcomes in the application database; do not store raw identity documents or private evidence in public/on-chain storage.
- Add per-channel user consent and verified destinations before dispatching off-dashboard notifications.
- Persist delivery attempts and provider message IDs before describing delivery as successful. A provider accepting a request is not proof the recipient received it.
- Keep each provider disabled until the activation checklist above is complete and integration tests pass.

## Notification contact verification and delivery queue

The backend includes wallet-authenticated contact enrollment routes:

- `POST /api/notifications/contact/start` with `{ channel: "email" | "sms", destination, consent: true }` sends a six-digit, ten-minute verification code.
- `POST /api/notifications/contact/verify` with `{ channel, destination, code }` verifies the destination and records consent.
- `POST /api/notifications/push/register` with `{ token, consent: true }` registers a signed-in wallet's FCM device token.
- `PUT /api/notifications/contact/preferences` with `{ channel, enabled }` enables or disables a channel for that wallet.

Verification codes are stored as keyed hashes, expire after ten minutes, and are limited to five attempts. Off-dashboard delivery is queued idempotently per in-app event and contact, retries transient failures with exponential backoff, and stops after five attempts. Only enabled, verified, consented contacts are eligible. The queue does not claim a message was received; `sent` means the provider accepted the request.

Configure `MSG91_AUTH_KEY` and `MSG91_FLOW_TEMPLATE_ID` for SMS. Configure `FCM_SERVICE_ACCOUNT_JSON` as a backend-only secret for push. Email verification and email delivery both require `EMAIL_PROVIDER=resend`, `RESEND_API_KEY`, and `RESEND_FROM_EMAIL`. The MSG91 template must support `VAR1` and `VAR2`; do not enable SMS until its approved template matches these fields.

## Chainlink VRF v2.5 for V2 arbiter selection

The V2 contracts use a subscription-funded VRF v2.5 request. On Polygon Amoy, the current official Chainlink table lists coordinator `0x343300b5d84D444B2ADc9116FEF1bED02BE49Cf2`, 500 gwei key hash `0x816bedba8a50b294e5cbd47842baf240c2385f2eaf719edbd4f250a137a8c899`, minimum confirmations 3, and a 2,500,000 callback-gas ceiling. Re-check the official [supported networks](https://docs.chain.link/vrf/v2-5/supported-networks) table before deploying. Create/fund a subscription, deploy the V2 suite, then add the printed `vrfSelector` address as a subscription consumer. The deployer must also configure reviewer wallets and verify arbiter credentials before any deal can be opened.
