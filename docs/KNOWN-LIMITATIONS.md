# Known limitations

Be upfront about these. Each one has a clear next step.

| Limitation | Why it matters | Next step |
|---|---|---|
| **Test network only.** Polygon Amoy, no real value. | Not usable for real trade yet. | Audit, then a mainnet deployment with caps. |
| **Mock token.** `mDDSC` is a free 2-decimal ERC-20 with open mint. | No real stablecoin integration, no peg. | Support a regulated stablecoin; handle its pause/blacklist. |
| **Single arbiter per deal.** | The arbiter is a trusted party in a dispute. | 2-of-3 arbiters, arbiter reputation or bonding. |
| **No audit.** | Unknown unknowns remain despite 100% coverage and fuzzing. | Independent audit. |
| **Arbiter-silence default is 50/50.** | A design choice, not a legal ruling. | Make the default configurable per deal. |
| **Evidence is a hash.** The contract proves *when* a document fingerprint was recorded, not that the goods exist. | It can't verify physical shipment. | Integrate carrier/customs data or an oracle. |
| **Private notes live in MySQL, not on-chain, and are not end-to-end encrypted.** | Whoever administers the database can read them. | Client-side encryption; keep database backups. |
| **One token per escrow contract.** | Multi-currency needs multiple deployments. | Per-deal token parameter with an allow-list. |
| **No KYC/AML, no sanctions screening.** | Required for most real cross-border flows. | Add at the app layer with a compliance partner. |
| **Google sign-in and WalletConnect are both opt-in.** | Until you add the free client ID / project ID, only injected wallets and Coinbase Wallet show up. | Fill in `frontend/.env.example`; no code change needed. |
| **Google sign-in can't be click-tested here.** Its construction and chain config were verified directly; the real Google OAuth popup needs a browser and a real Web3Auth project. | A misconfigured client ID would only surface when someone actually clicks the button. | Click through it yourself once a client ID is set, before relying on it for a demo. |
| **No automated browser tests.** The UI's logic is unit-tested and the API/chain path is integration-tested, but the rendered pages were not exercised in a browser. | UI regressions in layout or wallet prompts could slip through. | Add Playwright with a mocked wallet. |

## Legal note
Using a stablecoin for cross-border trade settlement can fall under foreign-exchange, payments and virtual-asset rules (for example, in India: FEMA, RBI circulars, and the tax treatment of virtual digital assets). Nothing here is legal advice. Take advice for each corridor before offering this to real customers.
