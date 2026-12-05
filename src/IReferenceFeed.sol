// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @notice Outside reference price R, as the book, hook and score read it.
/// @dev Rates are raw output units per raw input unit, scaled by SCALE. `quotes` is keyed by the time it
///      describes; `publishedAt` is when that price became available (0 when none is recorded yet).
interface IReferenceFeed {
    function SCALE() external view returns (uint256);
    function latest(bytes32 poolId, bool zeroForOne) external view returns (uint128 rate, uint64 observedAt);
    function quotes(bytes32 poolId, bool zeroForOne, uint64 observedAt)
        external
        view
        returns (uint128 outputPerInput, uint64 publishedAt);
}
