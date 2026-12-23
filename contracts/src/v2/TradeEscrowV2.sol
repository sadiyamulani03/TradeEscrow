// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Ownable2Step, Ownable} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

/// @title TradeEscrow
/// @notice Non-custodial, single-token trade escrow for cross-border exports.
///         Roles per deal: exporter, importer, arbiter.
///
/// Happy path : openDeal -> fund -> markShipped -> approve (paid immediately)
/// Silent buyer: markShipped -> (window passes) -> claimAfterWindow
/// No shipment : fund -> (deadline passes) -> reclaimIfNotShipped
/// Dispute     : markShipped -> dispute -> arbiter resolve (pro-rata split)
///               -> if arbiter silent, resolveTimeout (50/50)
///
/// The owner can pause NEW deals and set the fee for NEW deals. The owner
/// cannot move, freeze or redirect funds of any existing deal.
interface IArbiterSelectionV2 {
    function requestSelection(address exporter, address importer, bytes32[] calldata requiredSkills)
        external
        returns (uint256 requestId);
    function hasApprovedRole(address wallet, bytes32 role) external view returns (bool);
    function sameIdentity(address a, address b) external view returns (bool);
    function cancelSelection(uint256 requestId) external;
    function releaseCase(address arbiter) external;
}

interface IArbiterSelectionReceiverV2 {
    function onArbiterSelected(uint256 requestId, address arbiter) external;
}

/// @title TradeEscrowV2
/// @notice Versioned escrow. Arbiter is assigned only by the configured VRF selection service.
contract TradeEscrowV2 is ReentrancyGuard, Ownable2Step, Pausable, IArbiterSelectionReceiverV2 {
    using SafeERC20 for IERC20;

    enum Status {
        None, // 0 deal does not exist
        Unfunded, // 1
        Funded, // 2
        Shipped, // 3
        Released, // 4 exporter paid (approve or claimAfterWindow)
        Reclaimed, // 5 importer refunded, never shipped
        Disputed, // 6
        Resolved, // 7 settled by arbiter or timeout
        Cancelled // 8
    }

    struct Deal {
        address exporter; // slot 1
        uint96 amount;
        address importer; // slot 2
        uint40 exportDeadline;
        uint40 disputeWindow;
        Status status;
        address arbiter; // slot 3
        uint40 shippedAt;
        uint40 disputedAt;
        uint16 feeBps; // fee snapshot at openDeal
        bytes32 evidenceHash; // slot 4
    }

    uint16 public constant BPS = 10_000;
    uint16 public constant MAX_FEE_BPS = 300; // hard cap 3%
    uint40 public constant MIN_WINDOW = 5 minutes;
    uint40 public constant MAX_WINDOW = 90 days;
    uint40 public constant MAX_DEADLINE_AHEAD = 365 days;
    /// @dev Share the importer receives if the arbiter never rules (50/50).
    uint16 public constant TIMEOUT_IMPORTER_BPS = 5_000;

    IERC20 public immutable token;
    IArbiterSelectionV2 public immutable arbiterSelector;

    struct PendingDeal {
        address exporter;
        address importer;
        uint96 amount;
        uint40 exportDeadline;
        uint40 disputeWindow;
        bytes32 salt;
        bool exists;
    }
    mapping(uint256 => PendingDeal) public pendingDeals;

    event DealSelectionRequested(uint256 indexed requestId, address indexed exporter, address indexed importer);
    event DealSelectionFailed(uint256 indexed requestId);
    event ArbiterCapacityReleaseFailed(address indexed arbiter);
    uint16 public feeBps; // applied to NEW deals only
    address public treasury;

    mapping(bytes32 => Deal) private _deals;

    event DealOpened(
        uint256 indexed requestId,
        bytes32 indexed dealId,
        address indexed exporter,
        address importer,
        address arbiter,
        uint256 amount,
        uint40 exportDeadline,
        uint40 disputeWindow,
        uint16 feeBps
    );
    event DealFunded(bytes32 indexed dealId, address indexed importer, uint256 amount);
    event DealShipped(bytes32 indexed dealId, bytes32 evidenceHash, uint40 shippedAt);
    event DealReleased(bytes32 indexed dealId, uint256 toExporter, uint256 fee);
    event DealReclaimed(bytes32 indexed dealId, uint256 toImporter);
    event DealDisputed(bytes32 indexed dealId, address indexed by);
    event DealResolved(
        bytes32 indexed dealId, uint16 importerBps, uint256 toImporter, uint256 toExporter, uint256 fee, bool byTimeout
    );
    event DealCancelled(bytes32 indexed dealId, address indexed by);
    event FeeUpdated(uint16 feeBps);
    event TreasuryUpdated(address indexed treasury);

    error DealExists();
    error DealNotFound();
    error InvalidParams();
    error NotAuthorized();
    error WrongStatus(Status current);
    error TooLate();
    error TooEarly();
    error FeeTooHigh();
    error UnexpectedTransferAmount();

    constructor(IERC20 token_, address treasury_, uint16 feeBps_, IArbiterSelectionV2 selector_) Ownable(msg.sender) {
        if (address(token_) == address(0) || treasury_ == address(0) || address(selector_) == address(0)) {
            revert InvalidParams();
        }
        if (feeBps_ > MAX_FEE_BPS) revert FeeTooHigh();
        token = token_;
        arbiterSelector = selector_;
        treasury = treasury_;
        feeBps = feeBps_;
    }

    // ───────────────────────── views ─────────────────────────

    function getDeal(bytes32 dealId) external view returns (Deal memory) {
        return _deals[dealId];
    }

    function computeDealId(
        address exporter,
        address importer,
        address arbiter,
        uint256 amount,
        uint40 exportDeadline,
        uint40 disputeWindow,
        bytes32 salt
    ) public pure returns (bytes32) {
        return keccak256(abi.encode(exporter, importer, arbiter, amount, exportDeadline, disputeWindow, salt));
    }

    // ───────────────────────── lifecycle ─────────────────────────

    /// @notice Exporter requests a deal; no party supplies or chooses the arbiter.
    function requestDeal(
        address importer,
        uint256 amount,
        uint40 exportDeadline,
        uint40 disputeWindow,
        bytes32 salt,
        bytes32[] calldata requiredSkills
    ) external whenNotPaused nonReentrant returns (uint256 requestId) {
        address exporter = msg.sender;
        if (
            importer == address(0) || importer == exporter || amount == 0 || amount > type(uint96).max
                || exportDeadline <= block.timestamp || exportDeadline > block.timestamp + MAX_DEADLINE_AHEAD
                || disputeWindow < MIN_WINDOW || disputeWindow > MAX_WINDOW || requiredSkills.length > 8
        ) revert InvalidParams();
        if (
            !arbiterSelector.hasApprovedRole(exporter, keccak256("exporter"))
                || !arbiterSelector.hasApprovedRole(importer, keccak256("importer"))
                || arbiterSelector.sameIdentity(exporter, importer)
        ) revert NotAuthorized();
        requestId = arbiterSelector.requestSelection(exporter, importer, requiredSkills);
        if (pendingDeals[requestId].exists) revert DealExists();
        pendingDeals[requestId] =
            PendingDeal(exporter, importer, uint96(amount), exportDeadline, disputeWindow, salt, true);
        emit DealSelectionRequested(requestId, exporter, importer);
    }

    /// @notice Exporter may cancel while randomness is pending; the cancelled callback cannot reserve capacity.
    function cancelPendingDeal(uint256 requestId) external {
        PendingDeal memory p = pendingDeals[requestId];
        if (!p.exists) revert DealNotFound();
        if (msg.sender != p.exporter && msg.sender != p.importer) revert NotAuthorized();
        delete pendingDeals[requestId];
        arbiterSelector.cancelSelection(requestId);
        emit DealSelectionFailed(requestId);
    }

    /// @notice Called by the VRF selection contract only after it has verified randomness.
    function onArbiterSelected(uint256 requestId, address arbiter) external override {
        if (msg.sender != address(arbiterSelector)) revert NotAuthorized();
        PendingDeal memory p = pendingDeals[requestId];
        if (!p.exists) return;
        delete pendingDeals[requestId];
        if (
            arbiter == address(0) || arbiter == p.exporter || arbiter == p.importer
                || p.exportDeadline <= block.timestamp
                || !arbiterSelector.hasApprovedRole(p.exporter, keccak256("exporter"))
                || !arbiterSelector.hasApprovedRole(p.importer, keccak256("importer"))
                || arbiterSelector.sameIdentity(p.exporter, p.importer)
        ) {
            if (arbiter != address(0)) _releaseArbiterCapacity(arbiter);
            emit DealSelectionFailed(requestId);
            return;
        }
        bytes32 dealId =
            computeDealId(p.exporter, p.importer, arbiter, p.amount, p.exportDeadline, p.disputeWindow, p.salt);
        if (_deals[dealId].status != Status.None) {
            _releaseArbiterCapacity(arbiter);
            emit DealSelectionFailed(requestId);
            return;
        }
        _deals[dealId] = Deal({
            exporter: p.exporter,
            amount: p.amount,
            importer: p.importer,
            exportDeadline: p.exportDeadline,
            disputeWindow: p.disputeWindow,
            status: Status.Unfunded,
            arbiter: arbiter,
            shippedAt: 0,
            disputedAt: 0,
            feeBps: feeBps,
            evidenceHash: bytes32(0)
        });
        emit DealOpened(
            requestId, dealId, p.exporter, p.importer, arbiter, p.amount, p.exportDeadline, p.disputeWindow, feeBps
        );
    }

    /// @notice Importer locks the funds.
    function fund(bytes32 dealId) external nonReentrant {
        Deal storage d = _load(dealId);
        if (msg.sender != d.importer) revert NotAuthorized();
        if (d.status != Status.Unfunded) revert WrongStatus(d.status);
        if (block.timestamp > d.exportDeadline) revert TooLate();

        d.status = Status.Funded;

        uint256 before = token.balanceOf(address(this));
        token.safeTransferFrom(msg.sender, address(this), d.amount);
        if (token.balanceOf(address(this)) - before != d.amount) revert UnexpectedTransferAmount();

        emit DealFunded(dealId, msg.sender, d.amount);
    }

    /// @notice Exporter records shipment evidence (e.g. hash of bill of lading).
    function markShipped(bytes32 dealId, bytes32 evidenceHash) external {
        Deal storage d = _load(dealId);
        if (msg.sender != d.exporter) revert NotAuthorized();
        if (d.status != Status.Funded) revert WrongStatus(d.status);
        if (block.timestamp > d.exportDeadline) revert TooLate();
        if (evidenceHash == bytes32(0)) revert InvalidParams();

        d.status = Status.Shipped;
        // forge-lint: disable-next-line(unsafe-typecast)
        d.shippedAt = uint40(block.timestamp); // safe until year ~36812
        d.evidenceHash = evidenceHash;

        emit DealShipped(dealId, evidenceHash, d.shippedAt);
    }

    /// @notice Importer accepts the goods. Exporter is paid immediately.
    function approve(bytes32 dealId) external nonReentrant {
        Deal storage d = _load(dealId);
        if (msg.sender != d.importer) revert NotAuthorized();
        if (d.status != Status.Shipped) revert WrongStatus(d.status);
        _release(dealId, d);
    }

    /// @notice If the importer stays silent past the dispute window, the
    ///         exporter is paid. Callable by anyone; funds go to the exporter.
    function claimAfterWindow(bytes32 dealId) external nonReentrant {
        Deal storage d = _load(dealId);
        if (d.status != Status.Shipped) revert WrongStatus(d.status);
        if (block.timestamp <= uint256(d.shippedAt) + d.disputeWindow) revert TooEarly();
        _release(dealId, d);
    }

    /// @notice Importer gets a full refund if nothing shipped by the deadline.
    function reclaimIfNotShipped(bytes32 dealId) external nonReentrant {
        Deal storage d = _load(dealId);
        if (d.status != Status.Funded) revert WrongStatus(d.status);
        if (block.timestamp <= d.exportDeadline) revert TooEarly();

        d.status = Status.Reclaimed;
        _releaseArbiterCapacity(d.arbiter);
        token.safeTransfer(d.importer, d.amount);
        emit DealReclaimed(dealId, d.amount);
    }

    /// @notice Either party can cancel a deal that was never funded.
    function cancelUnfunded(bytes32 dealId) external {
        Deal storage d = _load(dealId);
        if (msg.sender != d.exporter && msg.sender != d.importer) revert NotAuthorized();
        if (d.status != Status.Unfunded) revert WrongStatus(d.status);
        d.status = Status.Cancelled;
        _releaseArbiterCapacity(d.arbiter);
        emit DealCancelled(dealId, msg.sender);
    }

    /// @notice Exporter or importer disputes within the window after shipment.
    function dispute(bytes32 dealId) external {
        Deal storage d = _load(dealId);
        if (msg.sender != d.exporter && msg.sender != d.importer) revert NotAuthorized();
        if (d.status != Status.Shipped) revert WrongStatus(d.status);
        if (block.timestamp > uint256(d.shippedAt) + d.disputeWindow) revert TooLate();

        d.status = Status.Disputed;
        // forge-lint: disable-next-line(unsafe-typecast)
        d.disputedAt = uint40(block.timestamp); // safe until year ~36812
        emit DealDisputed(dealId, msg.sender);
    }

    /// @notice Arbiter rules. `importerBps` (0..10000) is the importer's share.
    function resolve(bytes32 dealId, uint16 importerBps) external nonReentrant {
        Deal storage d = _load(dealId);
        if (msg.sender != d.arbiter) revert NotAuthorized();
        if (d.status != Status.Disputed) revert WrongStatus(d.status);
        if (importerBps > BPS) revert InvalidParams();
        if (block.timestamp > uint256(d.disputedAt) + d.disputeWindow) revert TooLate();
        _settle(dealId, d, importerBps, false);
    }

    /// @notice If the arbiter never rules, anyone can settle 50/50 after the
    ///         arbiter's window (= disputeWindow after the dispute was raised).
    function resolveTimeout(bytes32 dealId) external nonReentrant {
        Deal storage d = _load(dealId);
        if (d.status != Status.Disputed) revert WrongStatus(d.status);
        if (block.timestamp <= uint256(d.disputedAt) + d.disputeWindow) revert TooEarly();
        _settle(dealId, d, TIMEOUT_IMPORTER_BPS, true);
    }

    // ───────────────────────── admin (new deals only) ─────────────────────────

    function setFeeBps(uint16 newFeeBps) external onlyOwner {
        if (newFeeBps > MAX_FEE_BPS) revert FeeTooHigh();
        feeBps = newFeeBps;
        emit FeeUpdated(newFeeBps);
    }

    function setTreasury(address newTreasury) external onlyOwner {
        if (newTreasury == address(0)) revert InvalidParams();
        treasury = newTreasury;
        emit TreasuryUpdated(newTreasury);
    }

    /// @dev Pausing only blocks new deal requests. Existing deals always remain settleable.
    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    // ───────────────────────── internals ─────────────────────────

    function _load(bytes32 dealId) private view returns (Deal storage d) {
        d = _deals[dealId];
        if (d.status == Status.None) revert DealNotFound();
    }

    function _release(bytes32 dealId, Deal storage d) private {
        d.status = Status.Released;
        _releaseArbiterCapacity(d.arbiter);
        (uint256 net, uint256 fee) = _split(d.amount, d.feeBps);
        token.safeTransfer(d.exporter, net);
        if (fee > 0) token.safeTransfer(treasury, fee);
        emit DealReleased(dealId, net, fee);
    }

    function _settle(bytes32 dealId, Deal storage d, uint16 importerBps, bool byTimeout) private {
        d.status = Status.Resolved;
        _releaseArbiterCapacity(d.arbiter);
        uint256 toImporter = (uint256(d.amount) * importerBps) / BPS;
        uint256 exporterShare = uint256(d.amount) - toImporter;
        (uint256 net, uint256 fee) = _split(exporterShare, d.feeBps);

        if (toImporter > 0) token.safeTransfer(d.importer, toImporter);
        if (net > 0) token.safeTransfer(d.exporter, net);
        if (fee > 0) token.safeTransfer(treasury, fee);

        emit DealResolved(dealId, importerBps, toImporter, net, fee, byTimeout);
    }

    function _releaseArbiterCapacity(address arbiter) private {
        try arbiterSelector.releaseCase(arbiter) {}
        catch {
            emit ArbiterCapacityReleaseFailed(arbiter);
        }
    }

    /// @dev Fee is taken only from what the exporter would receive.
    function _split(uint256 exporterGross, uint16 bps) private pure returns (uint256 net, uint256 fee) {
        fee = (exporterGross * bps) / BPS;
        net = exporterGross - fee;
    }
}
