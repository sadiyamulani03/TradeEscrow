# Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI[Next.js app]
    W[Wallet - MetaMask etc.]
  end
  subgraph Server
    API[Fastify API]
    IDX[Event indexer]
    DB[(MySQL 8)]
  end
  subgraph Chain[Polygon Amoy]
    ESC[TradeEscrow]
    TOK[mDDSC token]
  end
  UI -- signs transactions --> W -- sends --> ESC
  ESC -- holds funds --> TOK
  UI -- reads deal state directly --> ESC
  UI -- /api proxy: lists, history, notes --> API
  IDX -- getLogs --> ESC
  IDX --> DB
  API --> DB
  API -- cross-check getDeal --> ESC
```

## Deal state machine

```mermaid
stateDiagram-v2
  [*] --> Unfunded: exporter openDeal
  Unfunded --> Funded: importer fund
  Unfunded --> Cancelled: either party cancelUnfunded
  Funded --> Shipped: exporter markShipped (before deadline)
  Funded --> Reclaimed: importer reclaimIfNotShipped (after deadline)
  Shipped --> Released: importer approve (immediate)
  Shipped --> Released: anyone claimAfterWindow (window over, no dispute)
  Shipped --> Disputed: exporter or importer dispute (within window)
  Disputed --> Resolved: arbiter resolve (pro-rata split)
  Disputed --> Resolved: anyone resolveTimeout (50/50, arbiter silent)
```

Windows are anchored to events: the inspection window starts when the exporter marks shipment, and the arbiter's window starts when the dispute is raised.

## Contract (`contracts/src/TradeEscrow.sol`)

- One contract, one token (set at deploy), many deals in `mapping(bytes32 => Deal)`.
- Deal id = `keccak256(abi.encode(exporter, importer, arbiter, amount, exportDeadline, disputeWindow, salt))`. The `salt` lets identical terms be reused.
- Fee: `feeBps` is snapshotted into each deal at `openDeal`, taken only from the exporter's payout, never from refunds. Cap 3%.
- Every state change emits an event. `markShipped` stores and emits the `evidenceHash`.
- `fund` checks the received balance delta, so fee-on-transfer tokens are rejected instead of silently under-funding a deal.

## Backend (`backend/`)

| Piece | What it does |
|---|---|
| `indexer.ts` | Polls `getLogs` in chunks up to `head - confirmations`, applies events idempotently, stores each block hash, and on a hash mismatch rewinds `REORG_DEPTH` blocks and re-derives affected deals from the stored event log. |
| `deals.ts` | Pure event → row logic, replayable. |
| `db.ts`, `migrations.ts` | MySQL 8 pool (`mysql2`), transactions, and an append-only migration runner guarded by a MySQL named lock. See [DATABASE.md](DATABASE.md). |
| `auth.ts` | Sign-In With Ethereum: single-use server-issued nonces (consumed with an atomic `DELETE`), domain allow-list, chain check, signature verified with viem (its verifier also handles smart-contract wallets; the tests cover normal wallet signatures only). Session is an httpOnly, SameSite=Lax cookie. |
| `app.ts` | Routes, zod validation, rate limits, helmet, CORS allow-list. |

### API

| Route | Auth | Purpose |
|---|---|---|
| `GET /health`, `GET /ready` | none | liveness; readiness (db, rpc, indexer lag, deployment) |
| `GET /api/config` | none | chain, contract addresses, token decimals, indexer status |
| `GET /api/deals?address&role&status&limit&offset` | none | list indexed deals (public chain data) |
| `GET /api/deals/:id` | none | deal + event timeline + `onChainStatus` and `inSync` |
| `GET /api/stats` | none | counts, amount locked, amount settled, fees |
| `POST /api/auth/nonce`, `POST /api/auth/verify`, `GET /api/auth/me`, `POST /api/auth/logout` | none / cookie | wallet sign-in |
| `GET/PUT /api/deals/:id/meta` | participant only | private notes (title, goods, invoice ref, notes) |

## Frontend (`frontend/`)

- **Sign-in options**, wired as ordinary wagmi connectors so the rest of the app (`useAccount`, `useWriteContract`, ...) treats every one of them identically:
  - Any injected wallet (MetaMask, Rabby, mobile in-app browsers) via wagmi's `injected()`.
  - Coinbase Wallet, and WalletConnect when `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` is set.
  - **Google** (`lib/web3authConnector.ts`), when `NEXT_PUBLIC_WEB3AUTH_CLIENT_ID` is set: a hand-written wagmi connector around Web3Auth's `@web3auth/no-modal` "Auth" connector. It never touches, and is never touched by, the wallet connectors above — Web3Auth is used only for its social-login piece, not its own (separate) wallet-connector set. Signing in creates an "embedded" wallet: Web3Auth and the person's device each hold a key share, so neither Web3Auth nor this app can move funds alone. Unset the client ID and the button disappears; the rest of the app, and its bundle size, are unaffected (the connector and its dependency are tree-shaken out of the build entirely).
- A global `<SiteBackground/>` (aurora blobs + a faint map texture) and a `<ThemeToggle/>` (light/dark, saved to `localStorage`, applied before paint so there's no flash) are mounted once in the root layout, so every page shares the same look.
- `/activity` is a public, no-sign-in page of recent on-chain deals and network totals — the same data `/api/deals` and `/api/stats` give an authenticated dashboard, just without a wallet filter.

- The deal page reads `getDeal` straight from the chain every 4 seconds, so what you see is the contract's truth even if the backend is down.
- `src/lib/deal.ts` mirrors the contract's preconditions, so the UI only offers buttons that can succeed and says why a button is unavailable. It is unit-tested against the contract's rules, including boundary timestamps.
- `/api/*` is proxied by Next.js so the session cookie is first-party and the backend URL isn't exposed.
- Evidence: the exporter picks a shipping document; its keccak256 is computed in the browser and only the hash goes on-chain.
