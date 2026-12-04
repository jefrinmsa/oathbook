// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {OathBook} from "../src/OathBook.sol";
import {ScriptedReferenceFeed} from "../src/ScriptedReferenceFeed.sol";
import {ScopedResolverFixture, TestToken} from "./PrototypeOne.t.sol";

/// @dev Stands in for the hook's pool price reader.
contract PoolPriceFixture {
    uint256 public rate = 1 ether;

    function setRate(uint256 next) external {
        rate = next;
    }

    function poolRate(bytes32, bool) external view returns (uint256) {
        return rate;
    }
}

contract MissedTradeTest is Test {
    address private constant TRADER = address(0xA11CE);
    address private constant RECIPIENT = address(0xB0B);
    address private constant PUBLISHER = address(0xFEED);
    uint64 private constant GRACE = 15 minutes;
    bytes32 private constant POOL = keccak256("prototype pool");
    TestToken private token;
    OathBook private book;
    ScriptedReferenceFeed private feed;
    ScopedResolverFixture private resolver;
    OathBook.Plan private plan;
    bytes32 private id;
    PoolPriceFixture private pool;
    uint256 private constant FEE = 10 ether * 2 / 10_000;
    uint256 private initialBalance;

    function setUp() public {
        token = new TestToken("Test USD", TRADER);
        resolver = new ScopedResolverFixture(TRADER);
        book = new OathBook(token, 1 ether, 1 hours, resolver, bytes32(uint256(1)), hex"017800");
        feed = new ScriptedReferenceFeed(PUBLISHER);
        book.configureSettlement(feed, RECIPIENT, GRACE);
        pool = new PoolPriceFixture();
        book.configureHook(address(pool));
        book.configurePool(POOL, true);
        _publish(1 ether, uint64(block.timestamp), true);
        initialBalance = token.balanceOf(TRADER);
        plan = OathBook.Plan(
            TRADER,
            POOL,
            true,
            10 ether,
            9 ether,
            uint64(block.timestamp + 1 hours),
            uint64(block.timestamp + 2 hours),
            1
        );
        vm.startPrank(TRADER);
        resolver.setText("oath.plan", book.publishedPlan(plan));
        token.approve(address(book), 1 ether + FEE);
        id = book.commit(plan);
        vm.stopPrank();
        initialBalance -= FEE;
        assertEq(token.balanceOf(TRADER), initialBalance - 1 ether);
        assertEq(token.balanceOf(address(book)), 1 ether + FEE);
        assertEq(book.pendingPayout(POOL), FEE);
    }

    function testExcusedSkipReturnsBondAndRecordsExcuse() public {
        _observePool(0.85 ether);
        vm.warp(plan.closesAt);
        _publish(0.89 ether, plan.closesAt, true);
        book.settle(plan);
        _assertOutcome(OathBook.Outcome.Excused, 1, 0, 0, true);
    }

    function testUnexcusedMissAtExactMinimumForfeitsBondOnce() public {
        vm.warp(plan.closesAt);
        _publish(0.9 ether, plan.closesAt, true);
        book.settle(plan);
        _assertOutcome(OathBook.Outcome.Forfeited, 0, 1, 0, false);
    }

    function testMissingDataWaitsThenRefundsWithoutCredit() public {
        vm.warp(plan.closesAt - 1);
        vm.expectRevert(OathBook.NotEligible.selector);
        book.settle(plan);
        vm.warp(plan.closesAt);
        _publish(1 ether, plan.closesAt - 1, true);
        _publish(1 ether, plan.closesAt, false);
        uint256 deadline = uint256(plan.closesAt) + GRACE;
        vm.warp(deadline);
        vm.expectRevert(abi.encodeWithSelector(OathBook.ReferencePending.selector, deadline));
        book.settle(plan);
        assertEq(token.balanceOf(address(book)), 1 ether + FEE);
        assertEq(uint256(book.outcomes(id)), uint256(OathBook.Outcome.Pending));
        vm.warp(deadline + 1);
        book.settle(plan);
        _assertOutcome(OathBook.Outcome.NeutralRefund, 0, 0, 1, true);
    }

    function testLateExactQuoteCannotChangeNeutralRefund() public {
        vm.warp(uint256(plan.closesAt) + GRACE + 1);
        _publish(1 ether, plan.closesAt, true);
        book.settle(plan);
        _assertOutcome(OathBook.Outcome.NeutralRefund, 0, 0, 1, true);
    }

    function testQuoteExactlyAtDeadlineCanSettleLater() public {
        vm.warp(uint256(plan.closesAt) + GRACE);
        _publish(1 ether, plan.closesAt, true);
        vm.warp(block.timestamp + 1 hours);
        book.settle(plan);
        _assertOutcome(OathBook.Outcome.Forfeited, 0, 1, 0, false);
    }

    function testPoolPushAloneNeverExcuses() public {
        // The pool was pushed past the limit, but the outside reference stayed put: forfeit.
        _observePool(0.5 ether);
        vm.warp(plan.closesAt);
        _publish(1 ether, plan.closesAt, true);
        book.settle(plan);
        _assertOutcome(OathBook.Outcome.Forfeited, 0, 1, 0, false);
    }

    function testReferenceMoveWithoutPoolEvidenceIsNotExcused() public {
        // The outside reference moved past the limit but the pool stayed tradable at the limit.
        _observePool(0.95 ether);
        vm.warp(plan.closesAt);
        _publish(0.8 ether, plan.closesAt, true);
        book.settle(plan);
        _assertOutcome(OathBook.Outcome.Forfeited, 0, 1, 0, false);
    }

    function testObservationsOnlyInsideTheWindow() public {
        vm.expectRevert(OathBook.NotEligible.selector);
        book.observe(plan);
        vm.warp(plan.closesAt);
        vm.expectRevert(OathBook.NotEligible.selector);
        book.observe(plan);
    }

    function testFuzzQuoteBoundary(uint128 rate) public {
        vm.assume(rate != 0);
        _observePool(0.85 ether);
        vm.warp(plan.closesAt + 1);
        _publish(rate, plan.closesAt, true);
        book.settle(plan);
        if (rate < 0.9 ether) _assertOutcome(OathBook.Outcome.Excused, 1, 0, 0, true);
        else _assertOutcome(OathBook.Outcome.Forfeited, 0, 1, 0, false);
    }

    function testPublisherCannotSetFutureOrReplaceQuote() public {
        vm.expectRevert(ScriptedReferenceFeed.Unauthorized.selector);
        feed.publish(POOL, true, uint64(block.timestamp), 1 ether);
        vm.startPrank(PUBLISHER);
        vm.expectRevert(ScriptedReferenceFeed.InvalidQuote.selector);
        feed.publish(POOL, true, plan.closesAt, 1 ether);
        vm.warp(plan.closesAt);
        feed.publish(POOL, true, plan.closesAt, 1 ether);
        vm.expectRevert(ScriptedReferenceFeed.InvalidQuote.selector);
        feed.publish(POOL, true, plan.closesAt, 0.8 ether);
        vm.stopPrank();
    }

    function _observePool(uint256 rate) private {
        vm.warp(plan.opensAt);
        pool.setRate(rate);
        book.observe(plan);
    }

    function _publish(uint128 rate, uint64 observedAt, bool direction) private {
        vm.prank(PUBLISHER);
        feed.publish(POOL, direction, observedAt, rate);
    }

    function _assertOutcome(OathBook.Outcome expected, uint256 excused, uint256 missed, uint256 unknown, bool refund)
        private
    {
        assertEq(uint256(book.outcomes(id)), uint256(expected));
        (uint128 bond, bool filled, bool refunded,,,,,,,) = book.commitments(id);
        assertEq(bond, 1 ether);
        assertFalse(filled);
        assertEq(refunded, refund);
        (uint256 fulfilled, uint256 actualExcused, uint256 actualMissed, uint256 actualUnknown) = book.history(TRADER);
        assertEq(fulfilled, 0);
        assertEq(actualExcused, excused);
        assertEq(actualMissed, missed);
        assertEq(actualUnknown, unknown);
        assertEq(token.balanceOf(TRADER), initialBalance - (refund ? 0 : 1 ether));
        // A forfeited bond is queued for the pool's liquidity providers, with the check-in fee.
        assertEq(book.pendingPayout(POOL), FEE + (refund ? 0 : 1 ether));
        assertEq(token.balanceOf(address(book)), book.pendingPayout(POOL));
        vm.expectRevert(OathBook.NotEligible.selector);
        book.settle(plan);
        assertEq(token.balanceOf(TRADER), initialBalance - (refund ? 0 : 1 ether));
        // The keeper fallback can release the queued payout.
        vm.prank(RECIPIENT);
        book.releasePayout(POOL, type(uint256).max);
        assertEq(token.balanceOf(RECIPIENT), FEE + (refund ? 0 : 1 ether));
    }
}
