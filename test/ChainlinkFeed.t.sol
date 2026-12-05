// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {ChainlinkReferenceFeed, AggregatorV3Interface} from "../src/ChainlinkReferenceFeed.sol";
import {OathBook} from "../src/OathBook.sol";
import {OathBookLogic} from "../src/OathBookLogic.sol";
import {IReferenceFeed} from "../src/IReferenceFeed.sol";

/// @dev Chainlink-style aggregator with explicit rounds in phase 1.
contract MockAggregator {
    struct Round {
        int256 answer;
        uint256 updatedAt;
    }

    uint80 internal constant PHASE = uint80(1) << 64;
    Round[] internal rounds;

    function decimals() external pure returns (uint8) {
        return 8;
    }

    function push(int256 answer, uint256 updatedAt) external returns (uint80 roundId) {
        rounds.push(Round(answer, updatedAt));
        return PHASE | uint80(rounds.length);
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        Round memory round = rounds[rounds.length - 1];
        uint80 id = PHASE | uint80(rounds.length);
        return (id, round.answer, round.updatedAt, round.updatedAt, id);
    }

    function getRoundData(uint80 roundId) external view returns (uint80, int256, uint256, uint256, uint80) {
        uint256 index = uint64(roundId);
        if (index == 0 || index > rounds.length) return (roundId, 0, 0, 0, roundId);
        Round memory round = rounds[index - 1];
        return (roundId, round.answer, round.updatedAt, round.updatedAt, roundId);
    }
}

contract ChainlinkFeedTest is Test {
    bytes32 internal constant POOL = keccak256("weth-usd");
    MockAggregator internal aggregator;
    ChainlinkReferenceFeed internal feed;
    uint80 internal r1;
    uint80 internal r2;
    uint80 internal r3;

    function setUp() public {
        vm.warp(1_000_000);
        aggregator = new MockAggregator();
        feed = new ChainlinkReferenceFeed(address(this));
        // token0 = WETH (base), token1 = USD, both 18 decimals. ETH/USD = 2000, then 1900, then 2100.
        feed.configurePool(POOL, AggregatorV3Interface(address(aggregator)), true, 18, 18);
        r1 = aggregator.push(2000e8, 1_000_000 - 3600);
        r2 = aggregator.push(1900e8, 1_000_000 - 100);
        vm.warp(1_000_000 + 3600);
        r3 = aggregator.push(2100e8, 1_000_000 + 3500);
    }

    function testLatestConvertsBothDirections() public view {
        (uint128 sellEth, uint64 at) = feed.latest(POOL, true);
        assertEq(sellEth, 2100e18);
        assertEq(at, 1_000_000 + 3500);
        (uint128 sellUsd,) = feed.latest(POOL, false);
        assertEq(sellUsd, uint256(1e36) / 2100e18);
    }

    function testRecordsTheFirstRoundAtOrAfterTheTime() public {
        uint64 t = 1_000_000;
        // r2 predates t, so it cannot be the price at t.
        vm.expectRevert(ChainlinkReferenceFeed.NotFirstRound.selector);
        feed.record(POOL, t, r2);
        feed.record(POOL, t, r3);
        (uint128 rate, uint64 publishedAt) = feed.quotes(POOL, true, t);
        assertEq(rate, 2100e18);
        assertEq(publishedAt, 1_000_000 + 3500);
        vm.expectRevert(ChainlinkReferenceFeed.AlreadyRecorded.selector);
        feed.record(POOL, t, r3);
    }

    function testALaterRoundCannotBeChosen() public {
        // For t before r2, r3 is not the first round after t: r2 is.
        uint64 t = 1_000_000 - 200;
        vm.expectRevert(ChainlinkReferenceFeed.NotFirstRound.selector);
        feed.record(POOL, t, r3);
        feed.record(POOL, t, r2);
        (uint128 rate,) = feed.quotes(POOL, true, t);
        assertEq(rate, 1900e18);
    }

    function testFutureTimesAndUnknownPoolsAreRejected() public {
        vm.expectRevert(ChainlinkReferenceFeed.InvalidTime.selector);
        feed.record(POOL, uint64(block.timestamp + 1), r3);
        vm.expectRevert(ChainlinkReferenceFeed.UnknownPool.selector);
        feed.record(keccak256("other"), 1_000_000, r3);
        (uint128 rate, uint64 at) = feed.latest(keccak256("other"), true);
        assertEq(rate, 0);
        assertEq(at, 0);
    }

    function testOnlyOwnerConfiguresOnce() public {
        vm.prank(address(0xBEEF));
        vm.expectRevert(ChainlinkReferenceFeed.Unauthorized.selector);
        feed.configurePool(keccak256("x"), AggregatorV3Interface(address(aggregator)), true, 18, 18);
        vm.expectRevert(ChainlinkReferenceFeed.AlreadyConfigured.selector);
        feed.configurePool(POOL, AggregatorV3Interface(address(aggregator)), true, 18, 18);
    }

    function testSettlementReadsTheChainlinkPriceAtWindowClose() public {
        // Sell 1 WETH for at least 2050 USD, window closing at t = 1_000_000.
        OathBook.Plan memory plan =
            OathBook.Plan(address(1), POOL, true, 1 ether, 2050 ether, 1_000_000 - 1800, 1_000_000, 1);
        // No round recorded yet and the grace has not passed: settlement waits.
        vm.expectRevert();
        this.outcomeOf(plan, 0, 0, false);
        feed.record(POOL, 1_000_000, r3);
        // Chainlink at close says 2100 >= 2050: the limit was reachable, so an unfilled plan is forfeited
        // even if the pool's own average was pushed below the limit.
        assertEq(uint8(this.outcomeOf(plan, 0, 1900e18, true)), uint8(OathBook.Outcome.Forfeited));
        // A plan whose limit Chainlink also put out of reach is excused.
        plan.minOutput = 2200 ether;
        plan.nonce = 2;
        assertEq(uint8(this.outcomeOf(plan, 0, 1900e18, true)), uint8(OathBook.Outcome.Excused));
    }

    function outcomeOf(OathBook.Plan calldata plan, uint128 filled, uint256 poolAverage, bool recorded)
        external
        view
        returns (OathBook.Outcome)
    {
        return OathBookLogic.outcome(IReferenceFeed(address(feed)), plan, 2 hours, filled, poolAverage, recorded);
    }
}
