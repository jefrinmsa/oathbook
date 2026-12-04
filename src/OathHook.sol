// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {OathBook} from "./OathBook.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {BeforeSwapDelta, BeforeSwapDeltaLibrary} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";

/// @notice Only the designated router can authenticate a bonded swap.
contract OathHook {
    error InvalidSwap();

    uint24 public constant ORDINARY_FEE = 3000;
    uint24 public constant COMMITTED_FEE = 1500;
    IPoolManager public immutable manager;
    OathBook public immutable book;
    address public immutable router;

    constructor(IPoolManager poolManager, OathBook oathBook, address trustedRouter) {
        manager = poolManager;
        book = oathBook;
        router = trustedRouter;
    }

    function beforeSwap(address sender, PoolKey calldata key, SwapParams calldata params, bytes calldata data)
        external
        view
        returns (bytes4, BeforeSwapDelta, uint24)
    {
        if (msg.sender != address(manager)) revert InvalidSwap();
        uint24 fee = ORDINARY_FEE;
        if (data.length != 0) {
            if (sender != router) revert InvalidSwap();
            (OathBook.Plan memory plan, bool ordinaryFee) = abi.decode(data, (OathBook.Plan, bool));
            if (
                plan.poolId != PoolId.unwrap(PoolIdLibrary.toId(key)) || plan.zeroForOne != params.zeroForOne
                    || params.amountSpecified != -int256(uint256(plan.input)) || !book.eligible(plan)
            ) revert InvalidSwap();
            if (!ordinaryFee) fee = COMMITTED_FEE;
        }
        return (IHooks.beforeSwap.selector, BeforeSwapDeltaLibrary.ZERO_DELTA, fee | LPFeeLibrary.OVERRIDE_FEE_FLAG);
    }

    function afterSwap(
        address sender,
        PoolKey calldata,
        SwapParams calldata params,
        BalanceDelta delta,
        bytes calldata data
    ) external returns (bytes4, int128) {
        if (msg.sender != address(manager)) revert InvalidSwap();
        if (data.length != 0) {
            if (sender != router) revert InvalidSwap();
            OathBook.Plan memory plan = abi.decode(data, (OathBook.Plan));
            int128 paid = params.zeroForOne ? delta.amount0() : delta.amount1();
            int128 received = params.zeroForOne ? delta.amount1() : delta.amount0();
            if (paid >= 0 || received <= 0) revert InvalidSwap();
            book.recordFill(plan, uint128(uint256(-int256(paid))), uint128(received));
        }
        return (IHooks.afterSwap.selector, 0);
    }
}
