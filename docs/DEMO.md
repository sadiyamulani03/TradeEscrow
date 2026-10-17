# Three-minute demo script

## If Google sign-in is set up
Mention it once during the demo ("they can also just sign in with Google — no extension install") but still run the scripted path below with real wallets, since that's what you've rehearsed and verified.

## The day before
- Three browser profiles (or three devices): **Exporter**, **Importer**, **Arbiter**, each with its own wallet funded with test POL.
- On the Importer: dashboard → "Get 1,000 test mDDSC".
- Dry-run once, end to end. Record a screen capture of the dry run as a **backup video**. Public RPCs and faucets fail at the worst moments.
- Open the contract on the explorer in a spare tab.
- Pick "5 minutes (for demos)" as the inspection window.

## The script

**0:00 The problem (30 s).** "An exporter won't ship before being paid. An importer won't pay before goods ship. Banks solve this with letters of credit, which cost money and take days. We replace the middleman with a contract."

**0:30 Happy path (60 s).**
1. Exporter: *Start a deal* → buyer, arbiter, 250 mDDSC, ship-by tomorrow. The stamp reads "Awaiting payment". Copy the link or show the QR.
2. Importer: open the link → *Allow escrow to hold the payment*, then *Lock payment*. Stamp changes to "Funded".
3. Exporter: choose a PDF as the bill of lading → *Mark as shipped*. Say: "Only the document's fingerprint goes on-chain. The file never leaves the browser."
4. Importer: *Approve goods and pay exporter*. The exporter is paid in the same transaction. Show the history with its explorer link.

**1:30 Dispute path (60 s).** Open a second deal and take it to Shipped. Importer raises a dispute. Arbiter drags the slider to 40/60 and rules. Show the preview of who receives what and the fee, then the settled deal. Mention: "If the arbiter vanished, anyone could settle 50/50 after the window. If nothing ships, the buyer gets a full refund."

**2:30 Why you can trust it (30 s).** Show the verified contract: "There's no withdraw function. The owner can pause new deals and set the fee for new deals, capped at 3%. 45 contract tests, fuzzing, and a static-analysis pass." Then be honest: "Test network, mock token, single arbiter, no audit yet."

## Questions you'll get
- **Why Polygon, not Ethereum mainnet?** The contracts are chain-agnostic. Polygon Amoy was approved for the project, and Polygon's low fees suit small trade payments. Moving chains is configuration plus a redeploy.
- **Why a mock token?** It's a test network. The escrow takes any standard ERC-20; the next step is a regulated stablecoin.
- **What if the arbiter is corrupt?** They're chosen by both parties and can only split a disputed deal. Next step: 2-of-3 arbiters.
- **How do you know the goods shipped?** We don't, and the contract doesn't pretend to. It records a tamper-evident timestamped fingerprint of the shipping document and gives the buyer a window and an arbiter. Carrier or customs data integration is future work.
- **Can you steal the funds?** No. The server holds no key and the contract has no function that moves funds outside the deal's rules.
- **Is this legal?** For real customers, it depends on the corridor. We'd work with a compliance partner first. See docs/KNOWN-LIMITATIONS.md.
- **How does it make money?** A fee on the exporter's payout, capped at 3%, snapshotted per deal.
