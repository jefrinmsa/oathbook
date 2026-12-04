// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {OathBook, IPlanResolver, IPlanRecords} from "../src/OathBook.sol";
import {JudgePlanPublisher, IJudgePlanResolver} from "../src/JudgePlanPublisher.sol";
import {ScriptedReferenceFeed} from "../src/ScriptedReferenceFeed.sol";

contract JudgePublisherResolverFixture is IJudgePlanResolver {
    string public value;
    bytes public name;
    string public key;

    function setText(bytes calldata name_, string calldata key_, string calldata value_) external {
        name = name_;
        key = key_;
        value = value_;
    }
}

contract TraderRecords is IPlanResolver {
    mapping(bytes32 => address) public wallets;
    mapping(bytes32 => string) private records;

    function setWallet(bytes32 node, address wallet) external {
        wallets[node] = wallet;
    }

    function publish(bytes32 node, string calldata value) external {
        require(msg.sender == wallets[node]);
        records[node] = value;
    }

    function resolve(bytes calldata, bytes calldata data) external view returns (bytes memory) {
        if (bytes4(data) == IPlanRecords.addr.selector) return abi.encode(wallets[abi.decode(data[4:], (bytes32))]);
        (bytes32 node,) = abi.decode(data[4:], (bytes32, string));
        return abi.encode(records[node]);
    }
}

contract BondTokenFixture is ERC20 {
    constructor(address alice, address bob) ERC20("Test USD", "TUSD") {
        _mint(alice, 10 ether);
        _mint(bob, 10 ether);
    }
}

contract MultiTraderTest is Test {
    /// @dev This test acts as the hook; it records no window averages.
    function windowAverage(bytes32, bool) external pure returns (uint256, bool) {
        return (0, false);
    }

    function testPublisherTakesOnlyTheJudgePlanAndUsesItsFixedNameAndKey() public {
        JudgePublisherResolverFixture resolver = new JudgePublisherResolverFixture();
        address judge = makeAddr("judge");
        bytes memory name = hex"056a7564676500";
        JudgePlanPublisher publisher = new JudgePlanPublisher(resolver, judge, name);
        vm.expectRevert(JudgePlanPublisher.Unauthorized.selector);
        publisher.publish("not the judge");
        vm.prank(judge);
        publisher.publish("judge plan");
        assertEq(resolver.name(), name);
        assertEq(resolver.key(), "oath.plan");
        assertEq(resolver.value(), "judge plan");
    }

    function testTwoWalletsCommitAndEachReceivesItsOwnBond() public {
        address alice = makeAddr("alice");
        address bob = makeAddr("bob");
        bytes32 aliceNode = keccak256("alice");
        bytes32 bobNode = keccak256("bob");
        TraderRecords records = new TraderRecords();
        BondTokenFixture token = new BondTokenFixture(alice, bob);
        OathBook book = new OathBook(token, 1 ether, 60, records, aliceNode, hex"05616c69636500");
        book.configureHook(address(this));
        ScriptedReferenceFeed feed = new ScriptedReferenceFeed(address(this));
        book.configureSettlement(feed, address(this), 15 minutes);
        book.configurePool(keccak256("pool"), true);
        feed.publish(keccak256("pool"), true, uint64(vm.getBlockTimestamp()), 1 ether);
        uint256 fee = 5 ether * 2 / 10_000;
        records.setWallet(aliceNode, alice);
        records.setWallet(bobNode, bob);

        OathBook.Plan memory first = OathBook.Plan(
            alice, keccak256("pool"), true, 5 ether, 4 ether, uint64(vm.getBlockTimestamp() + 60),
            uint64(vm.getBlockTimestamp() + 120), 1
        );
        OathBook.Plan memory second = OathBook.Plan(
            bob, first.poolId, first.zeroForOne, first.input, first.minOutput, first.opensAt, first.closesAt, first.nonce
        );
        vm.prank(alice);
        vm.expectRevert(OathBook.Unauthorized.selector);
        book.registerTrader(bob, bobNode, hex"03626f6200");
        book.registerTrader(bob, bobNode, hex"03626f6200");

        vm.startPrank(alice);
        records.publish(aliceNode, book.publishedPlan(first));
        token.approve(address(book), 1 ether + fee);
        bytes32 firstId = book.commit(first);
        vm.stopPrank();
        vm.startPrank(bob);
        vm.expectRevert(OathBook.NotAnnounced.selector);
        book.commit(second);
        records.publish(bobNode, book.publishedPlan(second));
        token.approve(address(book), 1 ether + fee);
        bytes32 secondId = book.commit(second);
        vm.stopPrank();
        assertNotEq(firstId, secondId);
        assertEq(token.balanceOf(address(book)), 2 ether + 2 * fee);
        vm.warp(first.opensAt);
        book.recordFill(first, 5 ether, 4 ether);
        book.recordFill(second, 5 ether, 4 ether);
        vm.warp(first.closesAt);
        book.settle(first);
        assertEq(token.balanceOf(alice), 10 ether - fee);
        assertEq(token.balanceOf(bob), 9 ether - fee);
        book.settle(second);
        assertEq(token.balanceOf(bob), 10 ether - fee);
        assertEq(token.balanceOf(address(book)), 2 * fee);
        assertEq(book.pendingPayout(keccak256("pool")), 2 * fee);
    }
}
