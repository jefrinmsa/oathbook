// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ScriptedReferenceFeed} from "./ScriptedReferenceFeed.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

interface IPlanResolver {
    function resolve(bytes calldata name, bytes calldata data) external view returns (bytes memory);
}

interface IPlanRecords {
    function text(bytes32 node, string calldata key) external view returns (string memory);
    function addr(bytes32 node) external view returns (address);
}

/// @notice Prototype escrow for a single exact-input fill per commitment.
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

    error ReferencePending(uint256 deadline);
    error InvalidPlan();
    error AlreadyCommitted();
    error Unauthorized();
    error NotEligible();

    IPlanResolver public immutable resolver;
    bytes32 public immutable agentNode;
    bytes public agentDnsName;
    IERC20 public immutable bondToken;
    uint128 public immutable bondAmount;
    uint64 public immutable minimumNotice;
    address public immutable owner;
    address public hook;
    mapping(bytes32 => Commitment) public commitments;
    mapping(bytes32 => Outcome) public outcomes;
    mapping(address => History) public history;
    mapping(address => TraderName) private traderNames;
    ScriptedReferenceFeed public referenceFeed;
    address public forfeitureRecipient;
    uint64 public referenceGracePeriod;
    bool private hasCommitment;

    event Committed(bytes32 indexed id, address indexed trader, uint128 bond);
    event Filled(bytes32 indexed id, uint128 input, uint128 output);
    event SettlementConfigured(address indexed feed, address indexed recipient, uint64 gracePeriod);
    event Settled(bytes32 indexed id, address indexed trader, Outcome outcome, uint128 bond);
    event Refunded(bytes32 indexed id, address indexed trader, uint128 bond);
    event TraderRegistered(address indexed trader, bytes32 indexed node, bytes dnsName);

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
        if (abi.decode(resolver.resolve(dnsName, abi.encodeCall(IPlanRecords.addr, (node))), (address)) != trader) {
            revert InvalidPlan();
        }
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
        return abi.decode(resolver.resolve(dnsName, abi.encodeCall(IPlanRecords.addr, (node))), (address))
            == plan.trader
            && keccak256(bytes(abi.decode(
                resolver.resolve(dnsName, abi.encodeCall(IPlanRecords.text, (node, "oath.plan"))), (string)
            ))) == keccak256(bytes(publishedPlan(plan)));
    }

    function commit(Plan calldata plan) external returns (bytes32 id) {
        if (
            msg.sender != plan.trader || plan.input == 0 || plan.minOutput == 0 || plan.poolId == bytes32(0)
                || plan.opensAt < block.timestamp + minimumNotice || plan.closesAt <= plan.opensAt
        ) revert InvalidPlan();
        if (!matchesAnnouncement(plan)) revert InvalidPlan();
        id = planId(plan);
        if (commitments[id].bond != 0) revert AlreadyCommitted();
        hasCommitment = true;
        commitments[id].bond = bondAmount;
        uint256 balanceBefore = bondToken.balanceOf(address(this));
        bondToken.safeTransferFrom(msg.sender, address(this), bondAmount);
        if (bondToken.balanceOf(address(this)) - balanceBefore != bondAmount) revert InvalidPlan();
        emit Committed(id, msg.sender, bondAmount);
    }

    function eligible(Plan calldata plan) public view returns (bool) {
        Commitment storage entry = commitments[planId(plan)];
        return entry.bond != 0 && !entry.filled && block.timestamp >= plan.opensAt && block.timestamp < plan.closesAt;
    }

    function recordFill(Plan calldata plan, uint128 input, uint128 output) external {
        if (msg.sender != hook || hook == address(0)) revert Unauthorized();
        if (!eligible(plan) || input != plan.input || output < plan.minOutput) revert NotEligible();
        bytes32 id = planId(plan);
        commitments[id].filled = true;
        emit Filled(id, input, output);
    }

    function settle(Plan calldata plan) external {
        bytes32 id = planId(plan);
        Commitment storage entry = commitments[id];
        if (entry.bond == 0 || outcomes[id] != Outcome.Pending || block.timestamp < plan.closesAt) {
            revert NotEligible();
        }

        Outcome outcome = entry.filled ? Outcome.Filled : _classifyMiss(plan);
        outcomes[id] = outcome;
        History storage stats = history[plan.trader];
        if (outcome == Outcome.Filled) ++stats.fulfilled;
        else if (outcome == Outcome.Excused) ++stats.excused;
        else if (outcome == Outcome.Forfeited) ++stats.missed;
        else ++stats.unverifiable;

        if (outcome == Outcome.Forfeited) {
            bondToken.safeTransfer(forfeitureRecipient, entry.bond);
        } else {
            entry.refunded = true;
            bondToken.safeTransfer(plan.trader, entry.bond);
            emit Refunded(id, plan.trader, entry.bond);
        }
        emit Settled(id, plan.trader, outcome, entry.bond);
    }

    function _classifyMiss(Plan calldata plan) private view returns (Outcome) {
        if (address(referenceFeed) == address(0)) revert NotEligible();
        uint256 deadline = uint256(plan.closesAt) + referenceGracePeriod;
        (uint128 rate, uint64 publishedAt) = referenceFeed.quotes(plan.poolId, plan.zeroForOne, plan.closesAt);
        if (publishedAt == 0 || publishedAt > deadline) {
            if (block.timestamp <= deadline) revert ReferencePending(deadline);
            return Outcome.NeutralRefund;
        }

        // A quote exactly at the promised minimum is executable and gives no excuse.
        return uint256(plan.input) * rate < uint256(plan.minOutput) * referenceFeed.SCALE()
            ? Outcome.Excused
            : Outcome.Forfeited;
    }
}
