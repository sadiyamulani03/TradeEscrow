// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

import {IdentityArbiterRegistry} from "./IdentityArbiterRegistry.sol";
import {IArbiterSelectionV2} from "./TradeEscrowV2.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

interface IArbiterSelectionReceiver {
    function onArbiterSelected(uint256 requestId, address arbiter) external;
}

interface IVRFCoordinatorV2Plus {
    struct RandomWordsRequest {
        bytes32 keyHash;
        uint256 subId;
        uint16 requestConfirmations;
        uint32 callbackGasLimit;
        uint32 numWords;
        bytes extraArgs;
    }
    function requestRandomWords(RandomWordsRequest calldata req) external returns (uint256 requestId);
}

/// @title ArbiterSelectionVRF
/// @notice Snapshots an eligible vetted pool and uses Chainlink VRF v2.5 to select one arbiter.
/// @dev Configure the official coordinator/key hash/subscription for the target network at deployment.
contract ArbiterSelectionVRF is IArbiterSelectionV2, ReentrancyGuard {
    struct Selection {
        address exporter;
        address importer;
        address selected;
        bool fulfilled;
    }
    mapping(uint256 => bytes32[]) private requestSkills;
    address public immutable owner;
    address public immutable coordinator;
    address public escrowRequester;
    IdentityArbiterRegistry public immutable registry;
    bytes32 public immutable keyHash;
    uint256 public immutable subscriptionId;
    uint16 public immutable requestConfirmations;
    uint32 public immutable callbackGasLimit;
    bool public immutable nativePayment;

    mapping(uint256 => Selection) public selections;
    mapping(uint256 => address[]) private requestCandidates;
    mapping(uint256 => bool) public cancelled;

    event SelectionRequested(
        uint256 indexed requestId, address indexed exporter, address indexed importer, uint256 candidateCount
    );
    event ArbiterSelected(uint256 indexed requestId, address indexed arbiter);
    event ArbiterSelectionInvalidated(uint256 indexed requestId, address indexed candidate);
    error Unauthorized();
    error InvalidRequest();
    error NoEligibleArbiters();
    error InvalidRandomness();

    constructor(
        address coordinator_,
        address registry_,
        bytes32 keyHash_,
        uint256 subId_,
        uint16 confirmations_,
        uint32 callbackGas_,
        bool nativePayment_
    ) {
        if (
            coordinator_ == address(0) || registry_ == address(0) || keyHash_ == bytes32(0) || confirmations_ < 3
                || callbackGas_ == 0
        ) revert InvalidRequest();
        owner = msg.sender;
        coordinator = coordinator_;
        registry = IdentityArbiterRegistry(registry_);
        keyHash = keyHash_;
        subscriptionId = subId_;
        requestConfirmations = confirmations_;
        callbackGasLimit = callbackGas_;
        nativePayment = nativePayment_;
    }
    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    function setEscrowRequester(address requester) external onlyOwner {
        if (requester == address(0) || escrowRequester != address(0)) revert InvalidRequest();
        escrowRequester = requester;
    }

    function cancelSelection(uint256 requestId) external {
        if (
            msg.sender != escrowRequester || selections[requestId].fulfilled
                || selections[requestId].exporter == address(0)
        ) revert Unauthorized();
        cancelled[requestId] = true;
    }

    function releaseCase(address arbiter) external {
        if (msg.sender != escrowRequester || arbiter == address(0)) revert Unauthorized();
        registry.releaseCase(arbiter);
    }

    function hasApprovedRole(address wallet, bytes32 role) external view returns (bool) {
        return registry.hasApprovedRole(wallet, role);
    }

    function sameIdentity(address a, address b) external view returns (bool) {
        return registry.sameIdentity(a, b);
    }

    /// @param requiredSkills Hashes such as keccak256("electronics"). The complete registry pool is snapshotted.
    function requestSelection(address exporter, address importer, bytes32[] calldata requiredSkills)
        external
        nonReentrant
        returns (uint256 requestId)
    {
        if (msg.sender != escrowRequester) revert Unauthorized();
        if (exporter == address(0) || importer == address(0) || exporter == importer || requiredSkills.length > 8) {
            revert InvalidRequest();
        }
        uint256 total = registry.arbiterCount();
        if (total == 0 || total > 100) revert NoEligibleArbiters();
        address[] memory filtered = new address[](total);
        uint256 count = 0;
        for (uint256 i = 0; i < total; ++i) {
            address candidate = registry.arbiterAt(i);
            if (registry.isEligible(candidate, exporter, importer, requiredSkills)) filtered[count++] = candidate;
        }
        if (count == 0) revert NoEligibleArbiters();

        // VRF v2.5 ExtraArgsV1 tag and ABI-encoded nativePayment boolean.
        bytes memory extraArgs = abi.encodeWithSelector(bytes4(keccak256("VRF ExtraArgsV1")), nativePayment);
        requestId = IVRFCoordinatorV2Plus(coordinator)
            .requestRandomWords(
                IVRFCoordinatorV2Plus.RandomWordsRequest({
                    keyHash: keyHash,
                    subId: subscriptionId,
                    requestConfirmations: requestConfirmations,
                    callbackGasLimit: callbackGasLimit,
                    numWords: 1,
                    extraArgs: extraArgs
                })
            );
        if (selections[requestId].exporter != address(0)) revert InvalidRequest();
        selections[requestId] = Selection(exporter, importer, address(0), false);
        for (uint256 i = 0; i < count; ++i) requestCandidates[requestId].push(filtered[i]);
        for (uint256 i = 0; i < requiredSkills.length; ++i) requestSkills[requestId].push(requiredSkills[i]);
        emit SelectionRequested(requestId, exporter, importer, count);
    }

    /// @notice Called only by the configured VRF coordinator after proof verification.
    function rawFulfillRandomWords(uint256 requestId, uint256[] calldata randomWords) external {
        if (msg.sender != coordinator) revert Unauthorized();
        Selection storage s = selections[requestId];
        address[] storage candidates = requestCandidates[requestId];
        if (s.exporter == address(0) || s.fulfilled || randomWords.length == 0 || candidates.length == 0) {
            revert InvalidRandomness();
        }
        if (cancelled[requestId]) {
            s.fulfilled = true;
            emit ArbiterSelectionInvalidated(requestId, address(0));
            return;
        }
        uint256 count = candidates.length;
        uint256 remainder = (type(uint256).max % count + 1) % count;
        uint256 maxAccepted = type(uint256).max - remainder;
        if (randomWords[0] > maxAccepted) {
            s.fulfilled = true;
            emit ArbiterSelectionInvalidated(requestId, address(0));
            IArbiterSelectionReceiver(escrowRequester).onArbiterSelected(requestId, address(0));
            return;
        }
        address selected = candidates[randomWords[0] % count];
        bytes32[] memory skills = requestSkills[requestId];
        if (!registry.isEligible(selected, s.exporter, s.importer, skills)) {
            s.fulfilled = true;
            emit ArbiterSelectionInvalidated(requestId, selected);
            IArbiterSelectionReceiver(escrowRequester).onArbiterSelected(requestId, address(0));
            return;
        }
        s.selected = selected;
        s.fulfilled = true;
        registry.reserveCase(selected);
        emit ArbiterSelected(requestId, s.selected);
        IArbiterSelectionReceiver(escrowRequester).onArbiterSelected(requestId, s.selected);
    }

    function candidatesFor(uint256 requestId) external view returns (address[] memory) {
        return requestCandidates[requestId];
    }
}
