// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;
import {Test} from "forge-std/Test.sol";
import {TradeEscrowV2, IArbiterSelectionV2} from "../../src/v2/TradeEscrowV2.sol";
import {MockDDSC} from "../../src/MockDDSC.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

contract MockArbiterSelector is IArbiterSelectionV2 {
    uint256 public nextId = 1;
    address public consumer;
    bool public exporterVerified = true;
    bool public importerVerified = true;
    bool public sharedIdentity;

    function setConsumer(address value) external {
        consumer = value;
    }

    function setVerification(bool exporterOk, bool importerOk, bool sameDid) external {
        exporterVerified = exporterOk;
        importerVerified = importerOk;
        sharedIdentity = sameDid;
    }

    function hasApprovedRole(address, bytes32 role) external view returns (bool) {
        return
            role == keccak256("exporter") ? exporterVerified : role == keccak256("importer") ? importerVerified : false;
    }

    function sameIdentity(address, address) external view returns (bool) {
        return sharedIdentity;
    }
    function cancelSelection(uint256) external {}
    function releaseCase(address) external {}

    function requestSelection(address, address, bytes32[] calldata) external returns (uint256) {
        return nextId++;
    }

    function fulfill(uint256 id, address arbiter) external {
        TradeEscrowV2(consumer).onArbiterSelected(id, arbiter);
    }
}

contract TradeEscrowV2Test is Test {
    MockDDSC token;
    MockArbiterSelector selector;
    TradeEscrowV2 escrow;
    address treasury = makeAddr("treasury");
    address exporter = makeAddr("exporter");
    address importer = makeAddr("importer");
    address arbiter = makeAddr("arbiter");

    function setUp() public {
        token = new MockDDSC();
        selector = new MockArbiterSelector();
        escrow = new TradeEscrowV2(IERC20(address(token)), treasury, 100, selector);
        selector.setConsumer(address(escrow));
    }

    function test_onlyVRFSelectedArbiterCanCreateDeal() public {
        bytes32[] memory skills = new bytes32[](0);
        vm.prank(exporter);
        uint256 requestId =
            escrow.requestDeal(importer, 1000, uint40(block.timestamp + 1 days), 1 days, keccak256("salt"), skills);
        (address pendingExporter, address pendingImporter,,,,, bool exists) = escrow.pendingDeals(requestId);
        assertTrue(exists);
        assertEq(pendingExporter, exporter);
        assertEq(pendingImporter, importer);
        vm.prank(exporter);
        vm.expectRevert(TradeEscrowV2.NotAuthorized.selector);
        escrow.onArbiterSelected(requestId, makeAddr("chosen-by-exporter"));
        selector.fulfill(requestId, arbiter);
        bytes32 id = escrow.computeDealId(
            exporter, importer, arbiter, 1000, uint40(block.timestamp + 1 days), 1 days, keccak256("salt")
        );
        TradeEscrowV2.Deal memory deal = escrow.getDeal(id);
        assertEq(deal.arbiter, arbiter);
        assertEq(uint8(deal.status), uint8(TradeEscrowV2.Status.Unfunded));
    }

    function test_unverifiedRolesAndSameDIDCannotOpenDeal() public {
        bytes32[] memory skills = new bytes32[](0);
        selector.setVerification(false, true, false);
        vm.prank(exporter);
        vm.expectRevert(TradeEscrowV2.NotAuthorized.selector);
        escrow.requestDeal(importer, 1000, uint40(block.timestamp + 1 days), 1 days, keccak256("role"), skills);
        selector.setVerification(true, true, true);
        vm.prank(exporter);
        vm.expectRevert(TradeEscrowV2.NotAuthorized.selector);
        escrow.requestDeal(importer, 1000, uint40(block.timestamp + 1 days), 1 days, keccak256("same-did"), skills);
    }

    function test_failedSelectionDoesNotCreateDeal() public {
        bytes32[] memory skills = new bytes32[](0);
        vm.prank(exporter);
        uint256 requestId =
            escrow.requestDeal(importer, 1000, uint40(block.timestamp + 1 days), 1 days, keccak256("salt"), skills);
        selector.fulfill(requestId, address(0));
        (,,,,,, bool exists) = escrow.pendingDeals(requestId);
        assertFalse(exists);
    }
}
