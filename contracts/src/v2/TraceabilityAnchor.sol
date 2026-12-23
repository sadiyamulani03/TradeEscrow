// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

/// @dev Minimal read interface for the versioned escrow's getDeal(bytes32) view.
interface ITradeEscrowV2TraceView {
    function getDeal(bytes32 dealId)
        external
        view
        returns (
            address exporter,
            uint96 amount,
            address importer,
            uint40 exportDeadline,
            uint40 disputeWindow,
            uint8 status,
            address arbiter,
            uint40 shippedAt,
            uint40 disputedAt,
            uint16 feeBps,
            bytes32 evidenceHash
        );
}

/// @title TraceabilityAnchor
/// @notice Append-only on-chain commitments for off-chain product checkpoint chains.
/// @dev Stores only hashes and deal participants. Registration is verified against TradeEscrowV2.
contract TraceabilityAnchor {
    address public owner;
    ITradeEscrowV2TraceView public immutable legacyEscrow;
    ITradeEscrowV2TraceView public immutable escrowV2;

    struct Product {
        bytes32 dealId;
        address exporter;
        address importer;
        bytes32 latestHash;
        uint64 checkpointCount;
        bool exists;
    }
    mapping(bytes32 => Product) public products;
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event ProductRegistered(bytes32 indexed productId, bytes32 indexed dealId, address exporter, address importer);
    event CheckpointAnchored(
        bytes32 indexed productId,
        uint64 indexed sequence,
        bytes32 previousHash,
        bytes32 checkpointHash,
        address indexed actor
    );
    error Unauthorized();
    error InvalidInput();
    error ProductExists();
    error ProductNotFound();
    error BrokenHashChain();
    error DealMismatch();

    constructor(address legacyEscrow_, address escrowV2_) {
        if (legacyEscrow_ == address(0) && escrowV2_ == address(0)) revert InvalidInput();
        owner = msg.sender;
        legacyEscrow = ITradeEscrowV2TraceView(legacyEscrow_);
        escrowV2 = ITradeEscrowV2TraceView(escrowV2_);
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    function transferOwnership(address nextOwner) external onlyOwner {
        if (nextOwner == address(0)) revert InvalidInput();
        emit OwnershipTransferred(owner, nextOwner);
        owner = nextOwner;
    }

    /// @notice The exporter registers a product only against an existing V2 escrow deal.
    function registerProduct(bytes32 productId, bytes32 dealId, address exporter, address importer) external {
        if (
            productId == bytes32(0) || dealId == bytes32(0) || exporter == address(0) || importer == address(0)
                || exporter == importer
        ) revert InvalidInput();
        if (msg.sender != exporter) revert Unauthorized();
        if (products[productId].exists) revert ProductExists();
        if (
            !_matchesDeal(legacyEscrow, dealId, exporter, importer)
                && !_matchesDeal(escrowV2, dealId, exporter, importer)
        ) revert DealMismatch();
        products[productId] = Product(dealId, exporter, importer, bytes32(0), 0, true);
        emit ProductRegistered(productId, dealId, exporter, importer);
    }

    function _matchesDeal(ITradeEscrowV2TraceView source, bytes32 dealId, address exporter, address importer)
        private
        view
        returns (bool)
    {
        if (address(source) == address(0)) return false;
        (address onchainExporter,, address onchainImporter,,, uint8 status,,,,,) = source.getDeal(dealId);
        return status != 0 && onchainExporter == exporter && onchainImporter == importer;
    }

    /// @notice Participants anchor a hash that commits to a checkpoint and its predecessor.
    function anchorCheckpoint(bytes32 productId, bytes32 previousHash, bytes32 checkpointHash) external {
        Product storage p = products[productId];
        if (!p.exists) revert ProductNotFound();
        if (msg.sender != p.exporter && msg.sender != p.importer) revert Unauthorized();
        if (checkpointHash == bytes32(0) || previousHash != p.latestHash) revert BrokenHashChain();
        p.latestHash = checkpointHash;
        ++p.checkpointCount;
        emit CheckpointAnchored(productId, p.checkpointCount, previousHash, checkpointHash, msg.sender);
    }

    function getProduct(bytes32 productId) external view returns (Product memory) {
        return products[productId];
    }
}
