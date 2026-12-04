// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {OathBook} from "./OathBook.sol";

contract OathRouter is IUnlockCallback {
    using SafeERC20 for IERC20;

    error Unauthorized();
    error UnsupportedCurrency();
    error InvalidAmount();

    IPoolManager public immutable manager;

    constructor(IPoolManager poolManager) {
        manager = poolManager;
    }

    function swapCommitted(PoolKey calldata key, OathBook.Plan calldata plan, uint160 priceLimit)
        external
        returns (BalanceDelta)
    {
        return _swapCommitted(key, plan, priceLimit, false);
    }

    /// @notice Opt out of the discount while recording the committed fill.
    function swapCommittedAtOrdinaryFee(PoolKey calldata key, OathBook.Plan calldata plan, uint160 priceLimit)
        external
        returns (BalanceDelta)
    {
        return _swapCommitted(key, plan, priceLimit, true);
    }

    /// @notice Swaps an exact-input slice while presenting the plan. A slice that matches the plan is
    ///         filled in the Oath lane; one that does not (wrong direction, too large, outside the window)
    ///         is charged the promise-breaker fee and does not count as a fill.
    function swapWithAnnouncement(
        PoolKey calldata key,
        OathBook.Plan calldata plan,
        bool zeroForOne,
        uint128 amountIn,
        uint160 priceLimit
    ) external returns (BalanceDelta) {
        return _swap(key, plan, zeroForOne, amountIn, priceLimit, false);
    }

    /// @notice Swaps an exact-input slice signed with EIP-712 by the agent or one of its ENSIP-28 consented
    ///         accounts. The caller pays and receives; the hook checks the signature, the slice nonce and the
    ///         deadline, so any wallet the agent's ENS name lists can execute its plan.
    function swapWithSlice(
        PoolKey calldata key,
        OathBook.Plan calldata plan,
        bool zeroForOne,
        uint128 amountIn,
        uint160 priceLimit,
        uint256 sliceNonce,
        uint256 deadline,
        bytes calldata signature
    ) external returns (BalanceDelta) {
        if (amountIn == 0) revert InvalidAmount();
        SwapParams memory params = SwapParams(zeroForOne, -int256(uint256(amountIn)), priceLimit);
        bytes memory hookData =
            bytes.concat(abi.encode(plan, false), abi.encode(sliceNonce, deadline, signature));
        return abi.decode(manager.unlock(abi.encode(msg.sender, key, params, hookData)), (BalanceDelta));
    }

    function _swapCommitted(PoolKey calldata key, OathBook.Plan calldata plan, uint160 priceLimit, bool ordinaryFee)
        private
        returns (BalanceDelta)
    {
        return _swap(key, plan, plan.zeroForOne, plan.input, priceLimit, ordinaryFee);
    }

    function _swap(
        PoolKey calldata key,
        OathBook.Plan calldata plan,
        bool zeroForOne,
        uint128 amountIn,
        uint160 priceLimit,
        bool ordinaryFee
    ) private returns (BalanceDelta) {
        if (msg.sender != plan.trader) revert Unauthorized();
        if (amountIn == 0) revert InvalidAmount();
        SwapParams memory params = SwapParams(zeroForOne, -int256(uint256(amountIn)), priceLimit);
        return
            abi.decode(
                manager.unlock(abi.encode(msg.sender, key, params, abi.encode(plan, ordinaryFee))), (BalanceDelta)
            );
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(manager)) revert Unauthorized();
        (address trader, PoolKey memory key, SwapParams memory params, bytes memory planData) =
            abi.decode(data, (address, PoolKey, SwapParams, bytes));
        BalanceDelta delta = manager.swap(key, params, planData);
        _settle(trader, key.currency0, delta.amount0());
        _settle(trader, key.currency1, delta.amount1());
        return abi.encode(delta);
    }

    function _settle(address trader, Currency currency, int128 delta) private {
        address token = Currency.unwrap(currency);
        if (token == address(0)) revert UnsupportedCurrency();
        if (delta < 0) {
            manager.sync(currency);
            IERC20(token).safeTransferFrom(trader, address(manager), uint256(-int256(delta)));
            manager.settle();
        } else if (delta > 0) {
            manager.take(currency, trader, uint256(uint128(delta)));
        }
    }
}
