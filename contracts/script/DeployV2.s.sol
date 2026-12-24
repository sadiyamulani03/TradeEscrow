// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IdentityArbiterRegistry} from "../src/v2/IdentityArbiterRegistry.sol";
import {ArbiterSelectionVRF} from "../src/v2/ArbiterSelectionVRF.sol";
import {TradeEscrowV2} from "../src/v2/TradeEscrowV2.sol";
import {TraceabilityAnchor} from "../src/v2/TraceabilityAnchor.sol";

/// Deploys a parallel V2 suite; it does not alter or migrate existing V1 escrow deals.
/// Requires a funded Chainlink VRF v2.5 subscription and the consumer added to that subscription.
contract DeployV2 is Script {
    function run() external {
        uint256 pk = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address deployer = vm.addr(pk);
        address token = vm.envAddress("TOKEN");
        require(token != address(0), "TOKEN required");

        vm.startBroadcast(pk);

        IdentityArbiterRegistry registry = deployRegistry(deployer);
        console2.log("registry:", address(registry));

        bytes32 keyHash =
            vm.envOr("VRF_KEY_HASH", bytes32(0x816bedba8a50b294e5cbd47842baf240c2385f2eaf719edbd4f250a137a8c899));
        address coordinator = vm.envOr("VRF_COORDINATOR", address(0x343300b5d84D444B2ADc9116FEF1bED02BE49Cf2));
        uint256 subscriptionId = vm.envUint("VRF_SUBSCRIPTION_ID");
        uint16 confirmations = uint16(vm.envOr("VRF_CONFIRMATIONS", uint256(3)));
        uint32 callbackGas = uint32(vm.envOr("VRF_CALLBACK_GAS_LIMIT", uint256(700_000)));
        bool nativePayment = vm.envOr("VRF_NATIVE_PAYMENT", true);
        ArbiterSelectionVRF selector = deploySelector(
            deployer, registry, coordinator, keyHash, subscriptionId, confirmations, callbackGas, nativePayment
        );
        console2.log("vrfSelector:", address(selector));
        console2.log("vrfCoordinator:", coordinator);
        console2.log("vrfSubscriptionId:", subscriptionId);

        registry.setSelectionContract(address(selector));
        address treasury = vm.envOr("TREASURY", deployer);
        TradeEscrowV2 escrow = deployEscrow(token, treasury, uint16(vm.envOr("FEE_BPS", uint256(100))), selector);
        console2.log("escrowV2:", address(escrow));
        console2.log("token:", token);

        selector.setEscrowRequester(address(escrow));
        address registryOwner = vm.envOr("REGISTRY_OWNER", deployer);
        if (registryOwner != deployer) registry.transferOwnership(registryOwner);
        address traceabilityOwner = vm.envOr("TRACEABILITY_OWNER", deployer);
        address legacyEscrow = vm.envOr("LEGACY_ESCROW", address(0));
        TraceabilityAnchor traceability = deployAnchor(legacyEscrow, address(escrow));
        if (traceabilityOwner != deployer) traceability.transferOwnership(traceabilityOwner);
        console2.log("traceability:", address(traceability));
        console2.log("registryOwner:", registry.owner());
        console2.log("traceabilityOwner:", traceability.owner());

        vm.stopBroadcast();

        console2.log("chainId:", block.chainid);
        console2.log("deployer:", deployer);
    }

    function deployRegistry(address deployer) internal returns (IdentityArbiterRegistry) {
        return new IdentityArbiterRegistry(deployer);
    }

    function deploySelector(
        address deployer,
        IdentityArbiterRegistry registry,
        address coordinator,
        bytes32 keyHash,
        uint256 subscriptionId,
        uint16 confirmations,
        uint32 callbackGas,
        bool nativePayment
    ) internal returns (ArbiterSelectionVRF) {
        return new ArbiterSelectionVRF(
            coordinator, address(registry), keyHash, subscriptionId, confirmations, callbackGas, nativePayment
        );
    }

    function deployEscrow(address token, address treasury, uint16 feeBps, ArbiterSelectionVRF selector)
        internal
        returns (TradeEscrowV2)
    {
        return new TradeEscrowV2(IERC20(token), treasury, feeBps, selector);
    }

    function deployAnchor(address legacyEscrow, address escrowV2) internal returns (TraceabilityAnchor) {
        return new TraceabilityAnchor(legacyEscrow, escrowV2);
    }
}
