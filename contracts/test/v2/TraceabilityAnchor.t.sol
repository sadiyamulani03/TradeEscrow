// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;
import {Test} from "forge-std/Test.sol";
import {TraceabilityAnchor} from "../../src/v2/TraceabilityAnchor.sol";

contract TraceEscrowMock {
    address public exporter;
    address public importer;

    constructor(address e, address i) {
        exporter = e;
        importer = i;
    }

    function getDeal(bytes32)
        external
        view
        returns (address, uint96, address, uint40, uint40, uint8, address, uint40, uint40, uint16, bytes32)
    {
        return (exporter, 100, importer, 0, 300, 1, address(0x1234), 0, 0, 100, bytes32(0));
    }
}

contract TraceabilityAnchorTest is Test {
    TraceabilityAnchor anchor;
    TraceEscrowMock escrow;
    address exporter = makeAddr("exporter");
    address importer = makeAddr("importer");
    address stranger = makeAddr("stranger");
    bytes32 product = keccak256("product-1");
    bytes32 dealId = keccak256("deal-1");

    function setUp() public {
        escrow = new TraceEscrowMock(exporter, importer);
        anchor = new TraceabilityAnchor(address(escrow), address(0));
    }

    function register() internal {
        vm.prank(exporter);
        anchor.registerProduct(product, dealId, exporter, importer);
    }

    function test_exporterRegistersOnlyVerifiedDeal() public {
        register();
        TraceabilityAnchor.Product memory p = anchor.getProduct(product);
        assertEq(p.dealId, dealId);
        assertEq(p.exporter, exporter);
        assertEq(p.importer, importer);
    }

    function test_onlyExporterCanRegister() public {
        vm.prank(stranger);
        vm.expectRevert(TraceabilityAnchor.Unauthorized.selector);
        anchor.registerProduct(product, dealId, exporter, importer);
    }

    function test_appendOnlyHashChain() public {
        register();
        bytes32 first = keccak256("checkpoint-1");
        bytes32 second = keccak256("checkpoint-2");
        vm.prank(exporter);
        anchor.anchorCheckpoint(product, bytes32(0), first);
        vm.prank(importer);
        anchor.anchorCheckpoint(product, first, second);
        TraceabilityAnchor.Product memory p = anchor.getProduct(product);
        assertEq(p.latestHash, second);
        assertEq(p.checkpointCount, 2);
    }

    function test_rejectsBrokenChain() public {
        register();
        vm.prank(exporter);
        vm.expectRevert(TraceabilityAnchor.BrokenHashChain.selector);
        anchor.anchorCheckpoint(product, keccak256("wrong"), keccak256("checkpoint"));
    }

    function test_onlyParticipantsCanAnchor() public {
        register();
        vm.prank(stranger);
        vm.expectRevert(TraceabilityAnchor.Unauthorized.selector);
        anchor.anchorCheckpoint(product, bytes32(0), keccak256("checkpoint"));
    }

    function test_checkpointCannotBeOverwritten() public {
        register();
        bytes32 first = keccak256("first");
        vm.prank(exporter);
        anchor.anchorCheckpoint(product, bytes32(0), first);
        vm.prank(exporter);
        vm.expectRevert(TraceabilityAnchor.BrokenHashChain.selector);
        anchor.anchorCheckpoint(product, bytes32(0), keccak256("replacement"));
    }
}
