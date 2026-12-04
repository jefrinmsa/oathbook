// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {OathBook} from "./OathBook.sol";
import {OathScore} from "./OathScore.sol";
import {ScriptedReferenceFeed} from "./ScriptedReferenceFeed.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {BeforeSwapDelta, BeforeSwapDeltaLibrary} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";

/// @notice Dynamic-fee hook with four lanes. Only the designated router can present a bonded plan.
/// - Oath: a committed slice that matches the plan pays the trader's tier fee.
/// - Promise-breaker: a committed trader swapping against its own plan pays 1%.
/// - Front-run: during an announced window, a large same-direction swap that is not moving the pool
///   toward the outside reference price pays 0.6%. Same-block swaps are added together.
/// - Normal: everything else, including any swap toward the reference, and every swap when it is stale.
contract OathHook {
    using SafeERC20 for IERC20;

    enum Lane {
        Normal,
        Oath,
        PromiseBreaker,
        FrontRun
    }

    struct Observation {
        uint256 rateSum;
        uint32 count;
    }

    struct BlockFlow {
        uint64 blockNumber;
        uint128 volume;
    }

    error InvalidSwap();
    error Unauthorized();

    uint24 public constant ORDINARY_FEE = 3000;
    /// @dev Oath-lane fee when no score contract is configured (prototype behaviour).
    uint24 public constant COMMITTED_FEE = 1500;
    uint24 public constant FRONT_RUN_FEE = 6000;
    uint24 public constant PROMISE_BREAKER_FEE = 10_000;
    uint256 public constant TAU_BPS = 30;
    uint256 public constant FRONT_RUN_SHARE_BPS = 2500;
    uint64 public constant RECENT_PERIOD = 1 days;
    uint256 public constant DRIP_MIN = 1e12;
    uint256 public constant DRIP_CAP = 100 ether;

    IPoolManager public immutable manager;
    OathBook public immutable book;
    address public immutable router;

    mapping(bytes32 => mapping(bool => BlockFlow)) public blockFlows;
    mapping(bytes32 => uint64) public lastDripBlock;
    uint256 public totalDonated;
    /// @notice Pool-rate observations per commitment, recorded during its window.
    mapping(bytes32 => Observation) public observations;

    event LaneCharged(bytes32 indexed poolId, Lane indexed lane, uint24 fee, address indexed trader);
    event PayoutDonated(bytes32 indexed poolId, uint256 amount);
    event PoolObserved(bytes32 indexed id, uint256 rate);

    constructor(IPoolManager poolManager, OathBook oathBook, address trustedRouter) {
        manager = poolManager;
        book = oathBook;
        router = trustedRouter;
    }

    function beforeSwap(address sender, PoolKey calldata key, SwapParams calldata params, bytes calldata data)
        external
        returns (bytes4, BeforeSwapDelta, uint24)
    {
        if (msg.sender != address(manager)) revert InvalidSwap();
        bytes32 poolId = PoolId.unwrap(PoolIdLibrary.toId(key));
        Lane lane;
        uint24 fee;
        address trader;
        if (data.length != 0) {
            if (sender != router) revert InvalidSwap();
            (OathBook.Plan memory plan, bool ordinaryFee) = abi.decode(data, (OathBook.Plan, bool));
            if (plan.poolId != poolId || book.bondOf(book.planId(plan)) == 0) revert InvalidSwap();
            trader = plan.trader;
            if (_matches(plan, params)) {
                lane = Lane.Oath;
                fee = ordinaryFee ? ORDINARY_FEE : _oathFee(plan.trader);
            } else if (block.timestamp < uint256(plan.closesAt) + RECENT_PERIOD) {
                lane = Lane.PromiseBreaker;
                fee = PROMISE_BREAKER_FEE;
            } else {
                revert InvalidSwap();
            }
        } else {
            (lane, fee) = _publicLane(poolId, params);
        }
        emit LaneCharged(poolId, lane, fee, trader);
        return (IHooks.beforeSwap.selector, BeforeSwapDeltaLibrary.ZERO_DELTA, fee | LPFeeLibrary.OVERRIDE_FEE_FLAG);
    }

    function afterSwap(
        address sender,
        PoolKey calldata key,
        SwapParams calldata params,
        BalanceDelta delta,
        bytes calldata data
    ) external returns (bytes4, int128) {
        if (msg.sender != address(manager)) revert InvalidSwap();
        if (data.length != 0) {
            if (sender != router) revert InvalidSwap();
            (OathBook.Plan memory plan,) = abi.decode(data, (OathBook.Plan, bool));
            if (_matches(plan, params)) {
                int128 paid = params.zeroForOne ? delta.amount0() : delta.amount1();
                int128 received = params.zeroForOne ? delta.amount1() : delta.amount0();
                if (paid >= 0 || received <= 0) revert InvalidSwap();
                book.recordFill(plan, uint128(uint256(-int256(paid))), uint128(received));
            }
        }
        // A pending payout must never make a swap revert, including with no liquidity in range.
        try this.drip(key) {} catch {}
        return (IHooks.afterSwap.selector, 0);
    }

    /// @notice Donates queued forfeits and check-in fees to in-range LPs, at most once per block.
    /// @dev Only callable by this hook from inside a swap, while the PoolManager is unlocked.
    function drip(PoolKey calldata key) external {
        if (msg.sender != address(this)) revert Unauthorized();
        bytes32 poolId = PoolId.unwrap(PoolIdLibrary.toId(key));
        if (lastDripBlock[poolId] == block.number) return;
        uint256 pending = book.pendingPayout(poolId);
        if (pending < DRIP_MIN || StateLibrary.getLiquidity(manager, PoolIdLibrary.toId(key)) == 0) return;
        lastDripBlock[poolId] = uint64(block.number);
        uint256 amount = book.releasePayout(poolId, pending < DRIP_CAP ? pending : DRIP_CAP);
        bool bondIsCurrency0 = book.bondSide(poolId) == 1;
        Currency currency = bondIsCurrency0 ? key.currency0 : key.currency1;
        if (Currency.unwrap(currency) != address(book.bondToken())) revert InvalidSwap();
        manager.donate(key, bondIsCurrency0 ? amount : 0, bondIsCurrency0 ? 0 : amount, "");
        manager.sync(currency);
        IERC20(Currency.unwrap(currency)).safeTransfer(address(manager), amount);
        manager.settle();
        totalDonated += amount;
        emit PayoutDonated(poolId, amount);
    }

    /// @notice Anyone may record the pool's current rate during a bonded plan's window. An excuse needs
    ///         the average of these observations to be past the limit, as well as the outside reference.
    function observe(OathBook.Plan calldata plan) external {
        bytes32 id = book.planId(plan);
        if (book.bondOf(id) == 0 || block.timestamp < plan.opensAt || block.timestamp >= plan.closesAt) {
            revert InvalidSwap();
        }
        uint256 rate = poolRate(plan.poolId, plan.zeroForOne);
        Observation storage entry = observations[id];
        entry.rateSum += rate;
        entry.count += 1;
        emit PoolObserved(id, rate);
    }

    /// @notice Pool rate in the plan's units: output per input, scaled by 1e18, ignoring fees.
    function poolRate(bytes32 poolId, bool zeroForOne) public view returns (uint256) {
        uint256 price = _poolPrice(poolId);
        return zeroForOne ? price : FullMath.mulDiv(1e18, 1e18, price);
    }

    // ---------------------------------------------------------------- internals

    function _matches(OathBook.Plan memory plan, SwapParams calldata params) private view returns (bool) {
        if (params.zeroForOne != plan.zeroForOne || params.amountSpecified >= 0) return false;
        return book.eligible(plan) && uint256(-params.amountSpecified) <= book.remainingInput(plan);
    }

    function _oathFee(address trader) private view returns (uint24) {
        OathScore score = OathScore(address(book.score()));
        return address(score) == address(0) ? COMMITTED_FEE : score.oathFee(trader);
    }

    function _publicLane(bytes32 poolId, SwapParams calldata params) private returns (Lane, uint24) {
        uint256 remaining = book.openFlow(poolId, params.zeroForOne);
        if (remaining == 0) return (Lane.Normal, ORDINARY_FEE);

        ScriptedReferenceFeed feed = book.referenceFeed();
        if (address(feed) == address(0)) return (Lane.Normal, ORDINARY_FEE);
        (uint128 refRate, uint64 observedAt) = feed.latest(poolId, true);
        (,,,, uint64 maxAge) = book.rules();
        // Stale R: the front-run lane switches off.
        if (refRate == 0 || uint256(observedAt) + maxAge < block.timestamp) return (Lane.Normal, ORDINARY_FEE);

        uint256 price = _poolPrice(poolId);
        bool towardReference = params.zeroForOne
            ? price * 10_000 > uint256(refRate) * (10_000 + TAU_BPS)
            : price * 10_000 < uint256(refRate) * (10_000 - TAU_BPS);
        if (towardReference) return (Lane.Normal, ORDINARY_FEE);

        uint256 size = params.amountSpecified < 0
            ? uint256(-params.amountSpecified)
            : params.zeroForOne
                ? FullMath.mulDiv(uint256(params.amountSpecified), 1e18, refRate)
                : FullMath.mulDiv(uint256(params.amountSpecified), refRate, 1e18);
        BlockFlow storage flow = blockFlows[poolId][params.zeroForOne];
        uint256 total = (flow.blockNumber == block.number ? flow.volume : 0) + size;
        flow.blockNumber = uint64(block.number);
        flow.volume = uint128(total > type(uint128).max ? type(uint128).max : total);
        if (total * 10_000 > remaining * FRONT_RUN_SHARE_BPS) return (Lane.FrontRun, FRONT_RUN_FEE);
        return (Lane.Normal, ORDINARY_FEE);
    }

    /// @dev Token1 per token0, scaled by 1e18.
    function _poolPrice(bytes32 poolId) private view returns (uint256) {
        (uint160 sqrtPriceX96,,,) = StateLibrary.getSlot0(manager, PoolId.wrap(poolId));
        return FullMath.mulDiv(FullMath.mulDiv(sqrtPriceX96, sqrtPriceX96, 1 << 96), 1e18, 1 << 96);
    }
}
