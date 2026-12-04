// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ScriptedReferenceFeed} from "./ScriptedReferenceFeed.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

interface IPlanResolver {
    function resolve(bytes calldata name, bytes calldata data) external view returns (bytes memory);
}

interface IPlanRecords {
    function text(bytes32 node, string calldata key) external view returns (string memory);
    function addr(bytes32 node) external view returns (address);
}

/// @notice Pool price reader. The hook implements it; the book uses it to judge excuses.
interface IPoolPrice {
    function poolRate(bytes32 poolId, bool zeroForOne) external view returns (uint256);
}

/// @notice Outcome and markout record keeper (OathScore).
interface IOathScore {
    function recordOutcome(
        OathBook.Plan calldata plan,
        bytes32 id,
        OathBook.Outcome outcome,
        uint128 filledInput,
        uint128 filledOutput,
        uint256 keptValue
    ) external;
    function sizeCap(address trader) external view returns (uint256);
}

/// @notice Bonded trade commitments. The plan lives only in the trader's ENS `oath.plan` record.
contract OathBook {
    using SafeERC20 for IERC20;

    struct Plan {
        address trader;
        bytes32 poolId;
        bool zeroForOne;
        uint128 input;
        uint128 minOutput;
        uint64 opensAt;
        uint64 closesAt;
        uint256 nonce;
    }

    struct Commitment {
        uint128 bond;
        bool filled;
        bool refunded;
        uint128 fee;
        uint128 filledInput;
        uint128 filledOutput;
        uint128 referenceRate;
        uint256 value;
        uint256 poolRateSum;
        uint32 poolObservations;
    }

    enum Outcome {
        Pending,
        Filled,
        Excused,
        Forfeited,
        NeutralRefund
    }

    struct History {
        uint256 fulfilled;
        uint256 excused;
        uint256 missed;
        uint256 unverifiable;
    }

    struct TraderName {
        bytes32 node;
        bytes dnsName;
    }

    /// @notice Announced, unfilled flow per pool and direction. The hook reads it for the front-run lane.
    struct Flow {
        uint128 remaining;
        uint64 opensAt;
        uint64 closesAt;
    }

    struct Rules {
        uint16 minLimitDistanceBps; // dMin
        uint16 checkInFeeBps;
        uint16 bondBps;
        uint16 minFillBps;
        uint64 referenceMaxAge;
    }

    error ReferencePending(uint256 deadline);
    error InvalidPlan();
    error AlreadyCommitted();
    error Unauthorized();
    error NotEligible();
    error LeadTooShort();
    error NotNameOwner();
    error NotAnnounced();
    error UnknownPool();
    error ReferenceStale();
    error LimitTooClose();
    error AlreadyActive();
    error OverTier();

    IPlanResolver public immutable resolver;
    bytes32 public immutable agentNode;
    bytes public agentDnsName;
    IERC20 public immutable bondToken;
    /// @notice Minimum bond; the bond is the larger of this and `bondBps` of the plan's value.
    uint128 public immutable bondAmount;
    uint64 public immutable minimumNotice;
    address public immutable owner;
    address public hook;
    mapping(bytes32 => Commitment) public commitments;
    mapping(bytes32 => Outcome) public outcomes;
    mapping(address => History) public history;
    mapping(address => TraderName) private traderNames;
    ScriptedReferenceFeed public referenceFeed;
    /// @notice Keeper allowed to release LP payouts when the hook cannot donate them (disclosed fallback).
    address public forfeitureRecipient;
    uint64 public referenceGracePeriod;
    bool private hasCommitment;

    Rules public rules = Rules({
        minLimitDistanceBps: 150, checkInFeeBps: 2, bondBps: 200, minFillBps: 8000, referenceMaxAge: 1 hours
    });
    IOathScore public score;
    /// @dev 1 when the bond token is currency0 of the pool, 2 when it is currency1.
    mapping(bytes32 => uint8) public bondSide;
    mapping(address => mapping(bytes32 => bytes32)) public activePlan;
    mapping(bytes32 => mapping(bool => Flow)) public flows;
    /// @notice Forfeited bonds and check-in fees waiting to be paid to the pool's liquidity providers.
    mapping(bytes32 => uint256) public pendingPayout;
    uint256 public totalPayoutsQueued;
    uint256 public totalPayoutsReleased;

    event Committed(bytes32 indexed id, address indexed trader, uint128 bond);
    event CheckedIn(bytes32 indexed id, uint128 referenceRate, uint128 fee, uint256 value);
    event Filled(bytes32 indexed id, uint128 input, uint128 output);
    event SettlementConfigured(address indexed feed, address indexed recipient, uint64 gracePeriod);
    event Settled(bytes32 indexed id, address indexed trader, Outcome outcome, uint128 bond);
    event Refunded(bytes32 indexed id, address indexed trader, uint128 bond);
    event TraderRegistered(address indexed trader, bytes32 indexed node, bytes dnsName);
    event PoolObserved(bytes32 indexed id, uint256 rate);
    event PayoutQueued(bytes32 indexed poolId, uint256 amount);
    event PayoutReleased(bytes32 indexed poolId, address indexed to, uint256 amount);

    constructor(
        IERC20 token,
        uint128 amount,
        uint64 notice,
        IPlanResolver planResolver,
        bytes32 node,
        bytes memory dnsName
    ) {
        if (
            address(token).code.length == 0 || address(planResolver).code.length == 0 || node == 0 || amount == 0
                || notice == 0 || dnsName.length == 0
        ) {
            revert InvalidPlan();
        }
        resolver = planResolver;
        agentNode = node;
        agentDnsName = dnsName;
        bondToken = token;
        bondAmount = amount;
        minimumNotice = notice;
        owner = msg.sender;
    }

    // ---------------------------------------------------------------- configuration

    function configureHook(address newHook) external {
        if (msg.sender != owner || hook != address(0) || newHook.code.length == 0) revert Unauthorized();
        hook = newHook;
    }

    function configureSettlement(ScriptedReferenceFeed feed, address recipient, uint64 gracePeriod) external {
        if (msg.sender != owner || address(referenceFeed) != address(0) || hasCommitment) revert Unauthorized();
        if (address(feed).code.length == 0 || recipient == address(0) || recipient == address(this) || gracePeriod == 0)
        {
            revert InvalidPlan();
        }
        referenceFeed = feed;
        forfeitureRecipient = recipient;
        referenceGracePeriod = gracePeriod;
        emit SettlementConfigured(address(feed), recipient, gracePeriod);
    }

    function configureScore(IOathScore newScore) external {
        if (msg.sender != owner || address(score) != address(0) || hasCommitment) revert Unauthorized();
        if (address(newScore).code.length == 0) revert InvalidPlan();
        score = newScore;
    }

    function configureRules(Rules calldata newRules) external {
        if (msg.sender != owner || hasCommitment) revert Unauthorized();
        if (newRules.minLimitDistanceBps >= 10_000 || newRules.minFillBps == 0 || newRules.minFillBps > 10_000
                || newRules.bondBps > 10_000 || newRules.checkInFeeBps > 10_000 || newRules.referenceMaxAge == 0)
        {
            revert InvalidPlan();
        }
        rules = newRules;
    }

    /// @notice Registers a pool and which of its currencies is the bond token.
    function configurePool(bytes32 poolId, bool bondIsCurrency0) external {
        if (msg.sender != owner || bondSide[poolId] != 0) revert Unauthorized();
        if (poolId == 0) revert InvalidPlan();
        bondSide[poolId] = bondIsCurrency0 ? 1 : 2;
    }

    // ---------------------------------------------------------------- names and plans

    function planId(Plan calldata plan) public view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), plan));
    }

    /// @notice The ENS text record holds the full ABI-encoded plan as lowercase hex.
    function publishedPlan(Plan calldata plan) public pure returns (string memory) {
        bytes memory raw = abi.encode(plan);
        bytes memory result = new bytes(2 + raw.length * 2);
        bytes16 alphabet = "0123456789abcdef";
        result[0] = "0";
        result[1] = "x";
        for (uint256 i; i < raw.length; ++i) {
            result[2 + i * 2] = alphabet[uint8(raw[i]) >> 4];
            result[3 + i * 2] = alphabet[uint8(raw[i]) & 15];
        }
        return string(result);
    }

    function registerTrader(address trader, bytes32 node, bytes calldata dnsName) external {
        if (msg.sender != owner) revert Unauthorized();
        if (trader == address(0) || node == 0 || dnsName.length == 0 || traderNames[trader].node != 0) {
            revert InvalidPlan();
        }
        if (_resolvedAddress(node, dnsName) != trader) revert InvalidPlan();
        traderNames[trader] = TraderName(node, dnsName);
        emit TraderRegistered(trader, node, dnsName);
    }

    function traderName(address trader) public view returns (bytes32 node, bytes memory dnsName) {
        TraderName storage entry = traderNames[trader];
        if (entry.node == 0) return (agentNode, agentDnsName);
        return (entry.node, entry.dnsName);
    }

    function matchesAnnouncement(Plan calldata plan) public view returns (bool) {
        (bytes32 node, bytes memory dnsName) = traderName(plan.trader);
        return _resolvedAddress(node, dnsName) == plan.trader && _planRecordMatches(plan, node, dnsName);
    }

    function bondOf(bytes32 id) external view returns (uint128) {
        return commitments[id].bond;
    }

    // ---------------------------------------------------------------- check-in

    /// @notice Bond and non-refundable check-in fee for a plan at the current reference price.
    function checkInCost(Plan calldata plan) external view returns (uint256 bond, uint256 fee) {
        if (bondSide[plan.poolId] == 0) revert UnknownPool();
        Rules memory r = rules;
        uint128 refRate = _freshReference(plan.poolId, plan.zeroForOne, r.referenceMaxAge);
        uint256 value = _value(plan.poolId, plan.zeroForOne, plan.input, refRate);
        bond = Math.max(bondAmount, value * r.bondBps / 10_000);
        fee = value * r.checkInFeeBps / 10_000;
    }

    /// @notice Checks in a plan already published in ENS, posting the bond and the check-in fee.
    function commit(Plan calldata plan) external returns (bytes32 id) {
        if (
            msg.sender != plan.trader || plan.input == 0 || plan.minOutput == 0 || plan.poolId == bytes32(0)
                || plan.closesAt <= plan.opensAt
        ) revert InvalidPlan();
        if (plan.opensAt < block.timestamp + minimumNotice) revert LeadTooShort();
        (bytes32 node, bytes memory dnsName) = traderName(plan.trader);
        if (_resolvedAddress(node, dnsName) != plan.trader) revert NotNameOwner();
        if (!_planRecordMatches(plan, node, dnsName)) revert NotAnnounced();
        if (bondSide[plan.poolId] == 0) revert UnknownPool();

        id = planId(plan);
        if (commitments[id].bond != 0) revert AlreadyCommitted();
        bytes32 current = activePlan[plan.trader][plan.poolId];
        if (current != 0 && outcomes[current] == Outcome.Pending) revert AlreadyActive();

        Rules memory r = rules;
        uint128 refRate = _freshReference(plan.poolId, plan.zeroForOne, r.referenceMaxAge);
        // The worst acceptable rate must sit at least dMin below the reference rate: no free option.
        uint256 limitRate = Math.mulDiv(plan.minOutput, referenceFeed.SCALE(), plan.input, Math.Rounding.Ceil);
        if (limitRate * 10_000 > uint256(refRate) * (10_000 - r.minLimitDistanceBps)) revert LimitTooClose();

        uint256 value = _value(plan.poolId, plan.zeroForOne, plan.input, refRate);
        if (address(score) != address(0) && value > score.sizeCap(plan.trader)) revert OverTier();
        uint256 bond = Math.max(bondAmount, value * r.bondBps / 10_000);
        uint256 fee = value * r.checkInFeeBps / 10_000;
        if (bond > type(uint128).max || fee > type(uint128).max) revert InvalidPlan();

        hasCommitment = true;
        Commitment storage entry = commitments[id];
        entry.bond = uint128(bond);
        entry.fee = uint128(fee);
        entry.referenceRate = refRate;
        entry.value = value;
        activePlan[plan.trader][plan.poolId] = id;
        _addFlow(plan);

        uint256 balanceBefore = bondToken.balanceOf(address(this));
        bondToken.safeTransferFrom(msg.sender, address(this), bond + fee);
        if (bondToken.balanceOf(address(this)) - balanceBefore != bond + fee) revert InvalidPlan();
        if (fee != 0) _queuePayout(plan.poolId, fee);
        emit Committed(id, msg.sender, uint128(bond));
        emit CheckedIn(id, refRate, uint128(fee), value);
    }

    // ---------------------------------------------------------------- trading window

    function eligible(Plan calldata plan) public view returns (bool) {
        bytes32 id = planId(plan);
        Commitment storage entry = commitments[id];
        return entry.bond != 0 && outcomes[id] == Outcome.Pending && entry.filledInput < plan.input
            && block.timestamp >= plan.opensAt && block.timestamp < plan.closesAt;
    }

    function remainingInput(Plan calldata plan) public view returns (uint128) {
        return plan.input - commitments[planId(plan)].filledInput;
    }

    /// @notice Records one exact-input slice. The output must respect the plan's limit pro rata.
    function recordFill(Plan calldata plan, uint128 input, uint128 output) external {
        if (msg.sender != hook || hook == address(0)) revert Unauthorized();
        if (!eligible(plan) || input == 0) revert NotEligible();
        bytes32 id = planId(plan);
        Commitment storage entry = commitments[id];
        if (uint256(entry.filledInput) + input > plan.input) revert NotEligible();
        if (output < Math.mulDiv(plan.minOutput, input, plan.input, Math.Rounding.Ceil)) revert NotEligible();
        entry.filledInput += input;
        entry.filledOutput += output;
        if (entry.filledInput == plan.input) entry.filled = true;
        flows[plan.poolId][plan.zeroForOne].remaining -= input;
        emit Filled(id, input, output);
    }

    /// @notice Anyone may record the pool's current rate during the window. An excuse needs the
    ///         average of these observations to be past the limit, as well as the outside reference.
    function observe(Plan calldata plan) external {
        bytes32 id = planId(plan);
        Commitment storage entry = commitments[id];
        if (
            entry.bond == 0 || hook == address(0) || block.timestamp < plan.opensAt
                || block.timestamp >= plan.closesAt
        ) revert NotEligible();
        uint256 rate = IPoolPrice(hook).poolRate(plan.poolId, plan.zeroForOne);
        entry.poolRateSum += rate;
        entry.poolObservations += 1;
        emit PoolObserved(id, rate);
    }

    /// @notice Announced unfilled size for a direction, if a window is open now.
    function openFlow(bytes32 poolId, bool zeroForOne) external view returns (uint128) {
        Flow memory flow = flows[poolId][zeroForOne];
        if (flow.remaining == 0 || block.timestamp < flow.opensAt || block.timestamp >= flow.closesAt) return 0;
        return flow.remaining;
    }

    // ---------------------------------------------------------------- settlement

    function settle(Plan calldata plan) external {
        bytes32 id = planId(plan);
        Commitment storage entry = commitments[id];
        if (entry.bond == 0 || outcomes[id] != Outcome.Pending || block.timestamp < plan.closesAt) {
            revert NotEligible();
        }

        Outcome outcome = uint256(entry.filledInput) * 10_000 >= uint256(plan.input) * rules.minFillBps
            ? Outcome.Filled
            : _classifyMiss(plan, entry);
        outcomes[id] = outcome;
        flows[plan.poolId][plan.zeroForOne].remaining -= plan.input - entry.filledInput;
        History storage stats = history[plan.trader];
        if (outcome == Outcome.Filled) ++stats.fulfilled;
        else if (outcome == Outcome.Excused) ++stats.excused;
        else if (outcome == Outcome.Forfeited) ++stats.missed;
        else ++stats.unverifiable;

        if (outcome == Outcome.Forfeited) {
            _queuePayout(plan.poolId, entry.bond);
        } else {
            entry.refunded = true;
            bondToken.safeTransfer(plan.trader, entry.bond);
            emit Refunded(id, plan.trader, entry.bond);
        }
        emit Settled(id, plan.trader, outcome, entry.bond);

        if (address(score) != address(0)) {
            uint256 keptValue = Math.mulDiv(entry.value, entry.filledInput, plan.input);
            score.recordOutcome(plan, id, outcome, entry.filledInput, entry.filledOutput, keptValue);
        }
    }

    /// @notice Sends queued LP payouts to the hook (which donates them) or to the keeper fallback.
    function releasePayout(bytes32 poolId, uint256 amount) external returns (uint256 released) {
        if (msg.sender != hook && msg.sender != forfeitureRecipient) revert Unauthorized();
        released = Math.min(amount, pendingPayout[poolId]);
        if (released == 0) return 0;
        pendingPayout[poolId] -= released;
        totalPayoutsReleased += released;
        bondToken.safeTransfer(msg.sender, released);
        emit PayoutReleased(poolId, msg.sender, released);
    }

    // ---------------------------------------------------------------- internals

    function _classifyMiss(Plan calldata plan, Commitment storage entry) private view returns (Outcome) {
        if (address(referenceFeed) == address(0)) revert NotEligible();
        uint256 deadline = uint256(plan.closesAt) + referenceGracePeriod;
        (uint128 rate, uint64 publishedAt) = referenceFeed.quotes(plan.poolId, plan.zeroForOne, plan.closesAt);
        if (publishedAt == 0 || publishedAt > deadline) {
            if (block.timestamp <= deadline) revert ReferencePending(deadline);
            return Outcome.NeutralRefund;
        }

        // A quote exactly at the promised minimum is executable and gives no excuse.
        uint256 scale = referenceFeed.SCALE();
        bool referencePast = uint256(plan.input) * rate < uint256(plan.minOutput) * scale;
        // Pushing the pool alone never excuses: the outside reference must be past the limit too.
        bool poolPast = entry.poolObservations != 0
            && Math.mulDiv(entry.poolRateSum / entry.poolObservations, plan.input, scale) < plan.minOutput;
        return referencePast && poolPast ? Outcome.Excused : Outcome.Forfeited;
    }

    function _freshReference(bytes32 poolId, bool zeroForOne, uint64 maxAge) private view returns (uint128 rate) {
        if (address(referenceFeed) == address(0)) revert ReferenceStale();
        uint64 observedAt;
        (rate, observedAt) = referenceFeed.latest(poolId, zeroForOne);
        if (rate == 0 || uint256(observedAt) + maxAge < block.timestamp) revert ReferenceStale();
    }

    /// @dev Value of `input` in bond-token units, converted through the reference rate when needed.
    function _value(bytes32 poolId, bool zeroForOne, uint128 input, uint128 refRate) private view returns (uint256) {
        bool inputIsBond = zeroForOne == (bondSide[poolId] == 1);
        return inputIsBond ? input : Math.mulDiv(input, refRate, referenceFeed.SCALE());
    }

    function _addFlow(Plan calldata plan) private {
        Flow storage flow = flows[plan.poolId][plan.zeroForOne];
        if (flow.remaining == 0) {
            flow.opensAt = plan.opensAt;
            flow.closesAt = plan.closesAt;
        } else {
            if (plan.opensAt < flow.opensAt) flow.opensAt = plan.opensAt;
            if (plan.closesAt > flow.closesAt) flow.closesAt = plan.closesAt;
        }
        flow.remaining += plan.input;
    }

    function _queuePayout(bytes32 poolId, uint256 amount) private {
        pendingPayout[poolId] += amount;
        totalPayoutsQueued += amount;
        emit PayoutQueued(poolId, amount);
    }

    function _resolvedAddress(bytes32 node, bytes memory dnsName) private view returns (address) {
        return abi.decode(resolver.resolve(dnsName, abi.encodeCall(IPlanRecords.addr, (node))), (address));
    }

    function _planRecordMatches(Plan calldata plan, bytes32 node, bytes memory dnsName) private view returns (bool) {
        string memory record = abi.decode(
            resolver.resolve(dnsName, abi.encodeCall(IPlanRecords.text, (node, "oath.plan"))), (string)
        );
        return keccak256(bytes(record)) == keccak256(bytes(publishedPlan(plan)));
    }
}
