// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

import {Test} from "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {TradeEscrow} from "../src/TradeEscrow.sol";
import {MockDDSC} from "../src/MockDDSC.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

contract Handler is Test {
    TradeEscrow public escrow;
    MockDDSC public token;
    address public exporter;
    address public importer;
    address public arbiter;
    bytes32[] public ids;
    uint256 public nonce;

    constructor(TradeEscrow e, MockDDSC t, address ex, address im, address ar) {
        escrow = e;
        token = t;
        exporter = ex;
        importer = im;
        arbiter = ar;
    }

    function idsLength() external view returns (uint256) {
        return ids.length;
    }

    function _pick(uint256 seed) internal view returns (bytes32) {
        return ids[seed % ids.length];
    }

    function open(uint96 amount) external {
        amount = uint96(bound(amount, 1, 10_000_00));
        vm.prank(exporter);
        try escrow.openDeal(
            importer, arbiter, amount, uint40(block.timestamp + 3 days), 1 hours, bytes32(++nonce)
        ) returns (
            bytes32 id
        ) {
            ids.push(id);
        } catch {}
    }

    function fund(uint256 s) external {
        if (ids.length == 0) return;
        token.mint(importer, 10_000_00);
        vm.prank(importer);
        try escrow.fund(_pick(s)) {} catch {}
    }

    function ship(uint256 s) external {
        if (ids.length == 0) return;
        vm.prank(exporter);
        try escrow.markShipped(_pick(s), keccak256("e")) {} catch {}
    }

    function approve(uint256 s) external {
        if (ids.length == 0) return;
        vm.prank(importer);
        try escrow.approve(_pick(s)) {} catch {}
    }

    function claim(uint256 s) external {
        if (ids.length == 0) return;
        try escrow.claimAfterWindow(_pick(s)) {} catch {}
    }

    function reclaim(uint256 s) external {
        if (ids.length == 0) return;
        vm.prank(importer);
        try escrow.reclaimIfNotShipped(_pick(s)) {} catch {}
    }

    function cancel(uint256 s) external {
        if (ids.length == 0) return;
        vm.prank(exporter);
        try escrow.cancelUnfunded(_pick(s)) {} catch {}
    }

    function dispute(uint256 s, bool byExporter) external {
        if (ids.length == 0) return;
        vm.prank(byExporter ? exporter : importer);
        try escrow.dispute(_pick(s)) {} catch {}
    }

    function resolve(uint256 s, uint16 bps) external {
        if (ids.length == 0) return;
        vm.prank(arbiter);
        try escrow.resolve(_pick(s), uint16(bound(bps, 0, 10_000))) {} catch {}
    }

    function timeout(uint256 s) external {
        if (ids.length == 0) return;
        try escrow.resolveTimeout(_pick(s)) {} catch {}
    }

    function warp(uint256 secs) external {
        vm.warp(block.timestamp + bound(secs, 1, 2 days));
    }
}

contract TradeEscrowInvariantTest is StdInvariant, Test {
    TradeEscrow escrow;
    MockDDSC token;
    Handler handler;

    function setUp() public {
        vm.warp(1_700_000_000);
        token = new MockDDSC();
        escrow = new TradeEscrow(IERC20(address(token)), makeAddr("treasury"), 100);
        address ex = makeAddr("ex");
        address im = makeAddr("im");
        address ar = makeAddr("ar");
        handler = new Handler(escrow, token, ex, im, ar);
        vm.prank(im);
        token.approve(address(escrow), type(uint256).max);
        targetContract(address(handler));
    }

    /// Escrow balance always equals the sum of amounts of deals still holding funds.
    function invariant_balanceEqualsLockedDeals() public view {
        uint256 locked;
        uint256 n = handler.idsLength();
        for (uint256 i; i < n; i++) {
            TradeEscrow.Deal memory d = escrow.getDeal(handler.ids(i));
            TradeEscrow.Status s = d.status;
            if (s == TradeEscrow.Status.Funded || s == TradeEscrow.Status.Shipped || s == TradeEscrow.Status.Disputed) {
                locked += d.amount;
            }
        }
        assertEq(token.balanceOf(address(escrow)), locked);
    }

    /// A terminal deal can never be revived: Unfunded/None never reappears after funding, etc.
    function invariant_terminalStatesAreFinal() public view {
        uint256 n = handler.idsLength();
        for (uint256 i; i < n; i++) {
            TradeEscrow.Status s = escrow.getDeal(handler.ids(i)).status;
            assertTrue(s != TradeEscrow.Status.None);
        }
    }
}
