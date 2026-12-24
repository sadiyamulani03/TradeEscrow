// SPDX-License-Identifier: MIT

pragma solidity 0.8.20;

import {Test} from "forge-std/Test.sol";
import {IdentityArbiterRegistry} from "../../src/v2/IdentityArbiterRegistry.sol";
import {ArbiterSelectionVRF} from "../../src/v2/ArbiterSelectionVRF.sol";

contract MockVRFCoordinatorV25 {
    uint256 public nextRequestId = 1;

    function requestRandomWords(ArbiterSelectionVRFRequest calldata) external returns (uint256) {
        return nextRequestId++;
    }

    struct ArbiterSelectionVRFRequest {
        bytes32 keyHash;
        uint256 subId;
        uint16 requestConfirmations;
        uint32 callbackGasLimit;
        uint32 numWords;
        bytes extraArgs;
    }

    function fulfill(address consumer, uint256 requestId, uint256 word) external {
        uint256[] memory words = new uint256[](1);
        words[0] = word;
        (bool ok,) =
            consumer.call(abi.encodeWithSignature("rawFulfillRandomWords(uint256,uint256[])", requestId, words));
        require(ok, "callback failed");
    }
}

contract ArbiterSelectionVRFTest is Test {
    IdentityArbiterRegistry registry;
    ArbiterSelectionVRF selector;
    MockVRFCoordinatorV25 coordinator;
    address owner = address(this);
    address exporter = makeAddr("exporter");
    address importer = makeAddr("importer");
    address a1 = makeAddr("arbiter-one");
    address a2 = makeAddr("arbiter-two");
    // The escrow contract is the only party allowed to request selection and to
    // receive the VRF callback; in tests the test contract plays that role.
    bytes32 constant ARBITER = keccak256("arbiter");
    bytes32 constant SKILL = keccak256("electronics");

    function setUp() public {
        registry = new IdentityArbiterRegistry(owner);
        coordinator = new MockVRFCoordinatorV25();
        selector =
            new ArbiterSelectionVRF(address(coordinator), address(registry), keccak256("key"), 1, 3, 500_000, false);
        selector.setEscrowRequester(address(this));
        registry.setSelectionContract(address(selector));
        _approveArbiter(a1);
        _approveArbiter(a2);
    }

    /// The VRF selection contract calls back into the escrow requester.
    function onArbiterSelected(uint256 requestId, address arbiter) external {}

    function _approveArbiter(address wallet) internal {
        registry.registerIdentity(wallet, keccak256(abi.encode(wallet)));
        registry.reviewRole(
            wallet, ARBITER, true, keccak256(abi.encode("proof", wallet)), uint40(block.timestamp + 30 days)
        );
        bytes32[] memory skills = new bytes32[](1);
        skills[0] = SKILL;
        vm.prank(wallet);
        registry.setArbiterProfile(true, true, 3, skills);
    }

    function test_oneDIDCanHaveMultipleRolesAndCannotBeReused() public {
        address person = makeAddr("person");
        bytes32 did = keccak256("did:example:person");
        registry.registerIdentity(person, did);
        registry.reviewRole(person, keccak256("importer"), true, keccak256("kyc"), uint40(block.timestamp + 1 days));
        registry.reviewRole(person, keccak256("exporter"), true, keccak256("company"), uint40(block.timestamp + 1 days));
        assertEq(registry.didController(did), person);
        IdentityArbiterRegistry.RoleCredential memory importerCredential =
            registry.getRoleCredential(person, keccak256("importer"));
        IdentityArbiterRegistry.RoleCredential memory exporterCredential =
            registry.getRoleCredential(person, keccak256("exporter"));
        assertEq(uint8(importerCredential.status), uint8(IdentityArbiterRegistry.RoleStatus.Approved));
        assertEq(uint8(exporterCredential.status), uint8(IdentityArbiterRegistry.RoleStatus.Approved));
        vm.expectRevert(IdentityArbiterRegistry.AlreadyRegistered.selector);
        registry.registerIdentity(makeAddr("other"), did);
    }

    function test_walletLinkRequiresNewWalletAcceptanceAndSharesDIDRoles() public {
        address person = makeAddr("person-linked");
        address secondWallet = makeAddr("second-wallet");
        bytes32 did = keccak256("did:example:linked");
        registry.registerIdentity(person, did);
        registry.reviewRole(person, keccak256("importer"), true, keccak256("proof"), uint40(block.timestamp + 1 days));
        vm.prank(person);
        registry.requestWalletLink(secondWallet);
        assertEq(registry.walletDid(secondWallet), bytes32(0));
        vm.prank(secondWallet);
        registry.acceptWalletLink();
        assertEq(registry.walletDid(secondWallet), did);
        IdentityArbiterRegistry.RoleCredential memory credential =
            registry.getRoleCredential(secondWallet, keccak256("importer"));
        assertEq(uint8(credential.status), uint8(IdentityArbiterRegistry.RoleStatus.Approved));
    }

    function test_selectionUsesOnlyRegistryEligibleCandidatesAndVRFCallback() public {
        bytes32[] memory skills = new bytes32[](1);
        skills[0] = SKILL;
        vm.prank(address(this));
        uint256 requestId = selector.requestSelection(exporter, importer, skills);
        address[] memory candidates = selector.candidatesFor(requestId);
        assertEq(candidates.length, 2);
        coordinator.fulfill(address(selector), requestId, 1);
        (address selected, bool fulfilled) = _selection(requestId);
        assertTrue(fulfilled);
        assertEq(selected, candidates[1]);
    }

    function test_neitherPartyCanRequestOrChooseArbiter() public {
        bytes32[] memory skills = new bytes32[](0);
        vm.prank(exporter);
        vm.expectRevert(ArbiterSelectionVRF.Unauthorized.selector);
        selector.requestSelection(exporter, importer, skills);
        vm.prank(importer);
        vm.expectRevert(ArbiterSelectionVRF.Unauthorized.selector);
        selector.requestSelection(exporter, importer, skills);
    }

    function test_capacityIsReservedAndReleasedOnlyThroughEscrowRequester() public {
        bytes32[] memory skills = new bytes32[](1);
        skills[0] = SKILL;
        vm.prank(address(this));
        uint256 requestId = selector.requestSelection(exporter, importer, skills);
        coordinator.fulfill(address(selector), requestId, 1);
        (,, uint16 capacityLimit, uint16 activeCases) = registry.arbiterProfiles(a2);
        assertEq(capacityLimit, 3);
        assertEq(activeCases, 1);
        vm.prank(exporter);
        vm.expectRevert(ArbiterSelectionVRF.Unauthorized.selector);
        selector.releaseCase(a2);
        vm.prank(address(this));
        selector.releaseCase(a2);
        (,,, activeCases) = registry.arbiterProfiles(a2);
        assertEq(activeCases, 0);
    }

    function test_arbiterLinkedToPartyDIDIsExcluded() public {
        address linkedArbiter = makeAddr("party-linked-arbiter");
        bytes32 did = keccak256("same-real-person");
        registry.registerIdentity(exporter, did);
        vm.prank(exporter);
        registry.requestWalletLink(linkedArbiter);
        vm.prank(linkedArbiter);
        registry.acceptWalletLink();
        registry.reviewRole(linkedArbiter, ARBITER, true, keccak256("arbiter-proof"), uint40(block.timestamp + 30 days));
        bytes32[] memory skills = new bytes32[](1);
        skills[0] = SKILL;
        vm.prank(linkedArbiter);
        registry.setArbiterProfile(true, true, 2, skills);
        assertFalse(registry.isEligible(linkedArbiter, exporter, importer, skills));
    }

    function test_conflictedArbiterExcluded() public {
        registry.registerIdentity(exporter, keccak256("exporter-did"));
        registry.registerIdentity(importer, keccak256("importer-did"));
        registry.reviewRole(exporter, keccak256("exporter"), true, keccak256("exporter-proof"), uint40(block.timestamp + 30 days));
        registry.reviewRole(importer, keccak256("importer"), true, keccak256("importer-proof"), uint40(block.timestamp + 30 days));
        registry.setConflict(a1, exporter, true);
        bytes32[] memory skills = new bytes32[](1);
        skills[0] = SKILL;
        vm.prank(address(this));
        uint256 requestId = selector.requestSelection(exporter, importer, skills);
        address[] memory candidates = selector.candidatesFor(requestId);
        assertEq(candidates.length, 1);
        assertEq(candidates[0], a2);
    }

    function _selection(uint256 requestId) internal view returns (address selected, bool fulfilled) {
        (,, selected, fulfilled) = selector.selections(requestId);
    }
}
