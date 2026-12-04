// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {OathBook, IOathScore} from "../src/OathBook.sol";
import {OathScore} from "../src/OathScore.sol";
import {OathScoreSync} from "../src/OathScoreSync.sol";
import {OathHook} from "../src/OathHook.sol";
import {Vm} from "forge-std/Vm.sol";
import {OathbookCase} from "./OathbookCase.sol";

/// @notice Phase 3: outcomes, markouts, tiers, ENS write-back and the cheater drills on a real pool.
/// Invariants 3, 9, 10 and 11.
contract ScoreAndCheatersTest is OathbookCase {
    uint64 internal constant MARKOUT_DELAY = 10 minutes;
    OathScore internal score;
    uint256 private nonce = 100;

    function _score() internal override returns (IOathScore) {
        score = new OathScore(
            book,
            OathScore.Params({
                t1Kept: 3,
                t2Kept: 10,
                t1Value: 5 ether,
                t2Value: 50 ether,
                maxMarkoutBps: 30,
                markoutDelay: MARKOUT_DELAY,
                markoutGrace: 15 minutes,
                baseCap: 50 ether
            })
        );
        return score;
    }

    /// @dev One honest bonded trade, settled, with its markout measured against `markoutRate`
    ///      expressed relative to the agent's own fill price (10_000 = same as the fill).
    function _keptTrade(uint256 markoutVsFillBps) internal returns (bytes32 id, uint24 fee) {
        OathBook.Plan memory p = _newPlan(2 ether, 1.6 ether, ++nonce);
        id = _commitPlan(p);
        vm.warp(p.opensAt);
        _publishReference(uint128(_poolRate()));
        fee = _agentSwap(p, true, p.input);
        vm.warp(p.closesAt);
        book.settle(p);
        (,,,,, uint256 vwap,,) = score.pendingMarkouts(id);
        uint64 observeAt = p.closesAt + MARKOUT_DELAY;
        vm.warp(observeAt);
        _publishReferenceAt(uint128(vwap * markoutVsFillBps / 10_000), observeAt);
        vm.recordLogs();
        score.recordMarkout(id);
        // The pool follows the outside price again before the next plan.
        _publishReference(uint128(_poolRate()));
    }

    function testThreeKeptTradesEarnTierOneAndACheaperFee() public {
        (, uint24 first) = _keptTrade(10_050);
        assertEq(first, 3000, "T0 pays the normal fee: announcing alone never saves");
        _keptTrade(10_050);
        _keptTrade(10_050);
        assertEq(score.tier(trader), 1);
        (, uint24 fourth) = _keptTrade(10_050);
        assertEq(fourth, 1500);
        (uint32 kept,,,, int64 points,,,) = score.records(score.nodeOf(trader));
        assertEq(kept, 4);
        assertEq(points, 4);
    }

    /// Cheater 3, the informed agent: keeps every promise, but its fills predict the price.
    /// Invariant 10: a rolling markout over mMax never holds T1 or T2.
    function testInformedAgentLosesItsTier() public {
        _keptTrade(10_050);
        _keptTrade(10_050);
        _keptTrade(10_050);
        assertEq(score.tier(trader), 1);
        (bytes32 node,) = book.traderName(trader);
        // The reference later sits 10% below the agent's fills: positive markout, informed flow.
        _keptTrade(9_000);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool toxic;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(score) && logs[i].topics[0] == OathScore.ToxicFlow.selector) {
                assertEq(logs[i].topics[1], node);
                toxic = true;
            }
        }
        assertTrue(toxic, "ToxicFlow emitted");
        assertGt(score.rollingMarkout(trader), 30);
        assertEq(score.tier(trader), 0);
        // The bond was never taken for it: only pricing changed.
        (,, uint32 forfeited,,,,,) = score.records(score.nodeOf(trader));
        assertEq(forfeited, 0);
    }

    /// Cheater 2, the pool pusher: pushes the pool past its own limit to fake an excuse.
    /// Invariant 3: pushing the pool alone never produces an excuse while R is fresh.
    function testPoolPusherForfeitsAndLpsArePaid() public {
        _commit();
        vm.warp(plan.opensAt);
        _publishReference(1 ether);
        OathHook(book.hook()).checkpoint(plan);
        // The agent's accomplice dumps token0, pushing the pool far below the 0.9 limit, for the whole window.
        _publicSwap(copycat, true, 60 ether);
        assertLt(_poolRate(), 0.9 ether);
        vm.warp(plan.closesAt);
        OathHook(book.hook()).checkpoint(plan);
        // The outside world did not move.
        _publishReferenceAt(1 ether, plan.closesAt);
        book.settle(plan);
        assertEq(uint256(book.outcomes(book.planId(plan))), uint256(OathBook.Outcome.Forfeited));
        (,, uint32 forfeited,, int64 points,,,) = score.records(score.nodeOf(trader));
        assertEq(forfeited, 1);
        assertEq(points, -2);
        // Bond plus the check-in fee (no liquidity was in range to take the fee earlier).
        assertEq(book.pendingPayout(plan.poolId), 1 ether + 0.002 ether);
        // The forfeit drips to LPs on the next swap.
        vm.roll(block.number + 1);
        _publicSwap(copycat, false, 1 ether);
        assertEq(book.pendingPayout(plan.poolId), 0);
    }

    function testRealMarketMoveIsExcused() public {
        _commit();
        vm.warp(plan.opensAt);
        // Both the outside price and the pool move past the limit.
        _publishReference(0.85 ether);
        OathHook(book.hook()).checkpoint(plan);
        _publicSwap(copycat, true, 60 ether);
        vm.warp(plan.closesAt);
        OathHook(book.hook()).checkpoint(plan);
        _publishReferenceAt(0.85 ether, plan.closesAt);
        book.settle(plan);
        assertEq(uint256(book.outcomes(book.planId(plan))), uint256(OathBook.Outcome.Excused));
        (, uint32 excused,,, int64 points,,,) = score.records(score.nodeOf(trader));
        assertEq(excused, 1);
        assertEq(points, 0);
    }

    /// The markout price is fixed at tObs: early calls wait, a late quote does not count.
    function testMarkoutUsesOnlyTheQuoteAtTheFixedTime() public {
        OathBook.Plan memory p = _newPlan(2 ether, 1.6 ether, 300);
        bytes32 id = _commitPlan(p);
        vm.warp(p.opensAt);
        _publishReference(uint128(_poolRate()));
        _agentSwap(p, true, p.input);
        vm.warp(p.closesAt);
        book.settle(p);
        uint64 observeAt = p.closesAt + MARKOUT_DELAY;
        vm.expectRevert(abi.encodeWithSelector(OathScore.MarkoutPending.selector, observeAt));
        score.recordMarkout(id);
        // A quote at another time cannot be used.
        vm.warp(observeAt + 1);
        _publishReferenceAt(0.5 ether, observeAt + 1);
        vm.expectRevert(abi.encodeWithSelector(OathScore.MarkoutPending.selector, observeAt));
        score.recordMarkout(id);
        // No quote by tObs + grace: the markout is not counted.
        vm.warp(observeAt + 15 minutes + 1);
        assertEq(score.recordMarkout(id), 0);
        assertEq(score.rollingMarkout(trader), 0);
        vm.expectRevert(OathScore.NoMarkout.selector);
        score.recordMarkout(id);
    }

    /// Invariant 11: no announcement exceeds its tier cap.
    function testSizeAboveTierCapIsRejected() public {
        OathBook.Plan memory big = _newPlan(60 ether, 50 ether, 400);
        vm.startPrank(trader);
        _setText("oath.plan", book.publishedPlan(big));
        vm.expectRevert(OathBook.OverTier.selector);
        book.commit(big);
        vm.stopPrank();
    }

    /// Invariant 9: settle never touches ENS; syncToENS is a separate call that needs its own grant.
    function testScoreSyncsToEnsOnlyThroughItsOwnGrant() public {
        _keptTrade(10_050);
        _keptTrade(10_050);
        _keptTrade(10_050);
        OathScoreSync sync = new OathScoreSync(score);
        vm.expectRevert();
        sync.syncToENS(trader);
        resolver.grantSetter("oath.score", address(sync));
        resolver.grantSetter("oath.tier", address(sync));
        resolver.grantSetter("oath.markout", address(sync));
        sync.syncToENS(trader);
        assertEq(resolver.text("oath.score"), "3");
        assertEq(resolver.text("oath.tier"), "T1");
        assertEq(resolver.text("oath.markout"), vm.toString(score.rollingMarkout(trader)));
        // The agent still cannot write its own score.
        vm.prank(trader);
        vm.expectRevert();
        resolver.setText("oath.score", "99");
        // And the sync contract cannot write the plan.
        vm.prank(address(sync));
        vm.expectRevert();
        resolver.setText("oath.plan", "forged");
    }

    function testOnlyTheBookRecordsOutcomes() public {
        vm.expectRevert(OathScore.Unauthorized.selector);
        score.recordOutcome(plan, bytes32(0), OathBook.Outcome.Filled, 1, 1, 1);
    }
}
