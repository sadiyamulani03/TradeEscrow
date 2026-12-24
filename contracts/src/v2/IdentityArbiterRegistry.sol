// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

/// @title IdentityArbiterRegistry
/// @notice Minimal on-chain DID uniqueness and verified-role registry.
/// @dev Store only hashes/credential references here; never personal documents.
contract IdentityArbiterRegistry {
    address public owner;
    address public selectionContract;
    mapping(address => bool) public reviewers;
    mapping(bytes32 => address) public didController;
    mapping(address => bytes32) public walletDid;
    mapping(address => bytes32) public pendingWalletDid;

    enum RoleStatus {
        None,
        Pending,
        Approved,
        Rejected,
        Suspended,
        Revoked
    }

    struct RoleCredential {
        RoleStatus status;
        bytes32 proofHash;
        uint40 expiresAt;
    }
    mapping(bytes32 => mapping(bytes32 => RoleCredential)) public roleCredentials;

    struct ArbiterProfile {
        bool active;
        bool available;
        uint16 capacityLimit;
        uint16 activeCases;
    }
    mapping(address => ArbiterProfile) public arbiterProfiles;
    mapping(address => mapping(bytes32 => bool)) public expertise;
    mapping(address => bytes32[]) private _arbiterSkills;
    mapping(address => mapping(address => bool)) public conflicts;
    mapping(address => mapping(bytes32 => bool)) public identityConflicts;
    address[] private _arbiterWallets;
    mapping(address => bool) private _knownArbiter;
    mapping(bytes32 => address) public didArbiterWallet;

    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event IdentityRegistered(address indexed wallet, bytes32 indexed didHash);
    event WalletLinked(address indexed wallet, bytes32 indexed didHash);
    event RoleReviewed(
        address indexed wallet, bytes32 indexed role, RoleStatus status, bytes32 proofHash, uint40 expiresAt
    );
    event ArbiterProfileUpdated(address indexed wallet, bool active, bool available, uint16 capacityLimit);
    event ConflictUpdated(address indexed arbiter, address indexed party, bool conflicted);

    error Unauthorized();
    error InvalidInput();
    error AlreadyRegistered();

    constructor(address initialOwner) {
        if (initialOwner == address(0)) revert InvalidInput();
        owner = initialOwner;
        reviewers[initialOwner] = true;
    }
    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }
    modifier onlyReviewer() {
        if (!reviewers[msg.sender]) revert Unauthorized();
        _;
    }

    function transferOwnership(address nextOwner) external onlyOwner {
        if (nextOwner == address(0)) revert InvalidInput();
        address previousOwner = owner;
        owner = nextOwner;
        reviewers[previousOwner] = false;
        reviewers[nextOwner] = true;
        emit OwnershipTransferred(previousOwner, nextOwner);
    }

    function setSelectionContract(address selection) external onlyOwner {
        if (selection == address(0) || selectionContract != address(0)) revert InvalidInput();
        selectionContract = selection;
    }

    function setReviewer(address reviewer, bool enabled) external onlyOwner {
        if (reviewer == address(0)) revert InvalidInput();
        reviewers[reviewer] = enabled;
    }

    /// @notice A DID hash can be registered once. A person can then link additional wallets.
    function registerIdentity(address wallet, bytes32 didHash) external onlyReviewer {
        if (wallet == address(0) || didHash == bytes32(0) || walletDid[wallet] != bytes32(0)) {
            revert AlreadyRegistered();
        }
        if (didController[didHash] != address(0)) revert AlreadyRegistered();
        didController[didHash] = wallet;
        walletDid[wallet] = didHash;
        emit IdentityRegistered(wallet, didHash);
    }

    /// @notice An existing identity wallet requests a link; the new wallet must accept it itself.
    function requestWalletLink(address wallet) external {
        bytes32 didHash = walletDid[msg.sender];
        if (didHash == bytes32(0) || wallet == address(0) || wallet == msg.sender || walletDid[wallet] != bytes32(0) || pendingWalletDid[wallet] != bytes32(0)) {
            revert InvalidInput();
        }
        pendingWalletDid[wallet] = didHash;
    }

    function acceptWalletLink() external {
        bytes32 didHash = pendingWalletDid[msg.sender];
        if (didHash == bytes32(0) || walletDid[msg.sender] != bytes32(0)) revert InvalidInput();
        delete pendingWalletDid[msg.sender];
        walletDid[msg.sender] = didHash;
        emit WalletLinked(msg.sender, didHash);
    }

    /// @notice Independent reviewer issues/rejects a role credential after off-chain proofing.
    function reviewRole(address wallet, bytes32 role, bool approved, bytes32 proofHash, uint40 expiresAt)
        external
        onlyReviewer
    {
        if (walletDid[wallet] == bytes32(0) || role == bytes32(0)) revert InvalidInput();
        if (_isSameReviewerIdentity(msg.sender, wallet)) revert Unauthorized();
        RoleCredential storage current = roleCredentials[walletDid[wallet]][role];
        // Rejected, suspended and revoked credentials are terminal. A later provider
        // sync must never silently restore a role that an independent reviewer disabled.
        if (
            current.status == RoleStatus.Rejected || current.status == RoleStatus.Suspended
                || current.status == RoleStatus.Revoked
        ) revert InvalidInput();
        if (approved && (proofHash == bytes32(0) || expiresAt <= block.timestamp)) revert InvalidInput();
        RoleStatus status = approved ? RoleStatus.Approved : RoleStatus.Rejected;
        roleCredentials[walletDid[wallet]][role] = RoleCredential(status, proofHash, approved ? expiresAt : 0);
        emit RoleReviewed(wallet, role, status, proofHash, approved ? expiresAt : 0);
    }

    /// @notice Permanently revoke a previously approved or suspended role credential.
    function revokeRole(address wallet, bytes32 role) external onlyReviewer {
        if (_isSameReviewerIdentity(msg.sender, wallet)) revert Unauthorized();
        bytes32 didHash = walletDid[wallet];
        if (didHash == bytes32(0) || role == bytes32(0)) revert InvalidInput();
        RoleCredential storage c = roleCredentials[didHash][role];
        if (c.status != RoleStatus.Approved && c.status != RoleStatus.Suspended) revert InvalidInput();
        c.status = RoleStatus.Revoked;
        emit RoleReviewed(wallet, role, c.status, c.proofHash, c.expiresAt);
    }

    function suspendRole(address wallet, bytes32 role) external onlyReviewer {
        if (_isSameReviewerIdentity(msg.sender, wallet)) revert Unauthorized();
        RoleCredential storage c = roleCredentials[walletDid[wallet]][role];
        if (c.status != RoleStatus.Approved) revert InvalidInput();
        c.status = RoleStatus.Suspended;
        emit RoleReviewed(wallet, role, c.status, c.proofHash, c.expiresAt);
    }

    function setArbiterProfile(bool active, bool available, uint16 capacityLimit, bytes32[] calldata skills) external {
        if (!_hasApprovedRole(msg.sender, keccak256("arbiter"))) revert Unauthorized();
        if (capacityLimit == 0 || capacityLimit < arbiterProfiles[msg.sender].activeCases) revert InvalidInput();
        if (skills.length > 8) revert InvalidInput();
        bytes32 didHash = walletDid[msg.sender];
        if (didArbiterWallet[didHash] != address(0) && didArbiterWallet[didHash] != msg.sender) revert InvalidInput();
        if (!_knownArbiter[msg.sender]) {
            if (_arbiterWallets.length >= 100) revert InvalidInput();
            _knownArbiter[msg.sender] = true;
            _arbiterWallets.push(msg.sender);
            didArbiterWallet[didHash] = msg.sender;
        }
        arbiterProfiles[msg.sender] =
            ArbiterProfile(active, available, capacityLimit, arbiterProfiles[msg.sender].activeCases);
        // Treat each profile update as a complete skills replacement. Without clearing
        // prior entries, removed expertise would continue to satisfy deal requirements.
        bytes32[] storage previousSkills = _arbiterSkills[msg.sender];
        for (uint256 i = 0; i < previousSkills.length; ++i) {
            expertise[msg.sender][previousSkills[i]] = false;
        }
        delete _arbiterSkills[msg.sender];
        for (uint256 i = 0; i < skills.length; ++i) {
            if (skills[i] == bytes32(0)) revert InvalidInput();
            for (uint256 j = 0; j < i; ++j) if (skills[j] == skills[i]) revert InvalidInput();
            expertise[msg.sender][skills[i]] = true;
            _arbiterSkills[msg.sender].push(skills[i]);
        }
        emit ArbiterProfileUpdated(msg.sender, active, available, capacityLimit);
    }

    function setConflict(address arbiter, address party, bool conflicted) external onlyReviewer {
        bytes32 partyDid = walletDid[party];
        if (!_hasApprovedRole(arbiter, keccak256("arbiter")) || party == address(0) || partyDid == bytes32(0)) {
            revert Unauthorized();
        }
        conflicts[arbiter][party] = conflicted;
        identityConflicts[arbiter][partyDid] = conflicted;
        emit ConflictUpdated(arbiter, party, conflicted);
    }

    function releaseCase(address arbiter) external {
        if (msg.sender != selectionContract) revert Unauthorized();
        ArbiterProfile storage p = arbiterProfiles[arbiter];
        if (p.activeCases == 0) revert InvalidInput();
        --p.activeCases;
    }

    function reserveCase(address arbiter) external {
        if (msg.sender != selectionContract) revert Unauthorized();
        ArbiterProfile storage p = arbiterProfiles[arbiter];
        if (
            !_hasApprovedRole(arbiter, keccak256("arbiter")) || !p.active || !p.available
                || p.activeCases >= p.capacityLimit
        ) revert InvalidInput();
        ++p.activeCases;
    }

    function setCaseActive(address arbiter, bool active) external onlyReviewer {
        ArbiterProfile storage p = arbiterProfiles[arbiter];
        if (active) {
            if (p.activeCases >= p.capacityLimit) revert InvalidInput();
            ++p.activeCases;
        } else {
            if (p.activeCases == 0) revert InvalidInput();
            --p.activeCases;
        }
    }

    function setExpertise(bytes32 skill, bool enabled) external {
        if (!_hasApprovedRole(msg.sender, keccak256("arbiter")) || skill == bytes32(0)) revert Unauthorized();
        bytes32[] storage skills = _arbiterSkills[msg.sender];
        bool found;
        uint256 foundIndex;
        for (uint256 i = 0; i < skills.length; ++i) {
            if (skills[i] == skill) {
                found = true;
                foundIndex = i;
                break;
            }
        }
        if (enabled && !found) {
            if (skills.length >= 8) revert InvalidInput();
            skills.push(skill);
        } else if (!enabled && found) {
            skills[foundIndex] = skills[skills.length - 1];
            skills.pop();
        }
        expertise[msg.sender][skill] = enabled;
    }

    function getRoleCredential(address wallet, bytes32 role) external view returns (RoleCredential memory) {
        return roleCredentials[walletDid[wallet]][role];
    }

    function arbiterCount() external view returns (uint256) {
        return _arbiterWallets.length;
    }

    function arbiterAt(uint256 index) external view returns (address) {
        return _arbiterWallets[index];
    }

    function hasApprovedRole(address wallet, bytes32 role) external view returns (bool) {
        return _hasApprovedRole(wallet, role);
    }

    function sameIdentity(address a, address b) external view returns (bool) {
        bytes32 aDid = walletDid[a];
        return aDid != bytes32(0) && aDid == walletDid[b];
    }

    function isEligible(address arbiter, address exporter, address importer, bytes32[] calldata requiredSkills)
        external
        view
        returns (bool)
    {
        ArbiterProfile memory p = arbiterProfiles[arbiter];
        if (
            !_hasApprovedRole(arbiter, keccak256("arbiter")) || !p.active || !p.available
                || p.activeCases >= p.capacityLimit
        ) return false;
        if (
            arbiter == exporter || arbiter == importer || _sameIdentity(arbiter, exporter)
                || _sameIdentity(arbiter, importer) || identityConflicts[arbiter][walletDid[exporter]]
                || identityConflicts[arbiter][walletDid[importer]]
        ) return false;
        for (uint256 i = 0; i < requiredSkills.length; ++i) if (!expertise[arbiter][requiredSkills[i]]) return false;
        return true;
    }

    function _isSameReviewerIdentity(address reviewer, address subjectWallet) internal view returns (bool) {
        if (reviewer == subjectWallet) return true;
        bytes32 reviewerDid = walletDid[reviewer];
        return reviewerDid != bytes32(0) && reviewerDid == walletDid[subjectWallet];
    }

    function _sameIdentity(address a, address b) internal view returns (bool) {
        bytes32 aDid = walletDid[a];
        return aDid != bytes32(0) && aDid == walletDid[b];
    }

    function _hasApprovedRole(address wallet, bytes32 role) internal view returns (bool) {
        RoleCredential memory c = roleCredentials[walletDid[wallet]][role];
        return c.status == RoleStatus.Approved && c.expiresAt > block.timestamp;
    }
}
