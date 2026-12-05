// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {console2} from "forge-std/console2.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {SwapParams, ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {OathbookCase} from "./OathbookCase.sol";

/// @notice Controlled measurement for the results table (scripts/results.mjs parses the RESULT lines).
///         The same announced order meets the same front-runner on two pools with identical liquidity:
///         a plain 0.3% Uniswap v4 pool, and the Oathbook pool during the bonded window. The front-runner sells
///         ahead of the announced sell in the same block and buys back after it. Balances are valued at the
///         reference price (1:1), so profit is measured, not modelled.
contract ResultsTest is OathbookCase {
    uint256 private constant FRONT_RUN = 3 ether; // 30% of the 10-token announcement

    struct Sandwich {
        int256 profit;
        uint24 frontFee;
        uint24 backFee;
        uint24 agentFee;
        uint256 agentOut;
    }

    function testMeasuredFrontRunnerProfit() public {
        PoolKey memory plain = PoolKey(key.currency0, key.currency1, 3000, 60, IHooks(address(0)));
        manager.initialize(plain, uint160(1 << 96));
        deal(address(input), address(this), 10_000 ether);
        deal(address(output), address(this), 10_000 ether);
        input.approve(address(setup.liquidityRouter()), type(uint256).max);
        output.approve(address(setup.liquidityRouter()), type(uint256).max);
        // Same range and liquidity as the Oathbook pool's seeded position.
        setup.liquidityRouter().modifyLiquidity(plain, ModifyLiquidityParams(-600, 600, 1000 ether, 0), "");

        _commit();
        vm.warp(plan.opensAt);
        _publishReference(1 ether);
        uint256 base = vm.snapshotState();
        // Pool depth in multiples of the seeded liquidity: the announced 10-token sell moves a 1x pool about 2%.
        uint8[4] memory depths = [1, 2, 3, 5];
        for (uint256 i; i < depths.length; ++i) {
            uint256 depth = depths[i];
            assertTrue(vm.revertToState(base));
            base = vm.snapshotState();
            _deepen(plain, depth);
            uint256 deepened = vm.snapshotState();
            Sandwich memory without = _sandwich(plain, false);
            assertTrue(vm.revertToState(deepened));
            _deepen(key, depth);
            Sandwich memory with = _sandwich(key, true);

            assertEq(without.frontFee, 3000);
            assertEq(with.frontFee, 6000, "same-direction front-run in the window pays the front-run lane");
            assertEq(with.backFee, 3000, "buying back toward the reference pays the normal fee");
            assertLt(with.profit, without.profit, "Oathbook must leave the front-runner worse off");
            string memory prefix = string.concat("results.frontrun.depth", vm.toString(depth), "x.");
            _log(string.concat(prefix, "without.profitBpsX100"), without.profit * 1e6 / int256(FRONT_RUN));
            _log(string.concat(prefix, "with.profitBpsX100"), with.profit * 1e6 / int256(FRONT_RUN));
            // The honest agent's shortfall against the reference (1 output per input), in bps of its trade.
            _log(string.concat(prefix, "without.agentCostBpsX100"), _costBps(without.agentOut));
            _log(string.concat(prefix, "with.agentCostBpsX100"), _costBps(with.agentOut));
            if (i == 0) {
                _log("results.frontrun.without.frontFeeBps", int256(uint256(without.frontFee / 100)));
                _log("results.frontrun.with.frontFeeBps", int256(uint256(with.frontFee / 100)));
                _log("results.frontrun.with.backFeeBps", int256(uint256(with.backFee / 100)));
                _log("results.frontrun.without.agentFeeBps", int256(uint256(without.agentFee / 100)));
                _log("results.frontrun.with.agentFeeBps", int256(uint256(with.agentFee / 100)));
            }
        }
    }

    /// @dev Adds liquidity in the seeded range so the pool holds `depth` times the seeded amount.
    function _deepen(PoolKey memory pool, uint256 depth) private {
        if (depth > 1) {
            setup.liquidityRouter().modifyLiquidity(pool, ModifyLiquidityParams(-600, 600, int256((depth - 1) * 1000 ether), 0), "");
        }
    }

    function _sandwich(PoolKey memory pool, bool oath) private returns (Sandwich memory s) {
        uint256 start0 = input.balanceOf(copycat);
        uint256 start1 = output.balanceOf(copycat);
        s.frontFee = _swap(pool, copycat, true, FRONT_RUN);
        uint256 before = output.balanceOf(trader);
        if (oath) {
            vm.recordLogs();
            vm.prank(trader);
            router.swapCommitted(key, plan, LOWER_LIMIT);
            s.agentFee = _swapFee();
        } else {
            s.agentFee = _swap(pool, trader, true, plan.input);
        }
        s.agentOut = output.balanceOf(trader) - before;
        s.backFee = _swap(pool, copycat, false, output.balanceOf(copycat) - start1);
        s.profit = int256(input.balanceOf(copycat)) - int256(start0) + int256(output.balanceOf(copycat)) - int256(start1);
    }

    function _swap(PoolKey memory pool, address who, bool zeroForOne, uint256 amountIn) private returns (uint24) {
        vm.recordLogs();
        vm.prank(who);
        ordinary.swap(pool, SwapParams(zeroForOne, -int256(amountIn), zeroForOne ? LOWER_LIMIT : UPPER_LIMIT),
            PoolSwapTest.TestSettings(false, false), "");
        return _swapFee();
    }

    function _costBps(uint256 out) private view returns (int256) {
        return (int256(uint256(plan.input)) - int256(out)) * 1e6 / int256(uint256(plan.input));
    }

    function _log(string memory name, int256 value) private pure {
        console2.log(string.concat("RESULT ", name), value);
    }
}
