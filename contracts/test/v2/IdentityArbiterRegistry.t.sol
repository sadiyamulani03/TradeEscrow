// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

import {Test} from "forge-std/Test.sol";
import {IdentityArbiterRegistry} from "../../src/v2/IdentityArbiterRegistry.sol";

contract IdentityArbiterRegistryTest is Test {
    IdentityArbiterRegistry registry;
    address reviewer = makeAddr("reviewer");
    address person = makeAddr("person");
    address linkedWallet = makeAddr("linked-wallet");
    address arbiter = makeAddr("arbiter");
    address exporter = makeAddr("exporter");
    address importer = makeAddr("importer");
    bytes32 didHash = keccak256("person-did");
    bytes32 arbiterRole = keccak256("arbiter");

    function setUp() public {
        vm.prank(reviewer);
        registry = new IdentityArbiterRegistry(reviewer);
    }

    function test_ownerCanTransferGovernanceToMultisig() public {
        address governance = makeAddr("multisig-governance");
        vm.prank(reviewer);
        registry.transferOwnership(governance);
        assertEq(registry.owner(), governance);
        assertFalse(registry.reviewers(reviewer));
        assertTrue(registry.reviewers(governance));

        vm.prank(reviewer);
        vm.expectRevert(IdentityArbiterRegistry.Unauthorized.selector);
        registry.setReviewer(linkedWallet, true);

        vm.prank(governance);
        registry.setReviewer(linkedWallet, true);
        assertTrue(registry.reviewers(linkedWallet));
    }

    function test_oneDIDCannotBeRegisteredToTwoPeople() public {
        vm.prank(reviewer);
        registry.registerIdentity(person, didHash);

        vm.prank(reviewer);
        vm.expectRevert(IdentityArbiterRegistry.AlreadyRegistered.selector);
        registry.registerIdentity(linkedWallet, didHash);
    }

    function test_additionalWalletMustAcceptItsOwnLink() public {
        vm.prank(reviewer);
        registry.registerIdentity(person, didHash);

        vm.prank(person);
        registry.requestWalletLink(linkedWallet);

        assertEq(registry.walletDid(linkedWallet), bytes32(0));
        vm.prank(linkedWallet);
        registry.acceptWalletLink();
        assertEq(registry.walletDid(linkedWallet), didHash);
        assertTrue(registry.sameIdentity(person, linkedWallet));
    }

    function test_pendingWalletLinkCannotBeOverwrittenByAnotherIdentity() public {
        vm.prank(reviewer);
        registry.registerIdentity(person, didHash);
        vm.prank(reviewer);
        registry.registerIdentity(exporter, keccak256("other-person"));

        vm.prank(person);
        registry.requestWalletLink(linkedWallet);
        vm.prank(exporter);
        vm.expectRevert(IdentityArbiterRegistry.InvalidInput.selector);
        registry.requestWalletLink(linkedWallet);

        assertEq(registry.pendingWalletDid(linkedWallet), didHash);
    }

    function test_reviewerCanRevokeApprovedRoleAndArbiterBecomesIneligible() public {
        vm.prank(reviewer);
        registry.registerIdentity(arbiter, keccak256("arbiter-did"));
        vm.prank(reviewer);
        registry.reviewRole(arbiter, arbiterRole, true, keccak256("credential"), uint40(block.timestamp + 30 days));

        vm.prank(arbiter);
        bytes32[] memory skills = new bytes32[](0);
        registry.setArbiterProfile(true, true, 3, skills);
        assertTrue(registry.hasApprovedRole(arbiter, arbiterRole));

        vm.prank(reviewer);
        registry.revokeRole(arbiter, arbiterRole);
        assertFalse(registry.hasApprovedRole(arbiter, arbiterRole));

        bytes32[] memory requiredSkills = new bytes32[](0);
        assertFalse(registry.isEligible(arbiter, exporter, importer, requiredSkills));
    }

    function test_rejectedAndRevokedRolesCannotBeReapproved() public {
        vm.prank(reviewer);
        registry.registerIdentity(arbiter, keccak256("arbiter-did"));

        vm.prank(reviewer);
        registry.reviewRole(arbiter, arbiterRole, false, bytes32(0), 0);
        vm.prank(reviewer);
        vm.expectRevert(IdentityArbiterRegistry.InvalidInput.selector);
        registry.reviewRole(arbiter, arbiterRole, true, keccak256("replacement"), uint40(block.timestamp + 30 days));

        vm.prank(reviewer);
        registry.reviewRole(arbiter, keccak256("exporter"), true, keccak256("exporter-credential"), uint40(block.timestamp + 30 days));
        vm.prank(reviewer);
        registry.revokeRole(arbiter, keccak256("exporter"));
        vm.prank(reviewer);
        vm.expectRevert(IdentityArbiterRegistry.InvalidInput.selector);
        registry.reviewRole(arbiter, keccak256("exporter"), true, keccak256("replacement"), uint40(block.timestamp + 30 days));
    }

    function test_profileUpdateReplacesOldExpertise() public {
        bytes32 electronics = keccak256("electronics");
        bytes32 textiles = keccak256("textiles");
        vm.prank(reviewer);
        registry.registerIdentity(arbiter, keccak256("arbiter-did"));
        vm.prank(reviewer);
        registry.reviewRole(arbiter, arbiterRole, true, keccak256("credential"), uint40(block.timestamp + 30 days));

        bytes32[] memory firstSkills = new bytes32[](1);
        firstSkills[0] = electronics;
        vm.prank(arbiter);
        registry.setArbiterProfile(true, true, 3, firstSkills);
        assertTrue(registry.expertise(arbiter, electronics));

        bytes32[] memory replacementSkills = new bytes32[](1);
        replacementSkills[0] = textiles;
        vm.prank(arbiter);
        registry.setArbiterProfile(true, true, 3, replacementSkills);

        assertFalse(registry.expertise(arbiter, electronics));
        assertTrue(registry.expertise(arbiter, textiles));
    }

    function test_conflictAppliesToEveryWalletLinkedToPartyDID() public {
        address exporterPrimary = makeAddr("exporter-primary");
        address exporterSecondary = makeAddr("exporter-secondary");
        address importerWallet = makeAddr("importer-wallet");
        bytes32 exporterDid = keccak256("exporter-did");

        vm.prank(reviewer);
        registry.registerIdentity(arbiter, keccak256("arbiter-did"));
        vm.prank(reviewer);
        registry.reviewRole(arbiter, arbiterRole, true, keccak256("arbiter-credential"), uint40(block.timestamp + 30 days));
        vm.prank(arbiter);
        registry.setArbiterProfile(true, true, 3, new bytes32[](0));

        vm.prank(reviewer);
        registry.registerIdentity(exporterPrimary, exporterDid);
        vm.prank(exporterPrimary);
        registry.requestWalletLink(exporterSecondary);
        vm.prank(exporterSecondary);
        registry.acceptWalletLink();
        vm.prank(reviewer);
        registry.registerIdentity(importerWallet, keccak256("importer-did"));
        vm.prank(reviewer);
        registry.reviewRole(exporterPrimary, keccak256("exporter"), true, keccak256("exporter-credential"), uint40(block.timestamp + 30 days));
        vm.prank(reviewer);
        registry.reviewRole(importerWallet, keccak256("importer"), true, keccak256("importer-credential"), uint40(block.timestamp + 30 days));

        vm.prank(reviewer);
        registry.setConflict(arbiter, exporterPrimary, true);

        assertFalse(registry.isEligible(arbiter, exporterPrimary, importerWallet, new bytes32[](0)));
        assertFalse(registry.isEligible(arbiter, exporterSecondary, importerWallet, new bytes32[](0)));

        // A reviewer can clear the DID-wide conflict through any linked wallet.
        vm.prank(reviewer);
        registry.setConflict(arbiter, exporterSecondary, false);
        assertTrue(registry.isEligible(arbiter, exporterSecondary, importerWallet, new bytes32[](0)));
    }

    function test_expiredRoleCannotBeUsed() public {
        vm.prank(reviewer);
        registry.registerIdentity(arbiter, keccak256("arbiter-did"));
        vm.prank(reviewer);
        registry.reviewRole(arbiter, arbiterRole, true, keccak256("credential"), uint40(block.timestamp + 1));
        vm.warp(block.timestamp + 2);
        assertFalse(registry.hasApprovedRole(arbiter, arbiterRole));
    }
    function test_reviewerCannotReviewTheirOwnLinkedIdentity() public {
        vm.prank(reviewer);
        registry.registerIdentity(reviewer, keccak256("reviewer-did"));
        vm.prank(reviewer);
        registry.requestWalletLink(linkedWallet);
        vm.prank(linkedWallet);
        registry.acceptWalletLink();

        vm.prank(reviewer);
        vm.expectRevert(IdentityArbiterRegistry.Unauthorized.selector);
        registry.reviewRole(linkedWallet, keccak256("exporter"), true, keccak256("self"), uint40(block.timestamp + 30 days));
    }

    function test_setExpertiseTracksSkillsSoProfileReplacementClearsIt() public {
        bytes32 electronics = keccak256("electronics");
        bytes32 textiles = keccak256("textiles");
        vm.prank(reviewer);
        registry.registerIdentity(arbiter, keccak256("arbiter-did"));
        vm.prank(reviewer);
        registry.reviewRole(arbiter, arbiterRole, true, keccak256("credential"), uint40(block.timestamp + 30 days));

        vm.prank(arbiter);
        registry.setExpertise(electronics, true);
        assertTrue(registry.expertise(arbiter, electronics));

        bytes32[] memory replacementSkills = new bytes32[](1);
        replacementSkills[0] = textiles;
        vm.prank(arbiter);
        registry.setArbiterProfile(true, true, 3, replacementSkills);

        assertFalse(registry.expertise(arbiter, electronics));
        assertTrue(registry.expertise(arbiter, textiles));
    }

    function test_setExpertiseCannotExceedEightSkills() public {
        vm.prank(reviewer);
        registry.registerIdentity(arbiter, keccak256("arbiter-did"));
        vm.prank(reviewer);
        registry.reviewRole(arbiter, arbiterRole, true, keccak256("credential"), uint40(block.timestamp + 30 days));

        for (uint256 i = 1; i <= 8; ++i) {
            vm.prank(arbiter);
            registry.setExpertise(bytes32(i), true);
        }
        vm.prank(arbiter);
        vm.expectRevert(IdentityArbiterRegistry.InvalidInput.selector);
        registry.setExpertise(bytes32(uint256(9)), true);
    }

}
