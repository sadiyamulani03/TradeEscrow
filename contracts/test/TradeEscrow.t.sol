// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

import {Test} from "forge-std/Test.sol";
import {TradeEscrow} from "../src/TradeEscrow.sol";
import {MockDDSC} from "../src/MockDDSC.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

contract TradeEscrowBase is Test {
    TradeEscrow internal escrow;
    MockDDSC internal token;

    address internal owner = makeAddr("owner");
    address internal treasury = makeAddr("treasury");
    address internal exporter = makeAddr("exporter");
    address internal importer = makeAddr("importer");
    address internal arbiter = makeAddr("arbiter");
    address internal stranger = makeAddr("stranger");

    uint256 internal constant AMOUNT = 1_000_00; // 1,000.00 mDDSC
    uint16 internal constant FEE = 100; // 1%
    uint40 internal constant WINDOW = 1 days;
    uint40 internal deadline;
    bytes32 internal constant SALT = bytes32(uint256(1));
    bytes32 internal constant EVIDENCE = keccak256("bill-of-lading-123");

    event DealOpened(
        bytes32 indexed dealId,
        address indexed exporter,
        address indexed importer,
        address arbiter,
        uint256 amount,
        uint40 exportDeadline,
        uint40 disputeWindow,
        uint16 feeBps
    );
    event DealFunded(bytes32 indexed dealId, address indexed importer, uint256 amount);
    event DealShipped(bytes32 indexed dealId, bytes32 evidenceHash, uint40 shippedAt);
    event DealReleased(bytes32 indexed dealId, uint256 toExporter, uint256 fee);

    function setUp() public virtual {
        vm.warp(1_700_000_000);
        token = new MockDDSC();
        vm.prank(owner);
        escrow = new TradeEscrow(IERC20(address(token)), treasury, FEE);
        token.mint(importer, 10_000_00);
        vm.prank(importer);
        token.approve(address(escrow), type(uint256).max);
        deadline = uint40(block.timestamp + 7 days);
    }

    function _open() internal returns (bytes32 id) {
        vm.prank(exporter);
        id = escrow.openDeal(importer, arbiter, AMOUNT, deadline, WINDOW, SALT);
    }

    function _fund() internal returns (bytes32 id) {
        id = _open();
        vm.prank(importer);
        escrow.fund(id);
    }

    function _ship() internal returns (bytes32 id) {
        id = _fund();
        vm.prank(exporter);
        escrow.markShipped(id, EVIDENCE);
    }

    function _dispute() internal returns (bytes32 id) {
        id = _ship();
        vm.prank(importer);
        escrow.dispute(id);
    }

    function _status(bytes32 id) internal view returns (TradeEscrow.Status) {
        return escrow.getDeal(id).status;
    }
}

contract TradeEscrowTest is TradeEscrowBase {
    // ───────── openDeal ─────────
    function test_openDeal_storesTermsAndEmits() public {
        bytes32 expected = escrow.computeDealId(exporter, importer, arbiter, AMOUNT, deadline, WINDOW, SALT);
        vm.expectEmit(true, true, true, true);
        emit DealOpened(expected, exporter, importer, arbiter, AMOUNT, deadline, WINDOW, FEE);
        bytes32 id = _open();
        assertEq(id, expected);
        TradeEscrow.Deal memory d = escrow.getDeal(id);
        assertEq(d.exporter, exporter);
        assertEq(d.importer, importer);
        assertEq(d.arbiter, arbiter);
        assertEq(d.amount, AMOUNT);
        assertEq(d.feeBps, FEE);
        assertEq(uint8(d.status), uint8(TradeEscrow.Status.Unfunded));
    }

    function test_openDeal_duplicateReverts_butSaltAllowsReuse() public {
        _open();
        vm.prank(exporter);
        vm.expectRevert(TradeEscrow.DealExists.selector);
        escrow.openDeal(importer, arbiter, AMOUNT, deadline, WINDOW, SALT);

        vm.prank(exporter);
        bytes32 id2 = escrow.openDeal(importer, arbiter, AMOUNT, deadline, WINDOW, bytes32(uint256(2)));
        assertEq(uint8(_status(id2)), uint8(TradeEscrow.Status.Unfunded));
    }

    function test_openDeal_cancelledDoesNotBurnTermsForever() public {
        bytes32 id = _open();
        vm.prank(exporter);
        escrow.cancelUnfunded(id);
        // same terms are blocked (same id) but a new salt works
        vm.prank(exporter);
        vm.expectRevert(TradeEscrow.DealExists.selector);
        escrow.openDeal(importer, arbiter, AMOUNT, deadline, WINDOW, SALT);
        vm.prank(exporter);
        escrow.openDeal(importer, arbiter, AMOUNT, deadline, WINDOW, bytes32(uint256(99)));
    }

    function test_openDeal_invalidParams() public {
        vm.startPrank(exporter);
        vm.expectRevert(TradeEscrow.InvalidParams.selector);
        escrow.openDeal(address(0), arbiter, AMOUNT, deadline, WINDOW, SALT);
        vm.expectRevert(TradeEscrow.InvalidParams.selector);
        escrow.openDeal(importer, address(0), AMOUNT, deadline, WINDOW, SALT);
        vm.expectRevert(TradeEscrow.InvalidParams.selector);
        escrow.openDeal(exporter, arbiter, AMOUNT, deadline, WINDOW, SALT); // importer == exporter
        vm.expectRevert(TradeEscrow.InvalidParams.selector);
        escrow.openDeal(importer, exporter, AMOUNT, deadline, WINDOW, SALT); // arbiter == exporter
        vm.expectRevert(TradeEscrow.InvalidParams.selector);
        escrow.openDeal(importer, importer, AMOUNT, deadline, WINDOW, SALT); // arbiter == importer
        vm.expectRevert(TradeEscrow.InvalidParams.selector);
        escrow.openDeal(importer, arbiter, 0, deadline, WINDOW, SALT);
        vm.expectRevert(TradeEscrow.InvalidParams.selector);
        escrow.openDeal(importer, arbiter, uint256(type(uint96).max) + 1, deadline, WINDOW, SALT);
        vm.expectRevert(TradeEscrow.InvalidParams.selector);
        escrow.openDeal(importer, arbiter, AMOUNT, uint40(block.timestamp), WINDOW, SALT);
        vm.expectRevert(TradeEscrow.InvalidParams.selector);
        escrow.openDeal(importer, arbiter, AMOUNT, uint40(block.timestamp + 366 days), WINDOW, SALT);
        vm.expectRevert(TradeEscrow.InvalidParams.selector);
        escrow.openDeal(importer, arbiter, AMOUNT, deadline, 4 minutes, SALT);
        vm.expectRevert(TradeEscrow.InvalidParams.selector);
        escrow.openDeal(importer, arbiter, AMOUNT, deadline, 91 days, SALT);
        vm.stopPrank();
    }

    // ───────── fund ─────────
    function test_fund_locksTokens() public {
        bytes32 id = _open();
        vm.expectEmit(true, true, false, true);
        emit DealFunded(id, importer, AMOUNT);
        vm.prank(importer);
        escrow.fund(id);
        assertEq(token.balanceOf(address(escrow)), AMOUNT);
        assertEq(uint8(_status(id)), uint8(TradeEscrow.Status.Funded));
    }

    function test_fund_onlyImporter() public {
        bytes32 id = _open();
        vm.prank(exporter);
        vm.expectRevert(TradeEscrow.NotAuthorized.selector);
        escrow.fund(id);
    }

    function test_fund_twiceReverts() public {
        bytes32 id = _fund();
        vm.prank(importer);
        vm.expectRevert(abi.encodeWithSelector(TradeEscrow.WrongStatus.selector, TradeEscrow.Status.Funded));
        escrow.fund(id);
    }

    function test_fund_afterDeadlineReverts() public {
        bytes32 id = _open();
        vm.warp(deadline + 1);
        vm.prank(importer);
        vm.expectRevert(TradeEscrow.TooLate.selector);
        escrow.fund(id);
    }

    function test_fund_unknownDeal() public {
        vm.prank(importer);
        vm.expectRevert(TradeEscrow.DealNotFound.selector);
        escrow.fund(bytes32(uint256(123)));
    }

    // ───────── markShipped ─────────
    function test_markShipped_storesEvidence() public {
        bytes32 id = _fund();
        vm.expectEmit(true, false, false, true);
        emit DealShipped(id, EVIDENCE, uint40(block.timestamp));
        vm.prank(exporter);
        escrow.markShipped(id, EVIDENCE);
        TradeEscrow.Deal memory d = escrow.getDeal(id);
        assertEq(d.evidenceHash, EVIDENCE);
        assertEq(d.shippedAt, block.timestamp);
        assertEq(uint8(d.status), uint8(TradeEscrow.Status.Shipped));
    }

    function test_markShipped_guards() public {
        bytes32 id = _open();
        vm.prank(exporter);
        vm.expectRevert(abi.encodeWithSelector(TradeEscrow.WrongStatus.selector, TradeEscrow.Status.Unfunded));
        escrow.markShipped(id, EVIDENCE);

        vm.prank(importer);
        escrow.fund(id);

        vm.prank(importer);
        vm.expectRevert(TradeEscrow.NotAuthorized.selector);
        escrow.markShipped(id, EVIDENCE);

        vm.prank(exporter);
        vm.expectRevert(TradeEscrow.InvalidParams.selector);
        escrow.markShipped(id, bytes32(0));

        vm.warp(deadline + 1);
        vm.prank(exporter);
        vm.expectRevert(TradeEscrow.TooLate.selector);
        escrow.markShipped(id, EVIDENCE);
    }

    // ───────── approve (immediate payout) ─────────
    function test_approve_paysExporterImmediatelyMinusFee() public {
        bytes32 id = _ship();
        uint256 fee = (AMOUNT * FEE) / 10_000;
        vm.expectEmit(true, false, false, true);
        emit DealReleased(id, AMOUNT - fee, fee);
        vm.prank(importer);
        escrow.approve(id);
        assertEq(token.balanceOf(exporter), AMOUNT - fee);
        assertEq(token.balanceOf(treasury), fee);
        assertEq(token.balanceOf(address(escrow)), 0);
        assertEq(uint8(_status(id)), uint8(TradeEscrow.Status.Released));
    }

    function test_approve_guards() public {
        bytes32 id = _fund();
        vm.prank(importer);
        vm.expectRevert(abi.encodeWithSelector(TradeEscrow.WrongStatus.selector, TradeEscrow.Status.Funded));
        escrow.approve(id);

        vm.prank(exporter);
        escrow.markShipped(id, EVIDENCE);

        vm.prank(exporter);
        vm.expectRevert(TradeEscrow.NotAuthorized.selector);
        escrow.approve(id);
        vm.prank(arbiter);
        vm.expectRevert(TradeEscrow.NotAuthorized.selector);
        escrow.approve(id);

        vm.prank(importer);
        escrow.approve(id);
        vm.prank(importer);
        vm.expectRevert(abi.encodeWithSelector(TradeEscrow.WrongStatus.selector, TradeEscrow.Status.Released));
        escrow.approve(id); // no double pay
    }

    function test_approve_zeroFee() public {
        vm.prank(owner);
        escrow.setFeeBps(0);
        bytes32 id = _ship();
        vm.prank(importer);
        escrow.approve(id);
        assertEq(token.balanceOf(exporter), AMOUNT);
        assertEq(token.balanceOf(treasury), 0);
    }

    // ───────── claimAfterWindow ─────────
    function test_claimAfterWindow_silentImporter() public {
        bytes32 id = _ship();
        vm.prank(stranger);
        vm.expectRevert(TradeEscrow.TooEarly.selector);
        escrow.claimAfterWindow(id);

        vm.warp(block.timestamp + WINDOW); // boundary: still too early
        vm.prank(stranger);
        vm.expectRevert(TradeEscrow.TooEarly.selector);
        escrow.claimAfterWindow(id);

        vm.warp(block.timestamp + 1);
        vm.prank(stranger); // anyone can trigger, funds still go to exporter
        escrow.claimAfterWindow(id);
        assertEq(token.balanceOf(exporter), AMOUNT - (AMOUNT * FEE) / 10_000);
        assertEq(uint8(_status(id)), uint8(TradeEscrow.Status.Released));
    }

    function test_claimAfterWindow_notShippedReverts() public {
        bytes32 id = _fund();
        vm.warp(deadline + 30 days);
        vm.expectRevert(abi.encodeWithSelector(TradeEscrow.WrongStatus.selector, TradeEscrow.Status.Funded));
        escrow.claimAfterWindow(id);
    }

    // ───────── reclaimIfNotShipped ─────────
    function test_reclaim_afterDeadline_fullRefundNoFee() public {
        bytes32 id = _fund();
        uint256 before = token.balanceOf(importer);

        vm.prank(importer);
        vm.expectRevert(TradeEscrow.TooEarly.selector);
        escrow.reclaimIfNotShipped(id);

        vm.warp(deadline + 1);
        vm.prank(exporter);
        vm.expectRevert(TradeEscrow.NotAuthorized.selector);
        escrow.reclaimIfNotShipped(id);

        vm.prank(importer);
        escrow.reclaimIfNotShipped(id);
        assertEq(token.balanceOf(importer), before + AMOUNT);
        assertEq(token.balanceOf(treasury), 0);
        assertEq(uint8(_status(id)), uint8(TradeEscrow.Status.Reclaimed));
    }

    function test_reclaim_shippedDealReverts() public {
        bytes32 id = _ship();
        vm.warp(deadline + 1);
        vm.prank(importer);
        vm.expectRevert(abi.encodeWithSelector(TradeEscrow.WrongStatus.selector, TradeEscrow.Status.Shipped));
        escrow.reclaimIfNotShipped(id);
    }

    // ───────── cancelUnfunded ─────────
    function test_cancel_byEitherParty() public {
        bytes32 id = _open();
        vm.prank(stranger);
        vm.expectRevert(TradeEscrow.NotAuthorized.selector);
        escrow.cancelUnfunded(id);
        vm.prank(importer);
        escrow.cancelUnfunded(id);
        assertEq(uint8(_status(id)), uint8(TradeEscrow.Status.Cancelled));
    }

    function test_cancel_fundedReverts() public {
        bytes32 id = _fund();
        vm.prank(exporter);
        vm.expectRevert(abi.encodeWithSelector(TradeEscrow.WrongStatus.selector, TradeEscrow.Status.Funded));
        escrow.cancelUnfunded(id);
    }

    // ───────── dispute ─────────
    function test_dispute_byParties_withinWindow() public {
        bytes32 id = _ship();
        vm.prank(arbiter);
        vm.expectRevert(TradeEscrow.NotAuthorized.selector);
        escrow.dispute(id);
        vm.prank(exporter);
        escrow.dispute(id);
        assertEq(uint8(_status(id)), uint8(TradeEscrow.Status.Disputed));
        assertEq(escrow.getDeal(id).disputedAt, block.timestamp);
    }

    function test_dispute_afterWindowReverts_boundaryInclusive() public {
        bytes32 id = _ship();
        vm.warp(block.timestamp + WINDOW); // exactly at the end: allowed
        vm.prank(importer);
        escrow.dispute(id);

        bytes32 id2 = escrow.computeDealId(exporter, importer, arbiter, AMOUNT, deadline, WINDOW, bytes32(uint256(5)));
        vm.prank(exporter);
        escrow.openDeal(importer, arbiter, AMOUNT, deadline, WINDOW, bytes32(uint256(5)));
        vm.prank(importer);
        escrow.fund(id2);
        vm.prank(exporter);
        escrow.markShipped(id2, EVIDENCE);
        vm.warp(block.timestamp + WINDOW + 1);
        vm.prank(importer);
        vm.expectRevert(TradeEscrow.TooLate.selector);
        escrow.dispute(id2);
    }

    function test_dispute_wrongStatus() public {
        bytes32 id = _fund();
        vm.prank(importer);
        vm.expectRevert(abi.encodeWithSelector(TradeEscrow.WrongStatus.selector, TradeEscrow.Status.Funded));
        escrow.dispute(id);
    }

    // ───────── resolve / timeout ─────────
    function test_resolve_fullToImporter() public {
        bytes32 id = _dispute();
        uint256 before = token.balanceOf(importer);
        vm.prank(arbiter);
        escrow.resolve(id, 10_000);
        assertEq(token.balanceOf(importer), before + AMOUNT);
        assertEq(token.balanceOf(exporter), 0);
        assertEq(token.balanceOf(treasury), 0); // no fee when exporter gets nothing
        assertEq(uint8(_status(id)), uint8(TradeEscrow.Status.Resolved));
    }

    function test_resolve_fullToExporter_chargesFee() public {
        bytes32 id = _dispute();
        vm.prank(arbiter);
        escrow.resolve(id, 0);
        uint256 fee = (AMOUNT * FEE) / 10_000;
        assertEq(token.balanceOf(exporter), AMOUNT - fee);
        assertEq(token.balanceOf(treasury), fee);
    }

    function test_resolve_proRataSplit() public {
        bytes32 id = _dispute();
        uint256 before = token.balanceOf(importer);
        vm.prank(arbiter);
        escrow.resolve(id, 3_000); // importer 30%
        uint256 toImporter = (AMOUNT * 3_000) / 10_000; // 300.00
        uint256 exporterShare = AMOUNT - toImporter; // 700.00
        uint256 fee = (exporterShare * FEE) / 10_000;
        assertEq(token.balanceOf(importer), before + toImporter);
        assertEq(token.balanceOf(exporter), exporterShare - fee);
        assertEq(token.balanceOf(treasury), fee);
        assertEq(token.balanceOf(address(escrow)), 0, "no dust stranded");
    }

    function test_resolve_guards() public {
        bytes32 id = _dispute();
        vm.prank(importer);
        vm.expectRevert(TradeEscrow.NotAuthorized.selector);
        escrow.resolve(id, 5_000);
        vm.prank(arbiter);
        vm.expectRevert(TradeEscrow.InvalidParams.selector);
        escrow.resolve(id, 10_001);
        vm.warp(block.timestamp + WINDOW + 1);
        vm.prank(arbiter);
        vm.expectRevert(TradeEscrow.TooLate.selector);
        escrow.resolve(id, 5_000);
    }

    function test_resolve_notDisputedReverts() public {
        bytes32 id = _ship();
        vm.prank(arbiter);
        vm.expectRevert(abi.encodeWithSelector(TradeEscrow.WrongStatus.selector, TradeEscrow.Status.Shipped));
        escrow.resolve(id, 5_000);
    }

    function test_resolveTimeout_fiftyFifty() public {
        bytes32 id = _dispute();
        vm.prank(stranger);
        vm.expectRevert(TradeEscrow.TooEarly.selector);
        escrow.resolveTimeout(id);

        vm.warp(block.timestamp + WINDOW + 1);
        uint256 before = token.balanceOf(importer);
        vm.prank(stranger);
        escrow.resolveTimeout(id);
        uint256 half = AMOUNT / 2;
        uint256 fee = (half * FEE) / 10_000;
        assertEq(token.balanceOf(importer), before + half);
        assertEq(token.balanceOf(exporter), half - fee);
        assertEq(token.balanceOf(treasury), fee);
        assertEq(token.balanceOf(address(escrow)), 0);
    }

    function test_resolveTimeout_wrongStatus() public {
        bytes32 id = _ship();
        vm.expectRevert(abi.encodeWithSelector(TradeEscrow.WrongStatus.selector, TradeEscrow.Status.Shipped));
        escrow.resolveTimeout(id);
    }

    function test_oddAmount_noDustStranded() public {
        vm.prank(exporter);
        bytes32 id = escrow.openDeal(importer, arbiter, 12_345, deadline, WINDOW, bytes32(uint256(77)));
        vm.prank(importer);
        escrow.fund(id);
        vm.prank(exporter);
        escrow.markShipped(id, EVIDENCE);
        vm.prank(importer);
        escrow.dispute(id);
        vm.prank(arbiter);
        escrow.resolve(id, 3_333);
        assertEq(token.balanceOf(address(escrow)), 0);
    }

    // ───────── admin ─────────
    function test_feeChange_doesNotAffectExistingDeals() public {
        bytes32 id = _ship(); // snapshot 1%
        vm.prank(owner);
        escrow.setFeeBps(300);
        vm.prank(importer);
        escrow.approve(id);
        assertEq(token.balanceOf(treasury), (AMOUNT * FEE) / 10_000);
    }

    function test_setFee_cappedAndOwnerOnly() public {
        vm.prank(owner);
        vm.expectRevert(TradeEscrow.FeeTooHigh.selector);
        escrow.setFeeBps(301);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        escrow.setFeeBps(10);
    }

    function test_setTreasury() public {
        vm.prank(owner);
        vm.expectRevert(TradeEscrow.InvalidParams.selector);
        escrow.setTreasury(address(0));
        vm.prank(owner);
        escrow.setTreasury(stranger);
        assertEq(escrow.treasury(), stranger);
    }

    function test_pause_blocksOnlyNewDeals() public {
        bytes32 id = _ship();
        vm.prank(owner);
        escrow.pause();

        vm.prank(exporter);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        escrow.openDeal(importer, arbiter, AMOUNT, deadline, WINDOW, bytes32(uint256(8)));

        // existing deal still settles while paused
        vm.prank(importer);
        escrow.approve(id);
        assertEq(uint8(_status(id)), uint8(TradeEscrow.Status.Released));

        vm.prank(owner);
        escrow.unpause();
        vm.prank(exporter);
        escrow.openDeal(importer, arbiter, AMOUNT, deadline, WINDOW, bytes32(uint256(8)));
    }

    function test_constructor_guards() public {
        vm.expectRevert(TradeEscrow.InvalidParams.selector);
        new TradeEscrow(IERC20(address(0)), treasury, 0);
        vm.expectRevert(TradeEscrow.InvalidParams.selector);
        new TradeEscrow(IERC20(address(token)), address(0), 0);
        vm.expectRevert(TradeEscrow.FeeTooHigh.selector);
        new TradeEscrow(IERC20(address(token)), treasury, 301);
    }

    function test_ownerCannotTouchFunds() public {
        bytes32 id = _fund();
        // no function exists for the owner to withdraw; escrow balance stays put
        vm.prank(owner);
        escrow.pause();
        assertEq(token.balanceOf(address(escrow)), AMOUNT);
        assertEq(uint8(_status(id)), uint8(TradeEscrow.Status.Funded));
    }

    function test_mockToken() public {
        assertEq(token.decimals(), 2);
        assertEq(token.symbol(), "mDDSC");
        uint256 cap = token.MAX_MINT_PER_CALL();
        vm.expectRevert(MockDDSC.MintTooLarge.selector);
        token.mint(stranger, cap + 1);
    }

    // ───────── fuzz ─────────
    function testFuzz_resolve_conservesFunds(uint96 amount, uint16 bps, uint16 feeBps) public {
        amount = uint96(bound(amount, 1, 1_000_000_000_000_00));
        bps = uint16(bound(bps, 0, 10_000));
        feeBps = uint16(bound(feeBps, 0, 300));
        vm.prank(owner);
        escrow.setFeeBps(feeBps);

        deal(address(token), importer, uint256(amount));
        vm.prank(exporter);
        bytes32 id = escrow.openDeal(importer, arbiter, amount, deadline, WINDOW, SALT);
        vm.prank(importer);
        escrow.fund(id);
        vm.prank(exporter);
        escrow.markShipped(id, EVIDENCE);
        vm.prank(importer);
        escrow.dispute(id);

        uint256 impBefore = token.balanceOf(importer);
        vm.prank(arbiter);
        escrow.resolve(id, bps);

        uint256 got = (token.balanceOf(importer) - impBefore) + token.balanceOf(exporter) + token.balanceOf(treasury);
        assertEq(got, amount, "all funds distributed");
        assertEq(token.balanceOf(address(escrow)), 0);
        assertLe(token.balanceOf(treasury), (uint256(amount) * feeBps) / 10_000 + 1);
    }

    function testFuzz_approve_conservesFunds(uint96 amount, uint16 feeBps) public {
        amount = uint96(bound(amount, 1, 1_000_000_000_000_00));
        feeBps = uint16(bound(feeBps, 0, 300));
        vm.prank(owner);
        escrow.setFeeBps(feeBps);
        deal(address(token), importer, uint256(amount));
        vm.prank(exporter);
        bytes32 id = escrow.openDeal(importer, arbiter, amount, deadline, WINDOW, SALT);
        vm.prank(importer);
        escrow.fund(id);
        vm.prank(exporter);
        escrow.markShipped(id, EVIDENCE);
        vm.prank(importer);
        escrow.approve(id);
        assertEq(token.balanceOf(exporter) + token.balanceOf(treasury), amount);
        assertEq(token.balanceOf(address(escrow)), 0);
    }

    function testFuzz_strangerCanNeverMoveFunds(address who) public {
        vm.assume(who != exporter && who != importer && who != arbiter && who != owner);
        bytes32 id = _ship();
        vm.startPrank(who);
        vm.expectRevert();
        escrow.approve(id);
        vm.expectRevert();
        escrow.fund(id);
        vm.expectRevert();
        escrow.markShipped(id, EVIDENCE);
        vm.expectRevert();
        escrow.dispute(id);
        vm.expectRevert();
        escrow.reclaimIfNotShipped(id);
        vm.expectRevert();
        escrow.cancelUnfunded(id);
        vm.expectRevert();
        escrow.resolve(id, 0);
        vm.stopPrank();
        assertEq(token.balanceOf(address(escrow)), AMOUNT);
    }
}

// ───────── hostile tokens ─────────

/// Token that re-enters the escrow while paying out.
contract ReentrantToken is ERC20 {
    TradeEscrow public target;
    bytes32 public dealId;
    bool public armed;

    constructor() ERC20("Evil", "EVIL") {}

    function setTarget(TradeEscrow t) external {
        target = t;
    }

    function arm(bytes32 id) external {
        dealId = id;
        armed = true;
    }

    function mint(address to, uint256 a) external {
        _mint(to, a);
    }

    function decimals() public pure override returns (uint8) {
        return 2;
    }

    function transfer(address to, uint256 value) public override returns (bool) {
        if (armed) {
            armed = false;
            target.claimAfterWindow(dealId); // re-enter
        }
        return super.transfer(to, value);
    }
}

/// Token that burns 1% on transferFrom (fee-on-transfer).
contract TaxToken is ERC20 {
    constructor() ERC20("Tax", "TAX") {}

    function mint(address to, uint256 a) external {
        _mint(to, a);
    }

    function decimals() public pure override returns (uint8) {
        return 2;
    }

    function transferFrom(address from, address to, uint256 value) public override returns (bool) {
        _spendAllowance(from, msg.sender, value);
        uint256 tax = value / 100;
        _burn(from, tax);
        _transfer(from, to, value - tax);
        return true;
    }
}

contract TradeEscrowHostileTokenTest is Test {
    address exporter = makeAddr("exporter");
    address importer = makeAddr("importer");
    address arbiter = makeAddr("arbiter");
    address treasury = makeAddr("treasury");

    function test_reentrancyBlocked() public {
        ReentrantToken evil = new ReentrantToken();
        TradeEscrow e = new TradeEscrow(IERC20(address(evil)), treasury, 0);
        evil.setTarget(e);
        evil.mint(importer, 1_000_00);
        vm.prank(importer);
        evil.approve(address(e), type(uint256).max);

        uint40 dl = uint40(block.timestamp + 7 days);
        vm.prank(exporter);
        bytes32 id = e.openDeal(importer, arbiter, 1_000_00, dl, 1 days, bytes32(0));
        vm.prank(importer);
        e.fund(id);
        vm.prank(exporter);
        e.markShipped(id, keccak256("x"));
        vm.warp(block.timestamp + 1 days + 1);

        evil.arm(id);
        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        e.claimAfterWindow(id);
        // whole tx reverted: deal still Shipped, funds still locked
        assertEq(uint8(e.getDeal(id).status), uint8(TradeEscrow.Status.Shipped));
        assertEq(evil.balanceOf(address(e)), 1_000_00);
    }

    function test_feeOnTransferTokenRejected() public {
        TaxToken tax = new TaxToken();
        TradeEscrow e = new TradeEscrow(IERC20(address(tax)), treasury, 0);
        tax.mint(importer, 1_000_00);
        vm.prank(importer);
        tax.approve(address(e), type(uint256).max);
        uint40 dl = uint40(block.timestamp + 7 days);
        vm.prank(exporter);
        bytes32 id = e.openDeal(importer, arbiter, 1_000_00, dl, 1 days, bytes32(0));
        vm.prank(importer);
        vm.expectRevert(TradeEscrow.UnexpectedTransferAmount.selector);
        e.fund(id);
    }
}
