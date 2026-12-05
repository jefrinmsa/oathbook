// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {OathBook, IPlanResolver, IPlanRecords} from "./OathBook.sol";
import {IReferenceFeed} from "./IReferenceFeed.sol";

/// @notice Linked library holding OathBook's larger checks, so the book stays under Sepolia's
///         per-transaction deployment gas cap. Errors share their selectors with OathBook's.
library OathBookLogic {
    error ReferencePending(uint256 deadline);
    error NotEligible();
    error ReferenceStale();
    error LimitTooClose();
    error NotNameOwner();
    error NotAnnounced();
    error InvalidPlan();

    event TraderRegistered(address indexed trader, bytes32 indexed node, bytes dnsName);

    uint16 internal constant MIN_LIMIT_DISTANCE_BPS = 150; // dMin
    uint16 internal constant CHECK_IN_FEE_BPS = 2;
    uint16 internal constant BOND_BPS = 200;
    uint16 internal constant MIN_FILL_BPS = 8000;
    uint64 internal constant REFERENCE_MAX_AGE = 2 hours; // Chainlink ETH/USD on Sepolia has a 1-hour heartbeat

    uint8 internal constant ANNOUNCED = 0;
    uint8 internal constant NOT_NAME_OWNER = 1;
    uint8 internal constant NOT_ANNOUNCED = 2;

    /// @notice The ENS text record holds the full ABI-encoded plan as lowercase hex.
    function encodePlan(OathBook.Plan calldata plan) external pure returns (string memory) {
        return _encode(plan);
    }

    /// @notice Owner- or fleet-checked in the book: links a trader wallet to an ENS name that resolves to it.
    ///         Only the fleet may relink a wallet (for example to a respawned subname).
    function registerTrader(
        mapping(address => OathBook.TraderName) storage names,
        IPlanResolver resolver,
        address trader,
        bytes32 node,
        bytes calldata dnsName,
        bool overwrite
    ) external {
        if (trader == address(0) || node == 0 || dnsName.length == 0 || (names[trader].node != 0 && !overwrite)) {
            revert InvalidPlan();
        }
        if (resolvedAddress(resolver, node, dnsName) != trader) revert InvalidPlan();
        names[trader] = OathBook.TraderName(node, dnsName);
        emit TraderRegistered(trader, node, dnsName);
    }

    /// @notice Adds a checked-in plan to the pool's announced flow for its direction.
    function addFlow(OathBook.Flow storage flow, uint64 opensAt, uint64 closesAt, uint128 input) external {
        if (flow.remaining == 0) {
            flow.opensAt = opensAt;
            flow.closesAt = closesAt;
        } else {
            if (opensAt < flow.opensAt) flow.opensAt = opensAt;
            if (closesAt > flow.closesAt) flow.closesAt = closesAt;
        }
        flow.remaining += input;
    }

    function resolvedAddress(IPlanResolver resolver, bytes32 node, bytes memory dnsName)
        public
        view
        returns (address)
    {
        return abi.decode(resolver.resolve(dnsName, abi.encodeCall(IPlanRecords.addr, (node))), (address));
    }

    /// @return status 0 when the name resolves to the trader and its oath.plan record matches the plan,
    ///         1 when the name does not resolve to the trader, 2 when the record differs.
    function announcementStatus(IPlanResolver resolver, OathBook.Plan calldata plan, bytes32 node, bytes memory dnsName)
        external
        view
        returns (uint8)
    {
        return _announcementStatus(resolver, plan, node, dnsName);
    }

    function _announcementStatus(
        IPlanResolver resolver,
        OathBook.Plan calldata plan,
        bytes32 node,
        bytes memory dnsName
    ) private view returns (uint8) {
        if (resolvedAddress(resolver, node, dnsName) != plan.trader) return NOT_NAME_OWNER;
        string memory record = abi.decode(
            resolver.resolve(dnsName, abi.encodeCall(IPlanRecords.text, (node, "oath.plan"))), (string)
        );
        return keccak256(bytes(record)) == keccak256(bytes(_encode(plan))) ? ANNOUNCED : NOT_ANNOUNCED;
    }

    /// @notice Prices a check-in from a fresh reference rate: value in bond-token units, bond and fee.
    ///         With `enforce`, the name must resolve to the trader, its oath.plan record must match, and the
    ///         plan's worst rate must sit at least dMin below the reference (no free option).
    function checkIn(
        IPlanResolver resolver,
        OathBook.Plan calldata plan,
        bytes32 node,
        bytes memory dnsName,
        IReferenceFeed feed,
        bool inputIsBond,
        uint128 minimumBond,
        bool enforce
    ) external view returns (uint128 refRate, uint256 value, uint256 bond, uint256 fee) {
        if (enforce) {
            uint8 status = _announcementStatus(resolver, plan, node, dnsName);
            if (status == NOT_NAME_OWNER) revert NotNameOwner();
            if (status == NOT_ANNOUNCED) revert NotAnnounced();
        }
        if (address(feed) == address(0)) revert ReferenceStale();
        uint64 observedAt;
        (refRate, observedAt) = feed.latest(plan.poolId, plan.zeroForOne);
        if (refRate == 0 || uint256(observedAt) + REFERENCE_MAX_AGE < block.timestamp) revert ReferenceStale();
        uint256 scale = feed.SCALE();
        if (enforce) {
            // No free option: the worst acceptable rate must sit at least dMin below the reference.
            uint256 limitRate = Math.mulDiv(plan.minOutput, scale, plan.input, Math.Rounding.Ceil);
            if (limitRate * 10_000 > uint256(refRate) * (10_000 - MIN_LIMIT_DISTANCE_BPS)) revert LimitTooClose();
        }
        value = inputIsBond ? plan.input : Math.mulDiv(plan.input, refRate, scale);
        bond = Math.max(minimumBond, value * BOND_BPS / 10_000);
        fee = value * CHECK_IN_FEE_BPS / 10_000;
    }

    /// @notice Settlement outcome. Filling at least 80% keeps the promise. Otherwise an excuse
    ///         needs both the outside reference at window close and the time-weighted pool rate to be
    ///         past the limit; missing reference data refunds without credit.
    function outcome(
        IReferenceFeed feed,
        OathBook.Plan calldata plan,
        uint64 gracePeriod,
        uint128 filledInput,
        uint256 poolAverage,
        bool poolRecorded
    ) external view returns (OathBook.Outcome) {
        if (uint256(filledInput) * 10_000 >= uint256(plan.input) * MIN_FILL_BPS) return OathBook.Outcome.Filled;
        if (address(feed) == address(0)) revert NotEligible();
        uint256 deadline = uint256(plan.closesAt) + gracePeriod;
        (uint128 rate, uint64 publishedAt) = feed.quotes(plan.poolId, plan.zeroForOne, plan.closesAt);
        if (publishedAt == 0 || publishedAt > deadline) {
            if (block.timestamp <= deadline) revert ReferencePending(deadline);
            return OathBook.Outcome.NeutralRefund;
        }
        uint256 scale = feed.SCALE();
        // A quote exactly at the promised minimum is executable and gives no excuse.
        bool referencePast = uint256(plan.input) * rate < uint256(plan.minOutput) * scale;
        // Pushing the pool alone never excuses: the outside reference must be past the limit too, and the
        // pool's time-weighted average over the window must be past it as well.
        bool poolPast = poolRecorded && Math.mulDiv(poolAverage, plan.input, scale) < plan.minOutput;
        return referencePast && poolPast ? OathBook.Outcome.Excused : OathBook.Outcome.Forfeited;
    }

    function _encode(OathBook.Plan calldata plan) private pure returns (string memory) {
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
}
