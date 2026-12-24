# V2 identity, arbiter selection, and traceability

## Compatibility and rollout

V2 is a parallel deployment. Do not replace the deployed V1 contract address, ABI, or database deal history. V1 deals remain actionable on V1. New deals should use `TradeEscrowV2` only after the V2 suite is deployed, configured, reviewed, and `NEXT_PUBLIC_ESCROW_V2_ADDRESS`, `V2_ESCROW_ADDRESS`, and `V2_START_BLOCK` are configured. The V2 frontend route and separate backend indexer are implemented; V2 remains hidden/disabled unless its address is configured.

## One DID and multiple roles

`IdentityArbiterRegistry` stores a hash of a provider-issued DID, not identity documents or personal data. A reviewer registers the DID against the first verified wallet. The DID hash is unique on-chain. A reviewer can issue separate `importer`, `exporter`, and `arbiter` credentials against the same DID, so a person can hold any combination of roles. V2 deal creation requires an approved exporter credential for the exporter and an approved importer credential for the importer; the two parties cannot be wallets on the same DID. Linked wallets share those DID-scoped credentials; the second wallet must accept the link itself.

The registry does not prove that two independently issued DIDs belong to different humans. That guarantee depends on the identity provider's stable, deduplicated subject identifier and its proofing process. The backend must remain fail-closed when no trusted proofing provider is configured. Reviewer role approval must be based on the provider evidence and independent checks; never approve a role because a wallet simply requested it.

## Arbiter pool and assignment

Only approved, unexpired `arbiter` credentials can create an arbiter profile. Profiles include active/available flags, a case capacity, and skill hashes. The registry also supports reviewer-recorded conflicts. Exporters and importers cannot call the selection service: only the configured `TradeEscrowV2` requester can request selection.

`ArbiterSelectionVRF` snapshots every eligible registry arbiter at request time. It excludes the exporter, importer, conflicts, inactive/unavailable arbiters, expired credentials, full capacity, and candidates missing required skills. Chainlink VRF v2.5 supplies the random word. The selector uses rejection sampling to avoid modulo bias, rechecks eligibility at fulfillment, reserves capacity, then calls the escrow callback. A failed/invalidated request must be submitted again; there is no weak-entropy fallback. The pool is bounded at 100 registered arbiter profiles per selection request to cap callback-independent request gas.

The selection contract must be added as a consumer to the funded Chainlink VRF v2.5 subscription. Use the current official network table rather than copied third-party configuration. Polygon Amoy currently lists coordinator `0x343300b5d84D444B2ADc9116FEF1bED02BE49Cf2`, the 500 gwei key hash `0x816bedba8a50b294e5cbd47842baf240c2385f2eaf719edbd4f250a137a8c899`, minimum confirmations 3, and maximum callback gas 2,500,000. Subscription funding can use testnet POL or testnet LINK. Confirm the coordinator parameters again immediately before deployment.

## Traceability commitments

`TraceabilityAnchor` registers a product against a deal and allows only its exporter/importer to append a checkpoint commitment whose `previousHash` equals the current on-chain head. The contract stores only hashes and participant addresses. Raw documents, personal information, exact private locations, and evidence files stay off-chain. The backend currently maintains an off-chain checkpoint hash chain and public QR tracking view; connecting checkpoint writes to this anchor and verifying on-chain proofs in the API/frontend remains an integration step.

## Deployment outline (Polygon Amoy)

1. Keep the existing V1 deployment untouched. Use the already deployed mDDSC token address as `TOKEN`.
2. Create and fund a Chainlink VRF v2.5 subscription; configure coordinator/key hash from the official supported-networks page.
3. Set `DEPLOYER_PRIVATE_KEY`, `TOKEN`, `VRF_SUBSCRIPTION_ID`, `AMOY_RPC_URL`, and optionally `TREASURY`, `FEE_BPS`, `VRF_CONFIRMATIONS`, `VRF_CALLBACK_GAS_LIMIT`, and `VRF_NATIVE_PAYMENT`.
4. Run `npm run deploy:amoy:v2` from the repository root. Save the four printed addresses: registry, selector, escrowV2, and traceability anchor.
5. Add the selector address as a consumer to the VRF subscription. Without this step, VRF requests will fail.
6. Configure the registry reviewer wallet(s), register provider-verified DID hashes, issue expiring role credentials, and set arbiter profiles/skills. Set conflicts through the reviewer process.
7. Verify the deployment on Amoy and run the V2 contract tests before enabling V2 in the app.

The current deploy script is intentionally separate from the existing V1 deployment script. It does not automatically publish addresses into the backend/frontend deployment manifests. Set `LEGACY_ESCROW` to the existing V1 escrow address if the traceability anchor should validate V1 deals as well as V2 deals. Copy the printed V2 escrow and anchor addresses into the frontend/backend environment variables and set `V2_START_BLOCK` to the actual V2 escrow deployment block.

## Remaining integration gates

- Connect the trusted identity provider to `IdentityProofingProvider`; the adapter and provider account credentials are not available in this repository snapshot. No fake verification is enabled.
- Deploy the V2 suite and configure the V2 frontend route, backend V2 indexer, and contract addresses; verify pending and fulfilled VRF selections end-to-end.
- Deploy the revised TraceabilityAnchor with the appropriate V1/V2 escrow addresses and configure its address in backend/frontend environments; execute Foundry tests and end-to-end wallet transaction checks.
- Execute Foundry tests, backend/frontend typechecks and tests, and deployment smoke tests in an environment with Foundry, MySQL 8, Node workspace dependencies, and Amoy RPC/subscription access.
