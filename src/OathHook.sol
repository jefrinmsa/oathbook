// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {OathBook} from "./OathBook.sol";
import {OathHookLogic} from "./OathHookLogic.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {BeforeSwapDelta, BeforeSwapDeltaLibrary} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";

/// @notice Dynamic-fee hook with four lanes. Only the designated router can present a bonded plan.
/// - Oath: a committed slice that matches the plan pays the agent's tier fee. The tier comes from OathScore,
///   or, on ENS-priced pools, straight from the agent's `oath.tier` ENS record.
/// - Promise-breaker: the agent (or a consented account) swapping against its own plan pays 1%.
/// - Front-run: during an announced window, a large same-direction swap that is not moving the pool
///   toward the outside reference price pays 0.6%. Same-block swaps are added together.
/// - Normal: everything else, including any swap toward the reference, and every swap when it is stale.
/// Slices are authenticated by the router caller being the agent, or by an EIP-712 slice signature from the
/// agent or an ENSIP-28 consented account.
contract OathHook is IUnlockCallback {
    enum Lane {
        Normal,
        Oath,
        PromiseBreaker,
        FrontRun
    }

    struct Snapshot {
        uint256 cumulative;
        uint64 time;
    }

    struct Window {
        Snapshot open;
        Snapshot close;
    }

    error InvalidSwap();
    error Unauthorized();

    uint24 public constant ORDINARY_FEE = 3000;
    /// @dev Oath-lane fee when no score contract is configured (prototype behaviour).
    uint24 public constant COMMITTED_FEE = 1500;
    uint24 public constant FRONT_RUN_FEE = 6000;
    uint24 public constant PROMISE_BREAKER_FEE = 10_000;
    uint64 public constant RECENT_PERIOD = 1 days;
    uint256 public constant DRIP_MIN = 1e12;
    uint256 public constant DRIP_CAP = 100 ether;
    uint256 public constant DRIP_GAS = 120_000;
    /// @dev Transient slot: 1 when the current swap is a matching Oath-lane slice.
    uint256 private constant MATCHED_SLOT = uint256(keccak256("oathbook.hook.matched")) - 1;

    IPoolManager public immutable manager;
    OathBook public immutable book;
    address public immutable router;

    mapping(bytes32 => mapping(bool => OathHookLogic.BlockFlow)) public blockFlows;
    mapping(bytes32 => uint64) public lastDripBlock;
    uint256 public totalDonated;
    mapping(bytes32 => OathHookLogic.Accumulator) public accumulators;
    mapping(bytes32 => Window) public windows;
    mapping(bytes32 => OathHookLogic.Reading[5]) private readings;
    mapping(bytes32 => mapping(uint256 => bool)) public usedSliceNonces;
    /// @notice Pools whose Oath-lane fee is read from the agent's ENS `oath.tier` record.
    mapping(bytes32 => bool) public ensPriced;

    event LaneCharged(bytes32 indexed poolId, Lane indexed lane, uint24 fee, address indexed trader);
    event PayoutDonated(bytes32 indexed poolId, uint256 amount);
    event WindowCheckpoint(bytes32 indexed id, bool closing, uint256 cumulative, uint64 time);
    event SliceAccepted(bytes32 indexed id, address indexed signer, uint256 sliceNonce);
    event EnsPricingEnabled(bytes32 indexed poolId);

    constructor(IPoolManager poolManager, OathBook oathBook, address trustedRouter) {
        manager = poolManager;
        book = oathBook;
        router = trustedRouter;
    }

    /// @notice The book owner marks a pool as ENS-priced: its tier fee comes from ENS, not OathScore.
    function configureEnsPricing(bytes32 poolId) external {
        if (msg.sender != book.owner()) revert Unauthorized();
        ensPriced[poolId] = true;
        emit EnsPricingEnabled(poolId);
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
        _setMatched(false);
        if (data.length != 0) {
            if (sender != router) revert InvalidSwap();
            (OathBook.Plan memory plan, bool ordinaryFee) = abi.decode(data[:288], (OathBook.Plan, bool));
            bytes32 id = book.planId(plan);
            if (plan.poolId != poolId || book.bondOf(id) == 0) revert InvalidSwap();
            if (data.length > 288) _acceptSlice(id, plan, params, data[288:]);
            trader = plan.trader;
            if (_matches(plan, params)) {
                lane = Lane.Oath;
                fee = ordinaryFee ? ORDINARY_FEE : _oathFee(plan.trader, poolId);
                _setMatched(true);
            } else if (block.timestamp < uint256(plan.closesAt) + RECENT_PERIOD) {
                lane = Lane.PromiseBreaker;
                fee = PROMISE_BREAKER_FEE;
            } else {
                revert InvalidSwap();
            }
        } else if (OathHookLogic.isFrontRun(book, blockFlows[poolId][params.zeroForOne], poolId, params, _poolPrice(poolId))) {
            (lane, fee) = (Lane.FrontRun, FRONT_RUN_FEE);
        } else {
            (lane, fee) = (Lane.Normal, ORDINARY_FEE);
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
        if (data.length != 0 && _matched()) {
            if (sender != router) revert InvalidSwap();
            (OathBook.Plan memory plan,) = abi.decode(data[:288], (OathBook.Plan, bool));
            int128 paid = params.zeroForOne ? delta.amount0() : delta.amount1();
            int128 received = params.zeroForOne ? delta.amount1() : delta.amount0();
            if (paid >= 0 || received <= 0) revert InvalidSwap();
            book.recordFill(plan, uint128(uint256(-int256(paid))), uint128(received));
        }
        _setMatched(false);
        _observe(PoolId.unwrap(PoolIdLibrary.toId(key)));
        // A pending payout must never make a swap revert, including with no liquidity in range. With too
        // little gas left it waits for a later swap or poke instead of starving this one.
        if (gasleft() > DRIP_GAS) try this.drip(key) {} catch {}
        return (IHooks.afterSwap.selector, 0);
    }

    // ---------------------------------------------------------------- keepers

    /// @notice Updates the price average and liquidity readings, and pays out queued forfeits and fees,
    ///         without a swap. Anyone may call it.
    function poke(PoolKey calldata key) external {
        _observe(PoolId.unwrap(PoolIdLibrary.toId(key)));
        manager.unlock(abi.encode(key));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(manager)) revert Unauthorized();
        try this.drip(abi.decode(data, (PoolKey))) {} catch {}
        return "";
    }

    /// @notice Donates queued forfeits and check-in fees to in-range LPs, at most once per block.
    /// @dev Only callable by this hook while the PoolManager is unlocked (inside a swap or a poke).
    function drip(PoolKey calldata key) external {
        if (msg.sender != address(this)) revert Unauthorized();
        bytes32 poolId = PoolId.unwrap(PoolIdLibrary.toId(key));
        if (lastDripBlock[poolId] == block.number) return;
        uint256 amount = OathHookLogic.donatePending(manager, book, key, poolId, DRIP_MIN, DRIP_CAP);
        if (amount == 0) return;
        lastDripBlock[poolId] = uint64(block.number);
        totalDonated += amount;
        emit PayoutDonated(poolId, amount);
    }

    /// @notice Records the pool's running price average at the start and end of a bonded window. The first
    ///         call at or after `opensAt` opens it and the first at or after `closesAt` closes it. Anyone may call.
    function checkpoint(OathBook.Plan calldata plan) external {
        bytes32 id = book.planId(plan);
        if (book.bondOf(id) == 0 || block.timestamp < plan.opensAt) revert InvalidSwap();
        _observe(plan.poolId);
        uint256 cumulative = accumulators[plan.poolId].cumulative;
        Window storage window = windows[id];
        if (window.open.time == 0) {
            window.open = Snapshot(cumulative, uint64(block.timestamp));
            emit WindowCheckpoint(id, false, cumulative, uint64(block.timestamp));
        }
        if (block.timestamp >= plan.closesAt && window.close.time == 0) {
            window.close = Snapshot(cumulative, uint64(block.timestamp));
            emit WindowCheckpoint(id, true, cumulative, uint64(block.timestamp));
        }
    }

    // ---------------------------------------------------------------- views

    /// @notice Time-weighted pool rate in the plan's direction over the checkpointed window.
    function windowAverage(bytes32 id, bool zeroForOne) external view returns (uint256 rate, bool recorded) {
        Window storage window = windows[id];
        if (window.open.time == 0 || window.close.time <= window.open.time) return (0, false);
        uint256 average = (window.close.cumulative - window.open.cumulative) / (window.close.time - window.open.time);
        // A zero average is real data: the pool gave nothing per token0 for the whole window.
        if (average == 0) return (zeroForOne ? 0 : type(uint256).max, true);
        return (zeroForOne ? average : 1e36 / average, true);
    }

    /// @notice Value, in bond-token units, of the lowest of the pool's last five per-block liquidity readings.
    function liquidityValue(bytes32 poolId) external view returns (uint256) {
        return OathHookLogic.liquidityValue(manager, readings[poolId], poolId, book.bondSide(poolId) == 1);
    }

    /// @notice Pool rate in the plan's units: output per input, scaled by 1e18, ignoring fees.
    function poolRate(bytes32 poolId, bool zeroForOne) public view returns (uint256) {
        uint256 price = _poolPrice(poolId);
        return zeroForOne ? price : 1e36 / price;
    }

    // ---------------------------------------------------------------- internals

    function _matches(OathBook.Plan memory plan, SwapParams calldata params) private view returns (bool) {
        if (params.zeroForOne != plan.zeroForOne || params.amountSpecified >= 0) return false;
        return book.eligible(plan) && uint256(-params.amountSpecified) <= book.remainingInput(plan);
    }

    function _acceptSlice(bytes32 id, OathBook.Plan memory plan, SwapParams calldata params, bytes calldata slice)
        private
    {
        (uint256 sliceNonce, uint256 deadline, bytes memory signature) = abi.decode(slice, (uint256, uint256, bytes));
        if (usedSliceNonces[id][sliceNonce] || block.timestamp > deadline) revert InvalidSwap();
        address signer = OathHookLogic.sliceSigner(
            id, plan.poolId, params.zeroForOne, params.amountSpecified, sliceNonce, deadline, signature
        );
        if (!OathHookLogic.mayTrade(book, plan.trader, signer)) revert InvalidSwap();
        usedSliceNonces[id][sliceNonce] = true;
        emit SliceAccepted(id, signer, sliceNonce);
    }

    function _oathFee(address trader, bytes32 poolId) private view returns (uint24) {
        if (ensPriced[poolId]) return OathHookLogic.ensTierFee(book, trader);
        address score = address(book.score());
        if (score == address(0)) return COMMITTED_FEE;
        return OathHookLogic.scoreFee(score, trader);
    }

    function _observe(bytes32 poolId) private {
        OathHookLogic.observe(manager, accumulators[poolId], readings[poolId], poolId);
    }

    function _poolPrice(bytes32 poolId) private view returns (uint256) {
        return OathHookLogic.poolPrice(manager, poolId);
    }

    function _setMatched(bool value) private {
        uint256 slot = MATCHED_SLOT;
        assembly {
            tstore(slot, value)
        }
    }

    function _matched() private view returns (bool value) {
        uint256 slot = MATCHED_SLOT;
        assembly {
            value := tload(slot)
        }
    }
}
