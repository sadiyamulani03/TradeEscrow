# Pitch notes

This page is a structure to fill with **evidence**, not claims. Reviewers (faculty, accelerators, investors) mostly want to see that you know the market and have talked to it. Fill every `TODO` with something real.

## One-line
Escrow for cross-border trade that runs on a smart contract instead of a bank: the buyer's payment is locked, released on acceptance, refunded if nothing ships, and split by an arbiter in a dispute.

## The problem
Exporters and importers who don't know each other each want the other to move first. Today's answers are letters of credit, custodial escrow, or open trust, and each one costs time, money or risk.
- TODO: your own measurements. What does an LC cost a small exporter in fees and days? Get a real quote from a bank or a forwarder.
- TODO: three real stories from exporters or importers you've spoken to.

## Why a contract
- Funds are held by code with published rules and deadlines, not by a counterparty.
- Every ending is predefined: approval, silence, no shipment, dispute, arbiter silence.
- Transparent, timestamped history that either side can show an arbiter.

## Choose one wedge (don't pitch "everyone")
A starting hypothesis to test, not a fact: **small and mid-size exporters in one corridor** (for example India → UAE, which you can reach from Pune) dealing with first-time buyers on orders too small for a bank LC to make sense.
- TODO: pick the corridor and the product category. Name 10 real companies or forwarders you could talk to.
- TODO: after each conversation, record: current method, cost, biggest fear, would they pay a fee, who would act as arbiter.

## Business model
A fee on the exporter's payout, today 1% (capped at 3%, snapshotted per deal). Refunds are free.
- TODO: unit economics for one realistic deal size in your corridor.
- Possible later revenue: arbiter marketplace (a share of arbitration fees), document and compliance services.

## Why now, and why you
- TODO: the regulatory and stablecoin developments you can cite with sources.
- TODO: your team, and why you're the right people for this corridor.

## Competition (research and fill)
Bank LCs and trade-finance platforms, custodial escrow services, other crypto escrow projects. Your answer to "why not them?" must be specific: cost, speed, access, or a segment they ignore.

## Risks you should state first
1. **Regulation** for stablecoin-settled cross-border trade (e.g. India's FEMA/RBI position). Needs legal advice and probably a licensed partner.
2. **Arbiter trust.** The dispute process is the product's hardest part.
3. **Proof of shipment** is a fingerprint, not verification.
4. **Cold start**: both sides need wallets and stablecoins.

## Roadmap
1. Now: working testnet prototype, tested contracts, verified deployment.
2. Next: independent audit; regulated stablecoin; 2-of-3 arbiters; WalletConnect and email notifications; Playwright tests.
3. Then: pilot with 3 to 5 real exporters on small orders under legal guidance; carrier/customs data integrations.

## What reviewers will ask for
A live demo (docs/DEMO.md), the verified contract link, evidence of customer conversations, a clear first customer, and an honest list of limits (docs/KNOWN-LIMITATIONS.md). Check each program's current eligibility and application requirements yourself before applying.
