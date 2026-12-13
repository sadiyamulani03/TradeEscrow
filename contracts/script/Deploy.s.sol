// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {TradeEscrow} from "../src/TradeEscrow.sol";
import {MockDDSC} from "../src/MockDDSC.sol";

/// Usage (Polygon Amoy):
///   forge script script/Deploy.s.sol:Deploy --rpc-url $AMOY_RPC_URL --broadcast \
///     --private-key $DEPLOYER_PRIVATE_KEY --chain-id 80002
/// Env: TREASURY (default = deployer), FEE_BPS (default 100), TOKEN (default = deploy MockDDSC)
contract Deploy is Script {
    function run() external returns (TradeEscrow escrow, address tokenAddr) {
        uint256 pk = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address deployer = vm.addr(pk);
        address treasury = vm.envOr("TREASURY", deployer);
        uint16 feeBps = uint16(vm.envOr("FEE_BPS", uint256(100)));
        tokenAddr = vm.envOr("TOKEN", address(0));

        vm.startBroadcast(pk);
        if (tokenAddr == address(0)) tokenAddr = address(new MockDDSC());
        escrow = new TradeEscrow(IERC20(tokenAddr), treasury, feeBps);
        vm.stopBroadcast();

        console2.log("chainId   :", block.chainid);
        console2.log("deployer  :", deployer);
        console2.log("token     :", tokenAddr);
        console2.log("escrow    :", address(escrow));
        console2.log("treasury  :", treasury);
        console2.log("feeBps    :", feeBps);
    }
}
