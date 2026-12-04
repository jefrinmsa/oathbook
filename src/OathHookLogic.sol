// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {OathBook, IPlanRecords} from "./OathBook.sol";
import {ScriptedReferenceFeed} from "./ScriptedReferenceFeed.sol";

interface IConsentRegistry {
    function isConsented(bytes32 node, address account) external view returns (bool);
}

interface IScoreFee {
    function oathFee(address trader) external view returns (uint24);
}

/// @notice Linked library for OathHook, keeping the hook under Sepolia's per-transaction deployment gas cap.
///         Runs by DELEGATECALL, so `address(this)` and storage are the hook's.
library OathHookLogic {
    using SafeERC20 for IERC20;

    error WrongBondToken();
    struct BlockFlow {
        uint64 blockNumber;
        uint128 volume;
    }

    struct Accumulator {
        uint64 lastTime;
        uint8 next;
        uint256 lastPrice;
        uint256 cumulative;
    }

    struct Reading {
        uint64 blockNumber;
        uint128 liquidity;
    }

    uint256 internal constant TAU_BPS = 30;
    uint256 internal constant FRONT_RUN_SHARE_BPS = 2500;
    uint24 internal constant T0_FEE = 3000;
    uint24 internal constant T1_FEE = 1500;
    uint24 internal constant T2_FEE = 500;
    bytes32 internal constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 internal constant SLICE_TYPEHASH = keccak256(
        "Slice(bytes32 announcementId,bytes32 poolId,bool zeroForOne,int256 amountSpecified,uint256 sliceNonce,uint256 deadline)"
    );

    /// @notice Front-run lane: an announced window is open in this direction, the reference is fresh, the swap
    ///         is not moving the pool toward it by more than tau, and this swap or its block's total is over
    ///         25% of the remaining announced size.
    function isFrontRun(
        OathBook book,
        BlockFlow storage flow,
        bytes32 poolId,
        SwapParams calldata params,
        uint256 price
    ) external returns (bool) {
        uint256 remaining = book.openFlow(poolId, params.zeroForOne);
        if (remaining == 0) return false;
        ScriptedReferenceFeed feed = book.referenceFeed();
        if (address(feed) == address(0)) return false;
        (uint128 refRate, uint64 observedAt) = feed.latest(poolId, true);
        (,,,, uint64 maxAge) = book.rules();
        // Stale R: the front-run lane switches off.
        if (refRate == 0 || uint256(observedAt) + maxAge < block.timestamp) return false;
        bool towardReference = params.zeroForOne
            ? price * 10_000 > uint256(refRate) * (10_000 + TAU_BPS)
            : price * 10_000 < uint256(refRate) * (10_000 - TAU_BPS);
        if (towardReference) return false;
        uint256 size = params.amountSpecified < 0
            ? uint256(-params.amountSpecified)
            : params.zeroForOne
                ? FullMath.mulDiv(uint256(params.amountSpecified), 1e18, refRate)
                : FullMath.mulDiv(uint256(params.amountSpecified), refRate, 1e18);
        uint256 total = (flow.blockNumber == block.number ? flow.volume : 0) + size;
        flow.blockNumber = uint64(block.number);
        flow.volume = uint128(total > type(uint128).max ? type(uint128).max : total);
        return total * 10_000 > remaining * FRONT_RUN_SHARE_BPS;
    }

    /// @notice Signer of an EIP-712 slice. Domain {"Oathbook", "2", chainId, hook}.
    function sliceSigner(
        bytes32 announcementId,
        bytes32 poolId,
        bool zeroForOne,
        int256 amountSpecified,
        uint256 sliceNonce,
        uint256 deadline,
        bytes memory signature
    ) external view returns (address) {
        return ECDSA.recover(sliceDigest(announcementId, poolId, zeroForOne, amountSpecified, sliceNonce, deadline), signature);
    }

    function sliceDigest(
        bytes32 announcementId,
        bytes32 poolId,
        bool zeroForOne,
        int256 amountSpecified,
        uint256 sliceNonce,
        uint256 deadline
    ) public view returns (bytes32) {
        bytes32 domain =
            keccak256(abi.encode(DOMAIN_TYPEHASH, keccak256("Oathbook"), keccak256("2"), block.chainid, address(this)));
        bytes32 structHash = keccak256(
            abi.encode(SLICE_TYPEHASH, announcementId, poolId, zeroForOne, amountSpecified, sliceNonce, deadline)
        );
        return MessageHashUtils.toTypedDataHash(domain, structHash);
    }

    /// @notice The agent itself, or an account its ENS name lists with valid ENSIP-28 consent.
    function mayTrade(OathBook book, address trader, address signer) external view returns (bool) {
        if (signer == trader) return true;
        address registry = book.registrar();
        if (registry == address(0)) return false;
        (bytes32 node,) = book.traderName(trader);
        return IConsentRegistry(registry).isConsented(node, signer);
    }

    /// @notice Tier fee read straight from the agent's ENS `oath.tier` record ("T0", "T1" or "T2").
    function ensTierFee(OathBook book, address trader) external view returns (uint24) {
        (bytes32 node, bytes memory dnsName) = book.traderName(trader);
        bytes memory record = bytes(
            abi.decode(
                book.resolver().resolve(dnsName, abi.encodeCall(IPlanRecords.text, (node, "oath.tier"))), (string)
            )
        );
        if (record.length != 2 || record[0] != "T") return T0_FEE;
        return record[1] == "2" ? T2_FEE : record[1] == "1" ? T1_FEE : T0_FEE;
    }

    function scoreFee(address score, address trader) external view returns (uint24) {
        return IScoreFee(score).oathFee(trader);
    }

    /// @notice Advances the time-weighted price accumulator and takes this block's liquidity reading.
    function observe(IPoolManager manager, Accumulator storage acc, Reading[5] storage readings, bytes32 poolId)
        external
    {
        uint256 price = poolPrice(manager, poolId);
        if (acc.lastTime != 0) acc.cumulative += acc.lastPrice * (block.timestamp - acc.lastTime);
        acc.lastTime = uint64(block.timestamp);
        acc.lastPrice = price;
        uint128 liquidity = StateLibrary.getLiquidity(manager, PoolId.wrap(poolId));
        uint8 previous = acc.next == 0 ? 4 : acc.next - 1;
        if (readings[previous].blockNumber == block.number) {
            readings[previous].liquidity = liquidity;
        } else {
            readings[acc.next] = Reading(uint64(block.number), liquidity);
            acc.next = (acc.next + 1) % 5;
        }
    }

    /// @notice Lowest of the last five per-block liquidity readings, valued as the bond token's virtual reserve.
    function liquidityValue(IPoolManager manager, Reading[5] storage readings, bytes32 poolId, bool bondIsCurrency0)
        external
        view
        returns (uint256)
    {
        uint128 lowest = type(uint128).max;
        for (uint256 i; i < 5; ++i) {
            if (readings[i].blockNumber != 0 && readings[i].liquidity < lowest) lowest = readings[i].liquidity;
        }
        if (lowest == type(uint128).max) lowest = StateLibrary.getLiquidity(manager, PoolId.wrap(poolId));
        (uint160 sqrtPriceX96,,,) = StateLibrary.getSlot0(manager, PoolId.wrap(poolId));
        if (sqrtPriceX96 == 0) return 0;
        return bondIsCurrency0
            ? FullMath.mulDiv(lowest, 1 << 96, sqrtPriceX96)
            : FullMath.mulDiv(lowest, sqrtPriceX96, 1 << 96);
    }

    /// @notice Donates queued forfeits and check-in fees (in the bond token) to in-range LPs. Returns 0 when
    ///         there is too little to pay or no liquidity in range (donate would revert).
    function donatePending(
        IPoolManager manager,
        OathBook book,
        PoolKey calldata key,
        bytes32 poolId,
        uint256 minimum,
        uint256 cap
    ) external returns (uint256 amount) {
        uint256 pending = book.pendingPayout(poolId);
        if (pending < minimum || StateLibrary.getLiquidity(manager, PoolId.wrap(poolId)) == 0) return 0;
        amount = book.releasePayout(poolId, pending < cap ? pending : cap);
        bool bondIsCurrency0 = book.bondSide(poolId) == 1;
        Currency currency = bondIsCurrency0 ? key.currency0 : key.currency1;
        if (Currency.unwrap(currency) != address(book.bondToken())) revert WrongBondToken();
        manager.donate(key, bondIsCurrency0 ? amount : 0, bondIsCurrency0 ? 0 : amount, "");
        manager.sync(currency);
        IERC20(Currency.unwrap(currency)).safeTransfer(address(manager), amount);
        manager.settle();
    }

    /// @dev Token1 per token0, scaled by 1e18.
    function poolPrice(IPoolManager manager, bytes32 poolId) public view returns (uint256) {
        (uint160 sqrtPriceX96,,,) = StateLibrary.getSlot0(manager, PoolId.wrap(poolId));
        return FullMath.mulDiv(FullMath.mulDiv(sqrtPriceX96, sqrtPriceX96, 1 << 96), 1e18, 1 << 96);
    }
}
