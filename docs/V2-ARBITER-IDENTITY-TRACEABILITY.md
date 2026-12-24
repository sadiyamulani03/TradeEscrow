# V2 identity, arbiter selection, and traceability

## Compatibility and rollout

V2 is a parallel deployment. Do not replace the deployed V1 contract address, ABI, or database deal history. V1 deals remain actionable on V1. New deals should use `TradeEscrowV2` only after the V2 suite is deployed, configured, reviewed, and `NEXT_PUBLIC_ESCROW_V2_ADDRESS`, `V2_ESCROW_ADDRESS`, and `V2_START_BLOCK` are configured. The V2 frontend route and separate backend indexer are implemented; V2 remains hidden/disabled unless its address is configured.

## One DID and multiple roles

`IdentityArbiterRegistry` stores a hash of a provider-issued DID, not identity documents or personal data. A reviewer registers the DID against the first verified wallet. The DID hash is unique on-chain. A reviewer can issue separate `importer`, `exporter`, and `arbiter` credentials against the same DID, so a person can hold any combination of roles. V2 deal creation requires an approved exporter credential for the exporter and an approved importer credential for the importer; the two parties cannot be wallets on the same DID. Linked wallets share those DID-scoped credentials; the second wallet must accept the link itself.

The registry does not prove that two independently issued DIDs belong to different humans. That guarantee depends on the identity provider's stable, deduplicated subject identifier and its proofing process. The backend must remain fail-closed when no trusted proofing provider is configured. Reviewer role approval must be based on the provider evidence and independent checks; never approve a role because a wallet simply requested it.

## Arbiter pool and assignment

Only approved, unexpired `arbiter` credentials can create an arbiter profile. Profiles include active/available flags, a case capacity, and skill hashes. Approved arbiters can manage their own profile from the Identity & Roles page; profile updates replace the full skill set. On-chain reviewers can record or clear arbiter/party conflicts from the same page. Conflicts are keyed to the party's DID as well as the submitted wallet, so linking another wallet cannot bypass a recorded conflict. Exporters and importers cannot call the selection service: only the configured `TradeEscrowV2` requester can request selection.

`ArbiterSelectionVRF` snapshots every eligible registry arbiter at request time. It excludes the exporter, importer, conflicts, inactive/unavailable arbiters, expired credentials, full capacity, and candidates missing required skills. Chainlink VRF v2.5 supplies the random word. The selector uses rejection sampling to avoid modulo bias, rechecks eligibility at fulfillment, reserves capacity, then calls the escrow callback. A failed/invalidated request must be submitted again; there is no weak-entropy fallback. The pool is bounded at 100 registered arbiter profiles per selection request to cap callback-independent request gas.

The selection contract must be added as a consumer to the funded Chainlink VRF v2.5 subscription. Use the current official network table rather than copied third-party configuration. Polygon Amoy currently lists coordinator `0x343300b5d84D444B2ADc9116FEF1bED02BE49Cf2`, the 500 gwei key hash `0x816bedba8a50b294e5cbd47842baf240c2385f2eaf719edbd4f250a137a8c899`, minimum confirmations 3, and maximum callback gas 2,500,000. Subscription funding can use testnet POL or testnet LINK. Confirm the coordinator parameters again immediately before deployment.

## Traceability commitments

`TraceabilityAnchor` registers a product against a deal and allows only its exporter/importer to append a checkpoint commitment whose `previousHash` equals the current on-chain head. The contract stores only hashes and participant addresses. Raw documents, personal information, exact private locations, and evidence files stay off-chain. The backend maintains the off-chain checkpoint hash chain and public QR tracking view. The V1 and V2 deal detail pages include the product traceability component; participant and public tracking APIs compare the off-chain checkpoint head/count with the configured anchor contract. Checkpoint anchoring and recovery are available when the anchor address is configured. Production use still requires deploying the anchor with the correct V1/V2 escrow addresses and setting the backend and frontend anchor variables.

## Deployment outline (Polygon Amoy)

1. Keep the existing V1 deployment untouched. Use the already deployed mDDSC token address as `TOKEN`.
2. Create and fund a Chainlink VRF v2.5 subscription; configure coordinator/key hash from the official supported-networks page.
3. Set `DEPLOYER_PRIVATE_KEY`, `TOKEN`, `VRF_SUBSCRIPTION_ID`, `AMOY_RPC_URL`, and optionally `TREASURY`, `FEE_BPS`, `VRF_CONFIRMATIONS`, `VRF_CALLBACK_GAS_LIMIT`, and `VRF_NATIVE_PAYMENT`. Set `REGISTRY_OWNER` and `TRACEABILITY_OWNER` to governance/multisig wallets when available; the deployment script transfers those contracts from the temporary deployer before finishing.
4. Run `npm run deploy:amoy:v2` from the repository root. The command deploys the four-contract V2 suite and runs `scripts/record-v2-deployment.mjs`, which writes a separate V2 manifest to `deployments/v2/80002.json` and matching backend/frontend copies. It prints the exact Render and Vercel environment values. It does not alter the existing V1 deployment manifests.
5. Add the selector address as a consumer to the VRF subscription. Without this step, VRF requests will fail.
6. Configure the registry reviewer wallet(s), register provider-verified DID hashes, issue expiring role credentials, and set arbiter profiles/skills. Set conflicts through the reviewer process.
7. Verify the deployment on Amoy and run the V2 contract tests before enabling V2 in the app.

The V2 deploy script is intentionally separate from the existing V1 deployment script. Its recorder stores a separate V2 manifest and never overwrites V1 addresses. Set `LEGACY_ESCROW` to the existing V1 escrow address if the traceability anchor should validate V1 deals as well as V2 deals. Apply the printed V2 escrow and anchor addresses to the existing Render/Vercel services and set `V2_START_BLOCK` to the actual V2 escrow deployment block.

## Remaining integration gates

- Connect a real trusted identity provider to `IdentityProofingProvider`; the HTTPS adapter exists, but provider account credentials and the provider's actual deduplication/proof-validation contract are not available in this repository snapshot. No fake verification is enabled.
- Deploy the V2 suite, add the selector as a funded VRF subscription consumer, configure the V2 frontend/backend addresses, and verify pending and fulfilled VRF selections end-to-end.
- Configure the on-chain registry reviewer allowlist and execute the governed DID/role registration transactions. Off-chain role approval is not automatically treated as an on-chain V2 credential.
- Deploy the TraceabilityAnchor with the appropriate V1/V2 escrow addresses and configure its address in backend/frontend environments; execute Amoy wallet transaction checks.
- Execute Foundry tests, backend/frontend typechecks and tests, and deployment smoke tests in an environment with Foundry, MySQL 8, Node workspace dependencies, and Amoy RPC/subscription access.
