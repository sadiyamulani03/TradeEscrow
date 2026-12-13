// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title Mock Dirham Digital Stablecoin (mDDSC)
/// @notice TESTNET ONLY. 2-decimal ERC-20 mimicking an AED-pegged stablecoin.
///         Anyone can mint (capped per call). It has no value and no backing.
contract MockDDSC is ERC20 {
    /// @dev 1,000,000.00 mDDSC per mint call.
    uint256 public constant MAX_MINT_PER_CALL = 100_000_000;

    error MintTooLarge();

    constructor() ERC20("Mock Dirham Digital Stablecoin", "mDDSC") {}

    function decimals() public pure override returns (uint8) {
        return 2;
    }

    function mint(address to, uint256 amount) external {
        if (amount > MAX_MINT_PER_CALL) revert MintTooLarge();
        _mint(to, amount);
    }
}
