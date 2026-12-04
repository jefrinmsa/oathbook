// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {console2} from "forge-std/console2.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {ReactiveLiquidity} from "../src/ReactiveLiquidity.sol";
import {PrototypeOneTest} from "./PrototypeOne.t.sol";
import {ScriptedReferenceFeed} from "../src/ScriptedReferenceFeed.sol";

contract LiquidityComparisonTest is PrototypeOneTest {
    // In this flat scripted market, one output token is worth one input token.
    // Conversion assumption: each measured gas unit costs 0.0000001 input tokens.
    uint256 private constant QUOTE_PER_GAS = 1e11;
    uint256 private constant STARTING_VALUE = 200 ether;

    struct Result {
        uint256 received;
        uint24 fee;
        uint256 traderGas;
        uint256 lpGas;
        int256 traderCost;
        int256 lpNet;
    }

    function testPairedLiquidityComparison() public {
        ReactiveLiquidity lp = _fundAndSeed();
        ScriptedReferenceFeed feed = new ScriptedReferenceFeed(address(this));
        uint256 start = vm.snapshotState();
        Result memory baseline = _run(lp, feed, false, false);
        assertTrue(vm.revertToState(start));
        Result memory sameFee = _run(lp, feed, true, false);
        assertTrue(vm.revertToState(start));
        Result memory discount = _run(lp, feed, true, true);

        assertEq(baseline.fee, 3000);
        assertEq(sameFee.fee, baseline.fee);
        assertEq(discount.fee, 1500);
        assertGt(sameFee.received, baseline.received);
        assertGt(discount.received, sameFee.received);
        assertGt(sameFee.lpGas, baseline.lpGas);
        _report("No announcement", baseline);
        _report("Announcement, equal fee", sameFee);
        _report("Announcement, discount", discount);
    }

    function testLpRequiresBondAndPreparesOnlyOnceBeforeWindow() public {
        ReactiveLiquidity lp = _fundAndSeed();
        vm.expectRevert(ReactiveLiquidity.InvalidAnnouncement.selector);
        lp.react(plan, 2000 ether);
        _commit();
        vm.prank(trader);
        vm.expectRevert(ReactiveLiquidity.Unauthorized.selector);
        lp.react(plan, 2000 ether);
        uint256 start = vm.snapshotState();
        vm.warp(plan.opensAt);
        vm.expectRevert(ReactiveLiquidity.InvalidAnnouncement.selector);
        lp.react(plan, 2000 ether);
        assertTrue(vm.revertToState(start));
        lp.react(plan, 2000 ether);
        assertTrue(lp.prepared(book.planId(plan)));
        assertEq(lp.lower(), -120);
        assertEq(lp.upper(), 60);
        vm.expectRevert(ReactiveLiquidity.InvalidAnnouncement.selector);
        lp.react(plan, 2000 ether);
    }

    function testLpRejectsChangedEnsRecordAfterBond() public {
        ReactiveLiquidity lp = _fundAndSeed();
        _commit();
        vm.prank(trader);
        _setText("oath.plan", "different announcement");
        vm.expectRevert(ReactiveLiquidity.InvalidAnnouncement.selector);
        lp.react(plan, 2000 ether);
        assertEq(lp.liquidity(), 1000 ether);
        assertFalse(lp.prepared(book.planId(plan)));
    }

    function _fundAndSeed() private returns (ReactiveLiquidity lp) {
        lp = new ReactiveLiquidity(manager, book, key);
        deal(address(input), address(lp), STARTING_VALUE / 2);
        deal(address(output), address(lp), STARTING_VALUE / 2);
        lp.seed(1000 ether);
    }

    function _run(ReactiveLiquidity lp, ScriptedReferenceFeed feed, bool announce, bool discounted)
        private
        returns (Result memory result)
    {
        if (announce) {
            uint256 beforeCommit = gasleft();
            _commit();
            result.traderGas = beforeCommit - gasleft();
            uint256 beforeReact = gasleft();
            lp.react(plan, 2000 ether);
            result.lpGas = beforeReact - gasleft();
            assertTrue(lp.prepared(book.planId(plan)));
            assertLt(vm.getBlockTimestamp(), plan.opensAt);
        }

        vm.warp(plan.opensAt);
        uint256 beforeIn = input.balanceOf(trader);
        uint256 beforeOut = output.balanceOf(trader);
        vm.recordLogs();
        uint256 beforeSwap = gasleft();
        vm.prank(trader);
        if (discounted) {
            router.swapCommitted(key, plan, LOWER_LIMIT);
        } else if (announce) {
            router.swapCommittedAtOrdinaryFee(key, plan, LOWER_LIMIT);
        } else {
            ordinary.swap(
                key,
                SwapParams(true, -int256(uint256(plan.input)), LOWER_LIMIT),
                PoolSwapTest.TestSettings(false, false),
                ""
            );
        }
        result.traderGas += beforeSwap - gasleft();
        result.fee = _swapFee();
        uint256 paid = beforeIn - input.balanceOf(trader);
        assertEq(paid, plan.input);
        result.received = output.balanceOf(trader) - beforeOut;

        vm.warp(plan.closesAt);
        feed.publish(plan.poolId, true, plan.closesAt, 1 ether);
        (uint128 rate,) = feed.quotes(plan.poolId, true, plan.closesAt);
        if (announce) {
            uint256 beforeSettle = gasleft();
            book.settle(plan);
            result.traderGas += beforeSettle - gasleft();
        }
        uint256 beforeClose = gasleft();
        lp.close();
        result.lpGas += beforeClose - gasleft();
        uint256 outputValue = result.received * 1 ether / rate;
        uint256 lpValue = input.balanceOf(address(lp)) + output.balanceOf(address(lp)) * 1 ether / rate;
        result.traderCost = int256(paid + result.traderGas * QUOTE_PER_GAS) - int256(outputValue);
        result.lpNet = int256(lpValue) - int256(STARTING_VALUE + result.lpGas * QUOTE_PER_GAS);
    }

    function _report(string memory scenario, Result memory result) private pure {
        console2.log(scenario);
        console2.log("Swap fee (pips)", result.fee);
        console2.log("Output (raw units)", result.received);
        console2.log("Trader gas (measured calls)", result.traderGas);
        console2.log("LP gas (measured calls)", result.lpGas);
        console2.log("Trader cost (raw quote units)");
        console2.logInt(result.traderCost);
        console2.log("LP net (raw quote units)");
        console2.logInt(result.lpNet);
    }
}
