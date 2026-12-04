// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {OathBook, IOathScore} from "./OathBook.sol";
import {ScriptedReferenceFeed} from "./ScriptedReferenceFeed.sol";

/// @notice Pool liquidity reader (the hook): lowest of the last per-block readings, in bond-token units.
interface ILiquidityReader {
    function liquidityValue(bytes32 poolId) external view returns (uint256);
}

/// @notice Fleet view used for the parent roll-up.
interface IFleetView {
    function parentDns() external view returns (bytes memory);
    function childNodes() external view returns (bytes32[] memory);
    function activeCount() external view returns (uint256);
    function pruneCount() external view returns (uint256);
}

/// @notice Promise-keeping and harmlessness record, keyed by the agent's ENS name (namehash).
///         Tiers need kept value and a harmless rolling markout.
/// @dev `settle` (in the book) and the ENS sync (OathScoreSync) are separate, so a failed ENS write never
///      blocks settlement.
contract OathScore is IOathScore {
    struct Params {
        uint32 t1Kept;
        uint32 t2Kept;
        uint128 t1Value;
        uint128 t2Value;
        int32 maxMarkoutBps; // mMax
        uint64 markoutDelay;
        uint64 markoutGrace;
        uint128 baseCap;
    }

    struct Record {
        uint32 kept;
        uint32 excused;
        uint32 forfeited;
        uint32 neutral;
        int64 score;
        uint256 keptValue;
        uint8 markoutCount;
        uint8 markoutNext;
    }

    struct Markout {
        int32 bps;
        uint128 value;
    }

    struct PendingMarkout {
        address trader;
        bytes32 poolId;
        bool zeroForOne;
        bool done;
        uint64 observeAt; // tObs, fixed at settlement from the plan's window end
        uint256 vwapRate;
        uint128 value;
        bytes32 node;
    }

    error Unauthorized();
    error InvalidParams();
    error NoMarkout();
    error MarkoutPending(uint256 observeAt);

    uint8 public constant WINDOW = 10;
    uint24 public constant T0_FEE = 3000;
    uint24 public constant T1_FEE = 1500;
    uint24 public constant T2_FEE = 500;
    /// @notice Size caps as a share of the pool's lowest recent liquidity: T0 2%, T1 5%, T2 10%.
    uint16 public constant T0_LIQUIDITY_BPS = 200;
    uint16 public constant T1_LIQUIDITY_BPS = 500;
    uint16 public constant T2_LIQUIDITY_BPS = 1000;

    OathBook public immutable book;
    address public immutable owner;
    Params public params;
    IFleetView public fleet;
    bool private started;
    mapping(bytes32 => Record) public records;
    mapping(bytes32 => Markout[10]) private markouts;
    mapping(bytes32 => PendingMarkout) public pendingMarkouts;
    mapping(bytes32 => uint8) public lastTier;
    /// @notice Bit i set when the i-th most recent of the last ten announcements was an unexcused break.
    mapping(bytes32 => uint16) public recentBreaks;
    mapping(bytes32 => uint8) public recentCount;
    /// @notice Announcements a respawned child must make at T0 (the fleet lock).
    mapping(bytes32 => uint8) public lockedAnnouncements;

    event OutcomeRecorded(bytes32 indexed node, bytes32 indexed id, OathBook.Outcome outcome, uint256 keptValue);
    event MarkoutRecorded(bytes32 indexed node, bytes32 indexed id, int256 markoutBps, int256 rollingBps);
    event MarkoutSkipped(bytes32 indexed node, bytes32 indexed id);
    event TierChanged(bytes32 indexed node, uint8 fromTier, uint8 toTier);
    event ToxicFlow(bytes32 indexed node, address indexed trader, int256 rollingBps);
    event Locked(bytes32 indexed node, uint8 announcements);

    constructor(OathBook oathBook, Params memory initial) {
        if (address(oathBook).code.length == 0) revert InvalidParams();
        book = oathBook;
        owner = msg.sender;
        _setParams(initial);
    }

    function configure(Params calldata next) external {
        if (msg.sender != owner || started) revert Unauthorized();
        _setParams(next);
    }

    function configureFleet(IFleetView newFleet) external {
        if (msg.sender != owner || address(fleet) != address(0) || address(newFleet).code.length == 0) {
            revert Unauthorized();
        }
        fleet = newFleet;
    }

    /// @notice Fleet lock: a respawned child stays at T0 for its first `announcements` outcomes.
    function lock(bytes32 node, uint8 announcements) external {
        if (msg.sender != address(fleet)) revert Unauthorized();
        lockedAnnouncements[node] = announcements;
        emit Locked(node, announcements);
        _updateTier(node);
    }

    // ---------------------------------------------------------------- outcomes and markouts

    function recordOutcome(
        OathBook.Plan calldata plan,
        bytes32 id,
        OathBook.Outcome outcome,
        uint128 filledInput,
        uint128 filledOutput,
        uint256 keptValue
    ) external {
        if (msg.sender != address(book)) revert Unauthorized();
        started = true;
        bytes32 node = nodeOf(plan.trader);
        Record storage record = records[node];
        bool broke;
        if (outcome == OathBook.Outcome.Filled) {
            record.kept += 1;
            record.score += 1;
            record.keptValue += keptValue;
            pendingMarkouts[id] = PendingMarkout({
                trader: plan.trader,
                poolId: plan.poolId,
                zeroForOne: plan.zeroForOne,
                done: false,
                observeAt: plan.closesAt + params.markoutDelay,
                vwapRate: Math.mulDiv(filledOutput, ScriptedReferenceFeed(address(book.referenceFeed())).SCALE(), filledInput),
                value: SafeCast.toUint128(keptValue),
                node: node
            });
        } else if (outcome == OathBook.Outcome.Excused) {
            record.excused += 1;
        } else if (outcome == OathBook.Outcome.Forfeited) {
            record.forfeited += 1;
            record.score -= 2;
            broke = true;
        } else {
            record.neutral += 1;
        }
        // Rolling window of the last ten announcements, for the prune rule.
        recentBreaks[node] = uint16(((uint256(recentBreaks[node]) << 1) | (broke ? 1 : 0)) & 0x3ff);
        if (recentCount[node] < WINDOW) recentCount[node] += 1;
        if (lockedAnnouncements[node] != 0) lockedAnnouncements[node] -= 1;
        emit OutcomeRecorded(node, id, outcome, keptValue);
        _updateTier(node);
    }

    /// @notice Records the markout from the reference quote at the fixed time tObs. Callers cannot pick
    ///         the price: only the quote keyed at tObs counts, and only if it was published within the grace.
    function recordMarkout(bytes32 id) external returns (int256 markoutBps) {
        PendingMarkout storage pending = pendingMarkouts[id];
        if (pending.trader == address(0) || pending.done) revert NoMarkout();
        ScriptedReferenceFeed feed = book.referenceFeed();
        (uint128 rate, uint64 publishedAt) = feed.quotes(pending.poolId, pending.zeroForOne, pending.observeAt);
        uint256 deadline = uint256(pending.observeAt) + params.markoutGrace;
        bytes32 node = pending.node;
        if (publishedAt == 0 || publishedAt > deadline) {
            if (block.timestamp <= deadline) revert MarkoutPending(pending.observeAt);
            pending.done = true;
            emit MarkoutSkipped(node, id);
            return 0;
        }
        pending.done = true;
        // Positive markout: the fills beat the later reference, so the flow was informed (toxic for LPs).
        markoutBps = (int256(pending.vwapRate) - int256(uint256(rate))) * 10_000 / int256(pending.vwapRate);
        Record storage record = records[node];
        markouts[node][record.markoutNext] = Markout(SafeCast.toInt32(markoutBps), pending.value);
        record.markoutNext = (record.markoutNext + 1) % WINDOW;
        if (record.markoutCount < WINDOW) record.markoutCount += 1;
        int256 rolling = rollingMarkoutOf(node);
        emit MarkoutRecorded(node, id, markoutBps, rolling);
        if (rolling > params.maxMarkoutBps) emit ToxicFlow(node, pending.trader, rolling);
        _updateTier(node);
    }

    // ---------------------------------------------------------------- views

    function nodeOf(address trader) public view returns (bytes32 node) {
        (node,) = book.traderName(trader);
    }

    /// @notice Value-weighted markout over the name's last ten measured announcements.
    function rollingMarkoutOf(bytes32 node) public view returns (int256) {
        Record storage record = records[node];
        int256 weighted;
        uint256 total;
        for (uint256 i; i < record.markoutCount; ++i) {
            Markout memory entry = markouts[node][i];
            weighted += int256(entry.bps) * int256(uint256(entry.value));
            total += entry.value;
        }
        return total == 0 ? int256(0) : weighted / int256(total);
    }

    function rollingMarkout(address trader) external view returns (int256) {
        return rollingMarkoutOf(nodeOf(trader));
    }

    function tierOf(bytes32 node) public view returns (uint8) {
        Record storage record = records[node];
        if (lockedAnnouncements[node] != 0 || rollingMarkoutOf(node) > params.maxMarkoutBps) return 0;
        if (record.kept >= params.t2Kept && record.keptValue >= params.t2Value) return 2;
        if (record.kept >= params.t1Kept && record.keptValue >= params.t1Value) return 1;
        return 0;
    }

    function tier(address trader) public view returns (uint8) {
        return tierOf(nodeOf(trader));
    }

    /// @notice Unexcused breaks among the name's last ten announcements (prune at two).
    function recentForfeits(bytes32 node) external view returns (uint256 count) {
        uint256 bits = recentBreaks[node];
        while (bits != 0) {
            count += bits & 1;
            bits >>= 1;
        }
    }

    /// @notice Oath-lane fee for this trader's tier, in hundredths of a basis point.
    function oathFee(address trader) external view returns (uint24) {
        return feeForTier(tier(trader));
    }

    function feeForTier(uint8 current) public pure returns (uint24) {
        return current == 2 ? T2_FEE : current == 1 ? T1_FEE : T0_FEE;
    }

    /// @notice min(tier multiple of the base cap, tier share of the pool's lowest recent liquidity).
    function sizeCap(address trader, bytes32 poolId) external view returns (uint256) {
        uint8 current = tier(trader);
        uint256 base = uint256(params.baseCap) * (current == 2 ? 10 : current == 1 ? 3 : 1);
        address hook = book.hook();
        if (hook == address(0)) return base;
        uint256 liquidityCap = ILiquidityReader(hook).liquidityValue(poolId)
            * (current == 2 ? T2_LIQUIDITY_BPS : current == 1 ? T1_LIQUIDITY_BPS : T0_LIQUIDITY_BPS) / 10_000;
        return Math.min(base, liquidityCap);
    }

    // ---------------------------------------------------------------- internals

    function _updateTier(bytes32 node) private {
        uint8 current = tierOf(node);
        uint8 previous = lastTier[node];
        if (current != previous) {
            lastTier[node] = current;
            emit TierChanged(node, previous, current);
        }
    }

    function _setParams(Params memory next) private {
        if (
            next.t1Kept == 0 || next.t2Kept < next.t1Kept || next.t2Value < next.t1Value || next.baseCap == 0
                || next.markoutGrace == 0 || next.maxMarkoutBps < 0
        ) revert InvalidParams();
        params = next;
    }
}
