// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {OathBook} from "../src/OathBook.sol";
import {OathHook} from "../src/OathHook.sol";
import {OathbookCase} from "./OathbookCase.sol";

/// @notice Phase 2: fee lanes and LP payouts. Invariants 4, 5, 8, 14, 15 and 16.
contract FeeLanesTest is OathbookCase {
    function _openWindow() private {
        _commit();
        vm.warp(plan.opensAt);
        _publishReference(1 ether);
    }

    function testNoWindowUsesTheNormalFee() public {
        assertEq(_publicSwap(copycat, true, 5 ether), 3000);
    }

    /// Cheater 4, the split copycat: same-block slices are added together.
    function testSplitCopycatPaysTheFrontRunFee() public {
        _openWindow();
        // 2 of 10 announced: 20%, under the 25% threshold.
        assertEq(_publicSwap(copycat, true, 2 ether), 3000);
        // Same block, same direction: 4 of 10 combined, over the threshold.
        assertEq(_publicSwap(copycat, true, 2 ether), 6000);
        // A new block starts a new total.
        vm.roll(block.number + 1);
        assertEq(_publicSwap(copycat, true, 1 ether), 3000);
    }

    function testLargeSameDirectionSwapPaysTheFrontRunFee() public {
        _openWindow();
        assertEq(_publicSwap(copycat, true, 3 ether), 6000);
    }

    function testOppositeDirectionIsNeverAFrontRun() public {
        _openWindow();
        assertEq(_publicSwap(copycat, false, 9 ether), 3000);
    }

    /// Invariant 4: a swap toward the reference (arbitrage) never pays the front-run fee.
    function testFuzzArbitrageTowardReferencePaysNormal(uint256 amount) public {
        amount = bound(amount, 0.01 ether, 20 ether);
        _commit();
        vm.warp(plan.opensAt);
        // The outside price fell 2%: selling token0 moves the pool toward it.
        _publishReference(0.98 ether);
        assertEq(_publicSwap(copycat, true, amount), 3000);
    }

    /// Invariant 15: with a stale reference, no swap pays the front-run fee.
    function testStaleReferenceSwitchesTheFrontRunLaneOff() public {
        // A three-hour window, so the reference (max age 2 hours) goes stale while it is open.
        plan.closesAt = plan.opensAt + 3 hours;
        _commit();
        vm.warp(vm.getBlockTimestamp() + 2 hours + 1);
        assertEq(_publicSwap(copycat, true, 9 ether), 3000);
    }

    /// The committed agent swapping against its own plan pays 1% and gets no fill.
    function testPromiseBreakerPaysOnePercent() public {
        _openWindow();
        assertEq(_agentSwap(plan, false, 5 ether), 10_000);
        assertEq(book.remainingInput(plan), plan.input);
        assertEq(_agentSwap(plan, true, 5 ether), 1500);
    }

    function testUncommittedPlanCannotUseTheRouter() public {
        OathBook.Plan memory fake = _newPlan(10 ether, 9 ether, 99);
        vm.warp(fake.opensAt);
        vm.prank(trader);
        vm.expectRevert();
        router.swapWithAnnouncement(key, fake, true, 1 ether, LOWER_LIMIT);
    }

    /// Invariant 14: a pending payout never reverts a swap, even with no liquidity in range.
    function testPayoutNeverRevertsWithoutLiquidityInRange() public {
        _commit();
        uint256 pending = book.pendingPayout(plan.poolId);
        assertGt(pending, 0);
        // Push the price far above the seeded range: no liquidity remains in range.
        _publicSwap(copycat, false, 200 ether);
        assertEq(book.pendingPayout(plan.poolId), pending, "payout kept for later");
        assertEq(_hook().totalDonated(), 0);
        // Back in range, the next swap donates it.
        vm.roll(block.number + 1);
        _publicSwap(copycat, true, 1 ether);
        assertEq(book.pendingPayout(plan.poolId), 0);
        assertEq(_hook().totalDonated(), pending);
    }

    /// Forfeited bonds reach LPs through donate, at most once per block. Invariant 8.
    function testForfeitIsDonatedToLps() public {
        _commit();
        vm.warp(plan.closesAt);
        _publishReferenceAt(1 ether, plan.closesAt);
        book.settle(plan);
        uint256 queued = book.totalPayoutsQueued();
        assertEq(queued, 1 ether + 0.002 ether);
        _publicSwap(copycat, true, 1 ether);
        assertEq(_hook().totalDonated(), queued);
        assertLe(_hook().totalDonated(), book.totalPayoutsQueued());
        assertEq(book.bondToken().balanceOf(address(book)), 0);
    }

    /// The window's pool price is a time-weighted average between the first checkpoints at or after
    /// the window's open and close.
    function testWindowAverageIsTimeWeighted() public {
        OathHook hook = OathHook(book.hook());
        _commit();
        bytes32 id = book.planId(plan);
        vm.expectRevert(OathHook.InvalidSwap.selector);
        hook.checkpoint(plan);
        vm.warp(plan.opensAt);
        hook.checkpoint(plan);
        (, bool recorded) = hook.windowAverage(id, true);
        assertFalse(recorded, "window still open");
        uint256 before = _poolRate();
        // A quarter of the way through, someone pushes the pool down and leaves it there.
        vm.warp(plan.opensAt + (plan.closesAt - plan.opensAt) / 4);
        _publicSwap(copycat, true, 10 ether);
        uint256 pushed = _poolRate();
        vm.warp(plan.closesAt);
        hook.checkpoint(plan);
        (uint256 average, bool done) = hook.windowAverage(id, true);
        assertTrue(done);
        uint256 expected = (before + 3 * pushed) / 4;
        assertApproxEqRel(average, expected, 0.001e18);
        // Later checkpoints do not move a closed window.
        vm.warp(plan.closesAt + 1 hours);
        hook.checkpoint(plan);
        (uint256 again,) = hook.windowAverage(id, true);
        assertEq(again, average);
    }

    function testOnlyTheHookMayDrip() public {
        OathHook hook = OathHook(book.hook());
        vm.expectRevert(OathHook.Unauthorized.selector);
        hook.drip(key);
        vm.expectRevert(OathBook.Unauthorized.selector);
        book.releasePayout(plan.poolId, 1);
    }

    /// Invariant 16: every lane's fee stays between the lowest tier fee and 1%.
    function testFuzzFeesStayInBounds(uint256 amount, bool zeroForOne, uint128 refRate) public {
        amount = bound(amount, 0.01 ether, 20 ether);
        refRate = uint128(bound(refRate, 0.5 ether, 1.5 ether));
        _commit();
        vm.warp(plan.opensAt);
        _publishReference(refRate);
        uint24 fee = _publicSwap(copycat, zeroForOne, amount);
        assertGe(fee, 500);
        assertLe(fee, 10_000);
    }
}
