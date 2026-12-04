// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @notice Team-operated test feed. Quotes are immutable once published.
contract ScriptedReferenceFeed {
    struct Quote {
        uint128 outputPerInput;
        uint64 publishedAt;
    }

    error Unauthorized();
    error InvalidQuote();

    address public immutable publisher;
    uint256 public constant SCALE = 1e18;
    mapping(bytes32 => mapping(bool => mapping(uint64 => Quote))) public quotes;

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
        emit QuotePublished(poolId, zeroForOne, observedAt, rate);
    }
}
