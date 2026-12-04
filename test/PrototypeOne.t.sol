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
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {OathBook, IPlanResolver, IPlanRecords} from "../src/OathBook.sol";
import {OathHook} from "../src/OathHook.sol";
import {PrototypeOneSetup} from "../src/PrototypeOneSetup.sol";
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

    function resolve(bytes calldata, bytes calldata data) external view returns (bytes memory) {
        if (bytes4(data) == IPlanRecords.addr.selector) return abi.encode(writer);
        (, string memory textKey) = abi.decode(data[4:], (bytes32, string));
        return abi.encode(keccak256(bytes(textKey)) == keccak256("oath.plan") ? record : "");
    }

    function setText(string calldata key, string calldata value) external {
        if (msg.sender != writer || keccak256(bytes(key)) != keccak256("oath.plan")) revert Denied();
        record = value;
    }
}

interface ILiveResolver {
    function setText(bytes calldata name, string calldata key, string calldata value) external;
}

contract PrototypeOneTest is Test {
    address internal trader;
    bool private liveEns;
    uint160 internal constant LOWER_LIMIT = 4295128740;
    bytes32 private constant NODE = keccak256("treasury");
    address private constant SEPOLIA_AGENT = 0x598Cf78919B91D8A9A67E67206AC430769190EE9;
    address private constant SEPOLIA_RESOLVER = 0xb86F09eb0B40A48A7b84F2637baf9c5aEE0484d7;
    bytes private constant DNS_NAME = hex"0f6f617468626f6f6b2d6167656e74730365746800";
    PoolManager internal manager;
    OathBook internal book;
    OathRouter internal router;
    PoolSwapTest internal ordinary;
    ScopedResolverFixture private resolver;
    TestToken internal input;
    TestToken internal output;
    PoolKey internal key;
    OathBook.Plan internal plan;

    function setUp() public {
        if (vm.envOr("OATHBOOK_SEPOLIA_FORK", false)) {
            assertEq(block.chainid, 11155111, "expected Sepolia fork");
            manager = PoolManager(0xE03A1074c86CFeDd5C142C4F04F1a1536e203543);
            assertGt(address(manager).code.length, 0, "missing deployed PoolManager");
        } else {
            manager = new PoolManager(address(this));
        }
        liveEns = vm.envOr("OATHBOOK_LIVE_ENS_FORK", false);
        trader = liveEns ? SEPOLIA_AGENT : address(0xA11CE);
        IPlanResolver planResolver;
        bytes32 node = NODE;
        if (liveEns) {
            assertEq(block.chainid, 11155111, "expected Sepolia for live ENS");
            node = keccak256(
                abi.encodePacked(
                    keccak256(abi.encodePacked(bytes32(0), keccak256("eth"))), keccak256("oathbook-agents")
                )
            );
            planResolver = IPlanResolver(SEPOLIA_RESOLVER);
            assertEq(
                abi.decode(planResolver.resolve(DNS_NAME, abi.encodeCall(IPlanRecords.addr, (node))), (address)),
                trader,
                "ENS address mismatch"
            );
        } else {
            resolver = new ScopedResolverFixture(trader);
            planResolver = resolver;
        }
        PrototypeOneSetup setup = new PrototypeOneSetup(manager, planResolver, node, DNS_NAME, trader, 1 hours);
        input = TestToken(address(setup.token0()));
        output = TestToken(address(setup.token1()));
        book = setup.book();
        router = setup.router();
        ordinary = new PoolSwapTest(manager);
        setup.initialize(_hookSalt(setup.factory()));
        key = PoolKey(Currency.wrap(address(input)), Currency.wrap(address(output)), 0x800000, 60, IHooks(setup.hook()));
        plan = OathBook.Plan(
            trader,
            PoolId.unwrap(PoolIdLibrary.toId(key)),
            true,
            10 ether,
            9 ether,
            uint64(block.timestamp + 1 hours),
            uint64(block.timestamp + 2 hours),
            1
        );
        vm.startPrank(trader);
        book.bondToken().approve(address(book), type(uint256).max);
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
        uint256 initial = input.balanceOf(trader);
        uint256 bondFromInput = address(book.bondToken()) == address(input) ? 1 ether : 0;
        _commit();
        uint256 initialOutput = output.balanceOf(trader);
        assertEq(book.bondToken().balanceOf(address(book)), 1 ether);
        assertEq(input.balanceOf(trader), initial - bondFromInput);
        vm.warp(plan.opensAt);
        uint256 state = vm.snapshotState();
        vm.recordLogs();
        vm.prank(trader);
        ordinary.swap(key, SwapParams(true, -10 ether, LOWER_LIMIT), PoolSwapTest.TestSettings(false, false), "");
        assertEq(_swapFee(), 3000);
        uint256 ordinaryOutput = output.balanceOf(trader);
        assertTrue(vm.revertToState(state));

        vm.recordLogs();
        vm.prank(trader);
        router.swapCommitted(key, plan, LOWER_LIMIT);
        assertEq(_swapFee(), 1500);
        assertGt(output.balanceOf(trader), ordinaryOutput);
        assertGe(output.balanceOf(trader) - initialOutput, plan.minOutput);
        assertEq(input.balanceOf(trader), initial - 10 ether - bondFromInput);
        vm.expectRevert(OathBook.NotEligible.selector);
        book.settle(plan);
        vm.warp(plan.closesAt);
        book.settle(plan);
        assertEq(input.balanceOf(trader), initial - 10 ether);
        assertEq(book.bondToken().balanceOf(address(book)), 0);
        assertEq(uint256(book.outcomes(book.planId(plan))), uint256(OathBook.Outcome.Filled));
        (uint256 fulfilled, uint256 excused, uint256 missed, uint256 unverifiable) = book.history(trader);
        assertEq(fulfilled, 1);
        assertEq(excused + missed + unverifiable, 0);
        vm.expectRevert(OathBook.NotEligible.selector);
        book.settle(plan);
    }

    function testEnforcesRecordAndWriterScope() public {
        vm.expectRevert();
        _setText("oath.plan", "forged");
        vm.prank(trader);
        vm.expectRevert();
        _setText("oath.score", "forged");
        vm.prank(trader);
        vm.expectRevert(OathBook.InvalidPlan.selector);
        book.commit(plan);
        _commit();
    }

    function testRejectsOtherWalletAndEarlyExecution() public {
        _commit();
        vm.expectRevert(OathRouter.Unauthorized.selector);
        router.swapCommitted(key, plan, LOWER_LIMIT);
        vm.prank(trader);
        vm.expectRevert();
        router.swapCommitted(key, plan, LOWER_LIMIT);
    }

    function _commit() internal {
        vm.startPrank(trader);
        _setText("oath.plan", book.publishedPlan(plan));
        book.commit(plan);
        vm.stopPrank();
    }

    function _setText(string memory textKey, string memory value) internal {
        if (liveEns) {
            ILiveResolver(SEPOLIA_RESOLVER).setText(DNS_NAME, textKey, value);
        } else {
            resolver.setText(textKey, value);
        }
    }

    function _swapFee() internal returns (uint24 fee) {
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
