// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {OathBook} from "../src/OathBook.sol";
import {OathHook} from "../src/OathHook.sol";
import {OathbookCase} from "./OathbookCase.sol";

/// @notice Fuzzed versions of report invariants 3, 5, 8 and 14.
contract InvariantsTest is OathbookCase {
    /// Invariant 3: however hard the pool is pushed, a missed promise is never excused while R stays put.
    function testFuzzPoolPushNeverExcuses(uint256 push, uint256 pushAt) public {
        push = bound(push, 1 ether, 200 ether);
        _commit();
        vm.warp(plan.opensAt);
        _publishReference(1 ether);
        OathHook(book.hook()).checkpoint(plan);
        vm.warp(plan.opensAt + bound(pushAt, 0, plan.closesAt - plan.opensAt - 1));
        _publicSwap(copycat, true, push);
        vm.warp(plan.closesAt);
        OathHook(book.hook()).checkpoint(plan);
        _publishReferenceAt(1 ether, plan.closesAt);
        book.settle(plan);
        assertEq(uint256(book.outcomes(book.planId(plan))), uint256(OathBook.Outcome.Forfeited));
    }

    /// Invariant 5: splitting a same-direction copy into slices in one block never escapes the front-run fee
    /// once the combined size passes 25% of the remaining announced size.
    function testFuzzSplitCopyIsCountedTogether(uint8 slices, uint256 total) public {
        slices = uint8(bound(slices, 2, 8));
        total = bound(total, 2.6 ether, 9 ether); // over 25% of the 10 announced
        _commit();
        vm.warp(plan.opensAt);
        _publishReference(1 ether);
        uint256 each = total / slices;
        uint256 combined;
        bool charged;
        for (uint256 i; i < slices; ++i) {
            combined += each;
            uint24 fee = _publicSwap(copycat, true, each);
            if (combined * 10_000 > 10 ether * 2500) {
                assertEq(fee, 6000, "slice past the threshold pays the front-run fee");
                charged = true;
            }
        }
        assertTrue(charged || combined * 10_000 <= 10 ether * 2500);
    }

    /// Invariant 8: total donated never exceeds forfeits plus check-in fees, over any sequence.
    function testFuzzDonationsNeverExceedWhatWasQueued(uint8 rounds, uint256 seed) public {
        rounds = uint8(bound(rounds, 1, 4));
        for (uint256 r; r < rounds; ++r) {
            OathBook.Plan memory p = _newPlan(2 ether, 1.6 ether, 1000 + r);
            _commitPlan(p);
            vm.warp(p.closesAt);
            _publishReferenceAt(1 ether, p.closesAt);
            book.settle(p);
            uint256 swaps = uint256(keccak256(abi.encode(seed, r))) % 3;
            for (uint256 i; i < swaps; ++i) {
                vm.roll(block.number + 1);
                _publicSwap(copycat, i % 2 == 0, 0.5 ether);
            }
            assertLe(_hook().totalDonated(), book.totalPayoutsQueued());
            assertEq(book.pendingPayout(plan.poolId) + _hook().totalDonated(), book.totalPayoutsQueued());
            vm.warp(vm.getBlockTimestamp() + 1 hours);
        }
    }

    /// Invariant 14: a pending payout never makes a swap revert, wherever the price ends up.
    function testFuzzPendingPayoutNeverRevertsASwap(uint256 amount, bool zeroForOne) public {
        amount = bound(amount, 0.001 ether, 500 ether);
        _commit();
        assertGt(book.pendingPayout(plan.poolId), 0);
        _publicSwap(copycat, zeroForOne, amount);
        vm.roll(block.number + 1);
        _publicSwap(copycat, !zeroForOne, amount / 2 + 1);
        assertLe(_hook().totalDonated(), book.totalPayoutsQueued());
    }
}
