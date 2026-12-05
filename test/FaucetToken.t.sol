// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {FaucetToken} from "../src/FaucetToken.sol";

contract FaucetTokenTest is Test {
    FaucetToken internal token;

    function setUp() public {
        vm.warp(1_000_000);
        token = new FaucetToken("Oath Test USD", "oUSD", 2000 ether);
    }

    function testAnyoneClaimsForAnyAddressOncePerCooldown() public {
        address judge = makeAddr("judge");
        vm.prank(makeAddr("server"));
        token.faucet(judge);
        assertEq(token.balanceOf(judge), 2000 ether);
        vm.expectRevert(abi.encodeWithSelector(FaucetToken.CoolingDown.selector, 1_000_000 + 12 hours));
        token.faucet(judge);
        vm.warp(1_000_000 + 12 hours);
        token.faucet(judge);
        assertEq(token.balanceOf(judge), 4000 ether);
    }

    function testOnlyTheDeployerMints() public {
        token.mint(address(this), 1 ether);
        vm.prank(makeAddr("stranger"));
        vm.expectRevert(FaucetToken.Unauthorized.selector);
        token.mint(address(this), 1 ether);
    }
}
