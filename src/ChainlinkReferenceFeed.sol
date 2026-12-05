// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IReferenceFeed} from "./IReferenceFeed.sol";

interface AggregatorV3Interface {
    function decimals() external view returns (uint8);
    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
    function getRoundData(uint80 roundId)
        external
        view
        returns (uint80, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
}

/// @notice Reference price R from a Chainlink aggregator (for example ETH/USD on Sepolia).
/// @dev `latest` reads the newest round. The price for a fixed time t (window close, markout tObs) is the
///      first Chainlink round updated at or after t. Anyone may record it by naming that round; the
///      contract checks the round before it was updated before t, so no caller can choose the price.
contract ChainlinkReferenceFeed is IReferenceFeed {
    struct Market {
        AggregatorV3Interface aggregator;
        bool baseIsToken0; // token0 is the aggregator's base asset (for example WETH for ETH/USD)
        uint8 baseDecimals;
        uint8 quoteDecimals;
        uint8 answerDecimals;
    }

    struct Recorded {
        uint128 answer;
        uint64 updatedAt;
    }

    error Unauthorized();
    error AlreadyConfigured();
    error UnknownPool();
    error InvalidTime();
    error AlreadyRecorded();
    error NotFirstRound();
    error BadAnswer();

    uint256 public constant SCALE = 1e18;
    address public immutable owner;
    mapping(bytes32 => Market) public markets;
    mapping(bytes32 => mapping(uint64 => Recorded)) public recorded;

    event PoolConfigured(bytes32 indexed poolId, address indexed aggregator, bool baseIsToken0);
    event QuoteRecorded(bytes32 indexed poolId, uint64 indexed observedAt, uint80 roundId, uint128 answer, uint64 updatedAt);

    constructor(address owner_) {
        if (owner_ == address(0)) revert Unauthorized();
        owner = owner_;
    }

    /// @notice Binds a pool to an aggregator once. Decimals are the pool tokens' decimals.
    function configurePool(bytes32 poolId, AggregatorV3Interface aggregator, bool baseIsToken0, uint8 baseDecimals, uint8 quoteDecimals)
        external
    {
        if (msg.sender != owner) revert Unauthorized();
        if (address(markets[poolId].aggregator) != address(0)) revert AlreadyConfigured();
        if (poolId == 0 || address(aggregator).code.length == 0) revert UnknownPool();
        markets[poolId] = Market(aggregator, baseIsToken0, baseDecimals, quoteDecimals, aggregator.decimals());
        emit PoolConfigured(poolId, address(aggregator), baseIsToken0);
    }

    function latest(bytes32 poolId, bool zeroForOne) external view returns (uint128 rate, uint64 observedAt) {
        Market memory market = markets[poolId];
        if (address(market.aggregator) == address(0)) return (0, 0);
        (, int256 answer,, uint256 updatedAt,) = market.aggregator.latestRoundData();
        if (answer <= 0) return (0, 0);
        return (_rate(market, zeroForOne, uint256(answer)), uint64(updatedAt));
    }

    /// @notice Records the first round updated at or after `observedAt`. Permissionless.
    function record(bytes32 poolId, uint64 observedAt, uint80 roundId) external {
        Market memory market = markets[poolId];
        if (address(market.aggregator) == address(0)) revert UnknownPool();
        if (observedAt == 0 || observedAt > block.timestamp) revert InvalidTime();
        if (recorded[poolId][observedAt].updatedAt != 0) revert AlreadyRecorded();
        (, int256 answer,, uint256 updatedAt,) = market.aggregator.getRoundData(roundId);
        if (answer <= 0 || answer > int256(uint256(type(uint128).max))) revert BadAnswer();
        if (updatedAt < observedAt) revert NotFirstRound();
        // The previous round (same phase) must predate observedAt. A phase's first round cannot be proven.
        if (uint64(roundId) <= 1) revert NotFirstRound();
        (,,, uint256 previousUpdatedAt,) = market.aggregator.getRoundData(roundId - 1);
        if (previousUpdatedAt == 0 || previousUpdatedAt >= observedAt) revert NotFirstRound();
        recorded[poolId][observedAt] = Recorded(uint128(uint256(answer)), uint64(updatedAt));
        emit QuoteRecorded(poolId, observedAt, roundId, uint128(uint256(answer)), uint64(updatedAt));
    }

    function quotes(bytes32 poolId, bool zeroForOne, uint64 observedAt)
        external
        view
        returns (uint128 outputPerInput, uint64 publishedAt)
    {
        Recorded memory quote = recorded[poolId][observedAt];
        if (quote.updatedAt == 0) return (0, 0);
        return (_rate(markets[poolId], zeroForOne, quote.answer), quote.updatedAt);
    }

    /// @dev answer is quote units per base unit with answerDecimals. Converts to raw output per raw input.
    function _rate(Market memory market, bool zeroForOne, uint256 answer) private pure returns (uint128) {
        bool inputIsBase = zeroForOne == market.baseIsToken0;
        uint256 rate = inputIsBase
            ? Math.mulDiv(answer * SCALE, 10 ** market.quoteDecimals, 10 ** (uint256(market.answerDecimals) + market.baseDecimals))
            : Math.mulDiv(SCALE * 10 ** market.baseDecimals, 10 ** market.answerDecimals, answer * 10 ** market.quoteDecimals);
        return rate > type(uint128).max ? type(uint128).max : uint128(rate);
    }
}
