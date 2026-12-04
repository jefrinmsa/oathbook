// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {OathBook, IPlanRecords} from "./OathBook.sol";

/// @notice Owner-funded demo LP using two fixed ranges around the observed tick.
contract ReactiveLiquidity is IUnlockCallback {
    using SafeERC20 for IERC20;

    error Unauthorized();
    error InvalidPosition();
    error InvalidAnnouncement();

    IPoolManager public immutable manager;
    OathBook public immutable book;
    address public immutable owner;
    PoolKey private poolKey;
    uint128 public liquidity;
    int24 public lower;
    int24 public upper;
    mapping(bytes32 => bool) public prepared;
    event Prepared(bytes32 indexed commitment, int24 lower, int24 upper, uint128 liquidity);

    constructor(IPoolManager manager_, OathBook book_, PoolKey memory key) {
        if (Currency.unwrap(key.currency0) == address(0) || key.tickSpacing != 60 || address(key.hooks) != book_.hook())
        {
            revert InvalidPosition();
        }
        manager = manager_;
        book = book_;
        owner = msg.sender;
        poolKey = key;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    function seed(uint128 amount) external onlyOwner {
        if (liquidity != 0 || amount == 0) revert InvalidPosition();
        _add(-600, 600, amount);
    }

    function react(OathBook.Plan calldata plan, uint128 amount) external onlyOwner {
        bytes32 id = book.planId(plan);
        (uint128 bond,,) = book.commitments(id);
        bytes memory dnsName = book.agentDnsName();
        bytes32 node = book.agentNode();
        if (
            amount == 0 || liquidity == 0 || prepared[id] || bond == 0 || block.timestamp >= plan.opensAt
                || plan.poolId != PoolId.unwrap(PoolIdLibrary.toId(poolKey))
                || abi.decode(book.resolver().resolve(dnsName, abi.encodeCall(IPlanRecords.addr, (node))), (address))
                    != plan.trader
                || keccak256(
                        bytes(
                            abi.decode(
                                book.resolver()
                                    .resolve(dnsName, abi.encodeCall(IPlanRecords.text, (node, "oath.plan"))),
                                (string)
                            )
                        )
                    ) != keccak256(bytes(book.publishedPlan(plan)))
        ) revert InvalidAnnouncement();
        (, int24 tick,,) = StateLibrary.getSlot0(manager, PoolIdLibrary.toId(poolKey));
        // Use floor division so negative ticks map to the correct range.
        int24 center = tick / 60 * 60;
        if (tick < 0 && tick % 60 != 0) center -= 60;
        int24 nextLower = center - (plan.zeroForOne ? int24(120) : int24(60));
        int24 nextUpper = center + (plan.zeroForOne ? int24(60) : int24(120));
        prepared[id] = true;
        _close();
        _add(nextLower, nextUpper, amount);
        emit Prepared(id, nextLower, nextUpper, amount);
    }

    function close() external onlyOwner {
        _close();
    }

    function withdraw() external onlyOwner {
        if (liquidity != 0) revert InvalidPosition();
        IERC20 a = IERC20(Currency.unwrap(poolKey.currency0));
        IERC20 b = IERC20(Currency.unwrap(poolKey.currency1));
        a.safeTransfer(owner, a.balanceOf(address(this)));
        b.safeTransfer(owner, b.balanceOf(address(this)));
    }

    function _add(int24 lo, int24 hi, uint128 amount) private {
        lower = lo;
        upper = hi;
        liquidity = amount;
        manager.unlock(abi.encode(ModifyLiquidityParams(lo, hi, int256(uint256(amount)), bytes32(0))));
    }

    function _close() private {
        uint128 amount = liquidity;
        if (amount == 0) revert InvalidPosition();
        liquidity = 0;
        manager.unlock(abi.encode(ModifyLiquidityParams(lower, upper, -int256(uint256(amount)), bytes32(0))));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(manager)) revert Unauthorized();
        (BalanceDelta delta,) = manager.modifyLiquidity(poolKey, abi.decode(data, (ModifyLiquidityParams)), "");
        _settle(poolKey.currency0, delta.amount0());
        _settle(poolKey.currency1, delta.amount1());
        return "";
    }

    function _settle(Currency currency, int128 delta) private {
        if (delta < 0) {
            manager.sync(currency);
            IERC20(Currency.unwrap(currency)).safeTransfer(address(manager), uint256(-int256(delta)));
            manager.settle();
        } else if (delta > 0) {
            manager.take(currency, address(this), uint256(int256(delta)));
        }
    }
}
