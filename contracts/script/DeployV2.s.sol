// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IdentityArbiterRegistry} from "../src/v2/IdentityArbiterRegistry.sol";
import {ArbiterSelectionVRF} from "../src/v2/ArbiterSelectionVRF.sol";
import {TradeEscrowV2} from "../src/v2/TradeEscrowV2.sol";
import {TraceabilityAnchor} from "../src/v2/TraceabilityAnchor.sol";

/// Adds the identity, neutral-selection, escrow and traceability contracts to the existing TradeEscrow application.
/// Existing deals remain on the immutable legacy escrow. Requires a funded Chainlink VRF v2.5 subscription
/// and the deployed selector to be added as a consumer before new deals can be requested.
contract DeployV2 is Script {
    function run() external {
        uint256 pk = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address deployer = vm.addr(pk);
        address token = vm.envAddress("TOKEN");
        require(token != address(0), "TOKEN required");

        // Amoy deployment must preserve the existing escrow's traceability path
        // and hand identity review to an independently administered wallet.
        if (block.chainid == 80002) {
            address legacyEscrow = vm.envAddress("LEGACY_ESCROW");
            address registryOwner = vm.envAddress("REGISTRY_OWNER");
            address traceabilityOwner = vm.envAddress("TRACEABILITY_OWNER");
            require(legacyEscrow != address(0) && legacyEscrow.code.length > 0, "LEGACY_ESCROW must be deployed");
            require(registryOwner != address(0) && registryOwner != deployer, "Independent REGISTRY_OWNER required");
            require(traceabilityOwner != address(0), "TRACEABILITY_OWNER required");
        }

        vm.startBroadcast(pk);
        IdentityArbiterRegistry registry = deployRegistry(deployer);
        ArbiterSelectionVRF selector = deploySelectorFromEnv(registry);
        registry.setSelectionContract(address(selector));
        TradeEscrowV2 escrow = deployEscrowFromEnv(token, deployer, selector);
        selector.setEscrowRequester(address(escrow));
        TraceabilityAnchor traceability = deployAnchorFromEnv(address(escrow));
        transferGovernance(registry, traceability, deployer);
        vm.stopBroadcast();

        console2.log("registry:", address(registry));
        console2.log("vrfSelector:", address(selector));
        console2.log("escrowV2:", address(escrow));
        console2.log("traceability:", address(traceability));
        console2.log("registryOwner:", registry.owner());
        console2.log("traceabilityOwner:", traceability.owner());
        console2.log("token:", token);
        console2.log("chainId:", block.chainid);
        console2.log("deployer:", deployer);
    }

    function deployRegistry(address initialOwner) internal returns (IdentityArbiterRegistry) {
        return new IdentityArbiterRegistry(initialOwner);
    }

    function deploySelectorFromEnv(IdentityArbiterRegistry registry) internal returns (ArbiterSelectionVRF) {
        bytes32 keyHash =
            vm.envOr("VRF_KEY_HASH", bytes32(0x816bedba8a50b294e5cbd47842baf240c2385f2eaf719edbd4f250a137a8c899));
        address coordinator = vm.envOr("VRF_COORDINATOR", address(0x343300b5d84D444B2ADc9116FEF1bED02BE49Cf2));
        return new ArbiterSelectionVRF(
            coordinator,
            address(registry),
            keyHash,
            vm.envUint("VRF_SUBSCRIPTION_ID"),
            uint16(vm.envOr("VRF_CONFIRMATIONS", uint256(3))),
            uint32(vm.envOr("VRF_CALLBACK_GAS_LIMIT", uint256(700_000))),
            vm.envOr("VRF_NATIVE_PAYMENT", true)
        );
    }

    function deployEscrowFromEnv(address token, address deployer, ArbiterSelectionVRF selector)
        internal
        returns (TradeEscrowV2)
    {
        address treasury = vm.envOr("TREASURY", deployer);
        uint16 feeBps = uint16(vm.envOr("FEE_BPS", uint256(100)));
        return new TradeEscrowV2(IERC20(token), treasury, feeBps, selector);
    }

    function deployAnchorFromEnv(address escrow) internal returns (TraceabilityAnchor) {
        address legacyEscrow = vm.envAddress("LEGACY_ESCROW");
        require(legacyEscrow != address(0) && legacyEscrow.code.length > 0, "LEGACY_ESCROW must be deployed");
        require(legacyEscrow != escrow, "Legacy and current escrow must differ");
        return new TraceabilityAnchor(legacyEscrow, escrow);
    }

    function transferGovernance(
        IdentityArbiterRegistry registry,
        TraceabilityAnchor traceability,
        address deployer
    ) internal {
        address registryOwner = vm.envOr("REGISTRY_OWNER", deployer);
        if (registryOwner != deployer) registry.transferOwnership(registryOwner);
        address traceabilityOwner = vm.envOr("TRACEABILITY_OWNER", deployer);
        if (traceabilityOwner != deployer) traceability.transferOwnership(traceabilityOwner);
    }
}
