// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {OathBook} from "../src/OathBook.sol";
import {OathbookCase} from "./OathbookCase.sol";

/// @notice Phase 1: check-in rules. Invariants 1, 2, 7 and 12.
contract CheckInRulesTest is OathbookCase {
    /// Cheater 1, the tight-limit ghost: a limit 0.2% from the reference is a free option.
    function testTightLimitGhostIsRejected() public {
        OathBook.Plan memory ghost = _newPlan(10 ether, 9.98 ether, 7);
        vm.startPrank(trader);
        _setText("oath.plan", book.publishedPlan(ghost));
        vm.expectRevert(OathBook.LimitTooClose.selector);
        book.commit(ghost);
        vm.stopPrank();
    }

    /// Invariant 2: no check-in with a limit closer than dMin to R0.
    function testFuzzLimitDistance(uint128 minOut) public {
        minOut = uint128(bound(minOut, 1, 10 ether));
        OathBook.Plan memory p = _newPlan(10 ether, minOut, 8);
        vm.startPrank(trader);
        _setText("oath.plan", book.publishedPlan(p));
        // R0 = 1.0, dMin = 1.5%: the worst rate may be at most 0.985.
        if (uint256(minOut) * 10_000 > 10 ether * uint256(9850)) {
            vm.expectRevert(OathBook.LimitTooClose.selector);
            book.commit(p);
        } else {
            bytes32 id = book.commit(p);
            (,,,,,, uint128 recorded,,,) = book.commitments(id);
            assertEq(recorded, 1 ether, "R0 recorded at check-in");
        }
        vm.stopPrank();
    }

    /// Invariant 1: no check-in without the minimum notice.
    function testLeadTooShort() public {
        OathBook.Plan memory p = _newPlan(10 ether, 9 ether, 9);
        p.opensAt = uint64(block.timestamp + 30 minutes);
        vm.startPrank(trader);
        _setText("oath.plan", book.publishedPlan(p));
        vm.expectRevert(OathBook.LeadTooShort.selector);
        book.commit(p);
        vm.stopPrank();
    }

    function testOnlyTheNamedWalletCanCheckIn() public {
        OathBook.Plan memory p = _newPlan(10 ether, 9 ether, 10);
        p.trader = copycat;
        string memory record = book.publishedPlan(p);
        vm.prank(trader);
        _setText("oath.plan", record);
        vm.prank(copycat);
        vm.expectRevert(OathBook.NotNameOwner.selector);
        book.commit(p);
    }

    function testStaleReferenceBlocksCheckIn() public {
        vm.warp(block.timestamp + 1 hours + 1);
        OathBook.Plan memory p = _newPlan(10 ether, 9 ether, 11);
        vm.startPrank(trader);
        _setText("oath.plan", book.publishedPlan(p));
        vm.expectRevert(OathBook.ReferenceStale.selector);
        book.commit(p);
        vm.stopPrank();
    }

    function testUnknownPoolIsRejected() public {
        OathBook.Plan memory p = _newPlan(10 ether, 9 ether, 12);
        p.poolId = keccak256("elsewhere");
        vm.startPrank(trader);
        _setText("oath.plan", book.publishedPlan(p));
        vm.expectRevert(OathBook.UnknownPool.selector);
        book.commit(p);
        vm.stopPrank();
    }

    /// Bond is 2% of the plan's value (with the prototype minimum) and the 2 bps fee is not refunded.
    function testBondScalesWithSizeAndFeeIsQueuedForLps() public {
        OathBook.Plan memory p = _newPlan(100 ether, 90 ether, 13);
        uint256 before = book.bondToken().balanceOf(trader);
        (uint256 quotedBond, uint256 quotedFee) = book.checkInCost(p);
        assertEq(quotedBond, 2 ether);
        assertEq(quotedFee, 0.02 ether);
        bytes32 id = _commitPlan(p);
        assertEq(book.bondOf(id), 2 ether);
        assertEq(before - book.bondToken().balanceOf(trader), 2 ether + 0.02 ether);
        assertEq(book.pendingPayout(plan.poolId), 0.02 ether);
    }

    /// Invariant 12: at most one active plan per agent per pool.
    function testOneActivePlanPerAgentAndPool() public {
        _commit();
        OathBook.Plan memory second = _newPlan(5 ether, 4 ether, 14);
        vm.startPrank(trader);
        _setText("oath.plan", book.publishedPlan(second));
        vm.expectRevert(OathBook.AlreadyActive.selector);
        book.commit(second);
        vm.stopPrank();

        vm.warp(plan.closesAt);
        _publishReference(1 ether);
        book.settle(plan);
        second = _newPlan(5 ether, 4 ether, 15);
        _commitPlan(second);
    }

    /// Slices: 80% filled keeps the promise; invariant 7, fills never exceed the announced size.
    function testSlicesKeepThePromiseAtEightyPercent() public {
        _commit();
        vm.warp(plan.opensAt);
        _publishReference(1 ether);
        assertEq(_agentSwap(plan, true, 5 ether), 1500);
        assertEq(_agentSwap(plan, true, 3 ether), 1500);
        assertEq(book.remainingInput(plan), 2 ether);
        // A slice larger than what is left does not match the plan: promise-breaker fee, no fill.
        assertEq(_agentSwap(plan, true, 3 ether), 10_000);
        assertEq(book.remainingInput(plan), 2 ether);
        vm.warp(plan.closesAt);
        book.settle(plan);
        assertEq(uint256(book.outcomes(book.planId(plan))), uint256(OathBook.Outcome.Filled));
    }

    function testSeventyPercentFillIsAMissedPromise() public {
        _commit();
        vm.warp(plan.opensAt);
        _publishReference(1 ether);
        _agentSwap(plan, true, 7 ether);
        vm.warp(plan.closesAt);
        _publishReferenceAt(1 ether, plan.closesAt);
        book.settle(plan);
        assertEq(uint256(book.outcomes(book.planId(plan))), uint256(OathBook.Outcome.Forfeited));
        // Forfeited bond is queued for the pool's LPs.
        assertEq(book.pendingPayout(plan.poolId), 1 ether);
    }
}
