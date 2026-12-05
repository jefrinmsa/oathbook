// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @notice Team-operated test feed. Quotes are immutable once published.
/// @dev Stands in for an outside price source (production would use Chainlink). Each quote is keyed by the
///      time it describes, so settlement and markouts read a fixed key that no caller can choose.
import {IReferenceFeed} from "./IReferenceFeed.sol";

contract ScriptedReferenceFeed is IReferenceFeed {
    struct Quote {
        uint128 outputPerInput;
        uint64 publishedAt;
    }

    error Unauthorized();
    error InvalidQuote();

    address public immutable publisher;
    uint256 public constant SCALE = 1e18;
    mapping(bytes32 => mapping(bool => mapping(uint64 => Quote))) public quotes;
    /// @notice Time of the newest observation per pool and direction.
    mapping(bytes32 => mapping(bool => uint64)) public latestObservedAt;

    event QuotePublished(bytes32 indexed poolId, bool indexed zeroForOne, uint64 indexed observedAt, uint128 rate);

    constructor(address writer) {
        if (writer == address(0)) revert Unauthorized();
        publisher = writer;
    }

    /// @dev Rate is raw output units per raw input unit, scaled by 1e18.
    function publish(bytes32 poolId, bool zeroForOne, uint64 observedAt, uint128 rate) external {
        if (msg.sender != publisher) revert Unauthorized();
        Quote storage quote = quotes[poolId][zeroForOne][observedAt];
        if (poolId == 0 || observedAt == 0 || observedAt > block.timestamp || rate == 0 || quote.publishedAt != 0) {
            revert InvalidQuote();
        }
        quote.outputPerInput = rate;
        quote.publishedAt = uint64(block.timestamp);
        if (observedAt > latestObservedAt[poolId][zeroForOne]) latestObservedAt[poolId][zeroForOne] = observedAt;
        emit QuotePublished(poolId, zeroForOne, observedAt, rate);
    }

    /// @notice Newest reference rate R for a pool and direction, with the time it describes.
    function latest(bytes32 poolId, bool zeroForOne) external view returns (uint128 rate, uint64 observedAt) {
        observedAt = latestObservedAt[poolId][zeroForOne];
        rate = quotes[poolId][zeroForOne][observedAt].outputPerInput;
    }
}
