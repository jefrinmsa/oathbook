// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolModifyLiquidityTest} from "@uniswap/v4-core/src/test/PoolModifyLiquidityTest.sol";
import {OathBook, IPlanResolver, IOathScore} from "./OathBook.sol";
import {ScriptedReferenceFeed} from "./ScriptedReferenceFeed.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {OathHookFactory} from "./OathHookFactory.sol";
import {OathRouter} from "./OathRouter.sol";

contract PrototypeToken is ERC20 {
    constructor(string memory symbol, address agent) ERC20(symbol, symbol) {
        _mint(msg.sender, 10_000 ether);
        _mint(agent, 100 ether);
    }
}

/// @notice Sepolia demo deployment helper. It holds the demo liquidity position.
contract PrototypeOneSetup {
    error Unauthorized();

    address public immutable deployer;
    IPoolManager public immutable manager;
    OathBook public immutable book;
    OathRouter public immutable router;
    OathHookFactory public immutable factory;
    PoolModifyLiquidityTest public immutable liquidityRouter;
    PrototypeToken public immutable token0;
    PrototypeToken public immutable token1;
    address public hook;

    constructor(
        IPoolManager manager_,
        IPlanResolver resolver,
        bytes32 node,
        bytes memory dnsName,
        address agent,
        uint64 notice
    ) {
        if (agent == address(0) || address(manager_).code.length == 0) revert Unauthorized();
        deployer = msg.sender;
        manager = manager_;
        PrototypeToken a = new PrototypeToken("OathTestUSD", agent);
        PrototypeToken b = new PrototypeToken("OathTestWETH", agent);
        (token0, token1) = address(a) < address(b) ? (a, b) : (b, a);
        book = new OathBook(a, 1 ether, notice, resolver, node, dnsName);
        router = new OathRouter(manager_);
        factory = new OathHookFactory();
        liquidityRouter = new PoolModifyLiquidityTest(manager_);
    }

    /// @notice Connects the reference feed, LP-payout keeper and (optionally) the score contract.
    function configure(ScriptedReferenceFeed feed, address keeper, uint64 grace, IOathScore score) external {
        if (msg.sender != deployer) revert Unauthorized();
        book.configureSettlement(feed, keeper, grace);
        if (address(score) != address(0)) book.configureScore(score);
    }

    function configureRules(OathBook.Rules calldata rules) external {
        if (msg.sender != deployer) revert Unauthorized();
        book.configureRules(rules);
    }

    function registerTrader(address trader, bytes32 node, bytes calldata dnsName) external {
        if (msg.sender != deployer) revert Unauthorized();
        book.registerTrader(trader, node, dnsName);
    }

    function initialize(bytes32 salt) external {
        if (msg.sender != deployer || hook != address(0)) revert Unauthorized();
        hook = address(factory.deploy(salt, manager, book, address(router)));
        book.configureHook(hook);
        PoolKey memory key =
            PoolKey(Currency.wrap(address(token0)), Currency.wrap(address(token1)), 0x800000, 60, IHooks(hook));
        manager.initialize(key, uint160(1 << 96));
        book.configurePool(PoolId.unwrap(PoolIdLibrary.toId(key)), address(token0) == address(book.bondToken()));
        token0.approve(address(liquidityRouter), type(uint256).max);
        token1.approve(address(liquidityRouter), type(uint256).max);
        liquidityRouter.modifyLiquidity(key, ModifyLiquidityParams(-600, 600, 1000 ether, 0), "");
    }
}
