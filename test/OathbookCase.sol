// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {OathBook} from "../src/OathBook.sol";
import {PrototypeOneTest} from "./PrototypeOne.t.sol";

/// @notice Shared helpers for the check-in, lane and score suites.
abstract contract OathbookCase is PrototypeOneTest {
    uint160 internal constant UPPER_LIMIT = TickMath.MAX_SQRT_PRICE - 1;
    address internal copycat = makeAddr("copycat");

    function setUp() public virtual override {
        super.setUp();
        deal(address(input), copycat, 1000 ether);
        deal(address(output), copycat, 1000 ether);
        deal(address(input), trader, 1000 ether);
        deal(address(output), trader, 1000 ether);
        vm.startPrank(copycat);
        input.approve(address(ordinary), type(uint256).max);
        output.approve(address(ordinary), type(uint256).max);
        vm.stopPrank();
        vm.startPrank(trader);
        output.approve(address(ordinary), type(uint256).max);
        output.approve(address(router), type(uint256).max);
        vm.stopPrank();
    }

    function _newPlan(uint128 size, uint128 minOut, uint256 nonce) internal view returns (OathBook.Plan memory p) {
        p = OathBook.Plan(
            trader,
            plan.poolId,
            true,
            size,
            minOut,
            uint64(vm.getBlockTimestamp() + 1 hours),
            uint64(vm.getBlockTimestamp() + 2 hours),
            nonce
        );
    }

    function _commitPlan(OathBook.Plan memory p) internal returns (bytes32 id) {
        _publishReference(_latestReference());
        vm.startPrank(trader);
        _setText("oath.plan", book.publishedPlan(p));
        id = book.commit(p);
        vm.stopPrank();
    }

    function _latestReference() internal view returns (uint128 rate) {
        (rate,) = feed.latest(plan.poolId, true);
    }

    /// @dev An unbonded swap through the ordinary test router. Returns the fee the PoolManager charged.
    function _publicSwap(address who, bool zeroForOne, uint256 amountIn) internal returns (uint24) {
        vm.recordLogs();
        vm.prank(who);
        ordinary.swap(
            key,
            SwapParams(zeroForOne, -int256(amountIn), zeroForOne ? LOWER_LIMIT : UPPER_LIMIT),
            PoolSwapTest.TestSettings(false, false),
            ""
        );
        return _swapFee();
    }

    /// @dev A swap by the committed agent through the Oath router, presenting its plan.
    function _agentSwap(OathBook.Plan memory p, bool zeroForOne, uint128 amountIn) internal returns (uint24) {
        vm.recordLogs();
        vm.prank(trader);
        router.swapWithAnnouncement(key, p, zeroForOne, amountIn, zeroForOne ? LOWER_LIMIT : UPPER_LIMIT);
        return _swapFee();
    }

    function _poolRate() internal view returns (uint256) {
        return _hook().poolRate(plan.poolId, true);
    }

    function _hook() internal view returns (HookView) {
        return HookView(book.hook());
    }
}

interface HookView {
    function poolRate(bytes32 poolId, bool zeroForOne) external view returns (uint256);
    function totalDonated() external view returns (uint256);
}
