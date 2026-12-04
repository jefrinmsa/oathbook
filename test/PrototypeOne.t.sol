// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {PoolManager} from "@uniswap/v4-core/src/PoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {SwapParams, ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolModifyLiquidityTest} from "@uniswap/v4-core/src/test/PoolModifyLiquidityTest.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {OathBook, IPlanResolver} from "../src/OathBook.sol";
import {OathHook} from "../src/OathHook.sol";
import {OathRouter} from "../src/OathRouter.sol";
import {OathHookFactory} from "../src/OathHookFactory.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";

contract TestToken is ERC20 {
    constructor(string memory symbol, address trader) ERC20(symbol, symbol) {
        _mint(msg.sender, 10_000 ether);
        _mint(trader, 100 ether);
    }
}

contract ScopedResolverFixture is IPlanResolver {
    address public immutable writer;
    string private record;
    error Denied();

    constructor(address agent) {
        writer = agent;
    }

    function addr(bytes32) external view returns (address) {
        return writer;
    }

    function text(bytes32, string calldata key) external view returns (string memory) {
        if (keccak256(bytes(key)) == keccak256("oath.plan")) return record;
        return "";
    }

    function setText(string calldata key, string calldata value) external {
        if (msg.sender != writer || keccak256(bytes(key)) != keccak256("oath.plan")) revert Denied();
        record = value;
    }
}

contract PrototypeOneTest is Test {
    address private constant TRADER = address(0xA11CE);
    uint160 private constant LOWER_LIMIT = 4295128740;
    bytes32 private constant NODE = keccak256("treasury");
    PoolManager private manager;
    OathBook private book;
    OathRouter private router;
    PoolSwapTest private ordinary;
    ScopedResolverFixture private resolver;
    TestToken private input;
    TestToken private output;
    PoolKey private key;
    OathBook.Plan private plan;

    function setUp() public {
        if (vm.envOr("OATHBOOK_SEPOLIA_FORK", false)) {
            assertEq(block.chainid, 11155111, "expected Sepolia fork");
            manager = PoolManager(0xE03A1074c86CFeDd5C142C4F04F1a1536e203543);
            assertGt(address(manager).code.length, 0, "missing deployed PoolManager");
        } else {
            manager = new PoolManager(address(this));
        }
        TestToken a = new TestToken("USDC", TRADER);
        TestToken b = new TestToken("WETH", TRADER);
        (input, output) = address(a) < address(b) ? (a, b) : (b, a);
        resolver = new ScopedResolverFixture(TRADER);
        book = new OathBook(input, 1 ether, 1 hours, resolver, NODE);
        router = new OathRouter(manager);
        ordinary = new PoolSwapTest(manager);
        OathHookFactory factory = new OathHookFactory();
        address hook = address(factory.deploy(_hookSalt(factory), manager, book, address(router)));
        book.configureHook(hook);
        key = PoolKey(Currency.wrap(address(input)), Currency.wrap(address(output)), 0x800000, 60, IHooks(hook));
        manager.initialize(key, uint160(1 << 96));
        PoolModifyLiquidityTest lp = new PoolModifyLiquidityTest(manager);
        input.approve(address(lp), type(uint256).max);
        output.approve(address(lp), type(uint256).max);
        lp.modifyLiquidity(key, ModifyLiquidityParams(-600, 600, 1000 ether, 0), "");
        plan = OathBook.Plan(
            TRADER,
            PoolId.unwrap(PoolIdLibrary.toId(key)),
            true,
            10 ether,
            9 ether,
            uint64(block.timestamp + 1 hours),
            uint64(block.timestamp + 2 hours),
            1
        );
        vm.startPrank(TRADER);
        input.approve(address(book), type(uint256).max);
        input.approve(address(router), type(uint256).max);
        input.approve(address(ordinary), type(uint256).max);
        vm.stopPrank();
    }

    function _hookSalt(OathHookFactory factory) private view returns (bytes32) {
        bytes32 initHash = keccak256(abi.encodePacked(type(OathHook).creationCode, abi.encode(manager, book, router)));
        uint160 permissions = Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG;
        for (uint256 i; i < 100_000; ++i) {
            bytes32 salt = bytes32(i);
            uint160 candidate = uint160(uint256(keccak256(abi.encodePacked(hex"ff", factory, salt, initHash))));
            if ((candidate & Hooks.ALL_HOOK_MASK) == permissions) return salt;
        }
        revert("no CREATE2 salt found");
    }

    function testBondedSwapUsesDiscountAndRefundsExactlyOnce() public {
        uint256 initial = input.balanceOf(TRADER);
        uint256 initialOutput = output.balanceOf(TRADER);
        _commit();
        assertEq(input.balanceOf(address(book)), 1 ether);
        assertEq(input.balanceOf(TRADER), initial - 1 ether);
        vm.warp(plan.opensAt);
        uint256 state = vm.snapshotState();
        vm.recordLogs();
        vm.prank(TRADER);
        ordinary.swap(key, SwapParams(true, -10 ether, LOWER_LIMIT), PoolSwapTest.TestSettings(false, false), "");
        assertEq(_swapFee(), 3000);
        uint256 ordinaryOutput = output.balanceOf(TRADER);
        assertTrue(vm.revertToState(state));

        vm.recordLogs();
        vm.prank(TRADER);
        router.swapCommitted(key, plan, LOWER_LIMIT);
        assertEq(_swapFee(), 1500);
        assertGt(output.balanceOf(TRADER), ordinaryOutput);
        assertGe(output.balanceOf(TRADER) - initialOutput, plan.minOutput);
        assertEq(input.balanceOf(TRADER), initial - 11 ether);
        vm.expectRevert(OathBook.NotEligible.selector);
        book.settle(plan);
        vm.warp(plan.closesAt);
        book.settle(plan);
        assertEq(input.balanceOf(TRADER), initial - 10 ether);
        assertEq(input.balanceOf(address(book)), 0);
        vm.expectRevert(OathBook.NotEligible.selector);
        book.settle(plan);
    }

    function testEnforcesRecordAndWriterScope() public {
        vm.expectRevert(ScopedResolverFixture.Denied.selector);
        resolver.setText("oath.plan", "forged");
        vm.prank(TRADER);
        vm.expectRevert(ScopedResolverFixture.Denied.selector);
        resolver.setText("oath.score", "forged");
        vm.prank(TRADER);
        vm.expectRevert(OathBook.InvalidPlan.selector);
        book.commit(plan);
        _commit();
    }

    function testRejectsOtherWalletAndEarlyExecution() public {
        _commit();
        vm.expectRevert(OathRouter.Unauthorized.selector);
        router.swapCommitted(key, plan, LOWER_LIMIT);
        vm.prank(TRADER);
        vm.expectRevert();
        router.swapCommitted(key, plan, LOWER_LIMIT);
    }

    function _commit() private {
        vm.startPrank(TRADER);
        resolver.setText("oath.plan", book.publishedPlan(plan));
        book.commit(plan);
        vm.stopPrank();
    }

    function _swapFee() private returns (uint24 fee) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 signature = keccak256("Swap(bytes32,address,int128,int128,uint160,uint128,int24,uint24)");
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(manager) && logs[i].topics[0] == signature) {
                (,,,,, fee) = abi.decode(logs[i].data, (int128, int128, uint160, uint128, int24, uint24));
                return fee;
            }
        }
        revert("missing PoolManager Swap");
    }
}
