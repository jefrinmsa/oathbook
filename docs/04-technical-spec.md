# Oathbook: Technical specification (advanced)

Part 4 of 9 in the Oathbook documentation. Start at the project's `README.md` if you're new.

## Contracts, fee lanes, bonds, scoring and data formats

### Contracts

| Contract | Key functions | Notes |
|---|---|---|
| OathBook | `announce(node, ann)` payable in the bond token, `get(id)`, `active(agent, baseAsset)` | Reads ENS once, at check-in. Records R0 and the liquidity cap |
| OathHook (v4, dynamic fee) | `beforeSwap`, `afterSwap`, `poke()` | Picks the fee lane; tracks fills and VWAP; keeps running averages for R and the pool price; keeps per-block same-direction volume; pays out forfeits |
| OathScore | `settle(id)`, `syncToENS(node)`, `score(node)`, `tier(node)` | Outcomes, markouts, tiers; writes to ENS in a separate call |
| FleetManager | `spawn(label, agent)`, `prune(node)`, `setDelegations(node)` | Owns the parent name; keeps the fleet's prune record |
| OathRouter | `swapWithAnnouncement(...)` | Passes the announcement ID, slice nonce and signature in the hook data |
| ReferenceFeed / ChainlinkAdapter | `price() returns (p, updatedAt)` | Demo feed is team-controlled and labelled; production uses Chainlink |

The hook address must carry the right permission bits (found with HookMiner via CREATE2).

### Fee lanes (decided in `beforeSwap`)

In v4, `sender` in `beforeSwap` is the router, not the trader, so non-announcers can't be identified one by one. The lanes therefore use signatures, totals and direction only.

| Lane | When it applies | Fee |
|---|---|---|
| **Oath** | Valid EIP-712 slice from the agent or a consented account. Domain {"Oathbook", 2, chainId, hook}; message {announcementId, poolId, zeroForOne, amountSpecified, sliceNonce, deadline}. Inside the window, matching direction, within the slice cap and remaining size, pool price inside the limit | T0 0.30% / T1 0.15% / T2 0.05% |
| **Promise-breaker** | Valid signature from an agent with an active or recent check-in, but the swap doesn't match its plan | 1.00% |
| **Front-run** | No valid slice; active window; same direction; the swap moves the pool **away from R** beyond `tau`; this swap or this block's total of such swaps is over 25% of the remaining announced size; and R is fresh | 0.60% |
| **Normal** | Everything else, including **any swap toward R** | 0.30% |

**Fast path:** when no window is open on the pool, the hook does one storage read and charges the normal fee.

### Bonds, fees and settlement

- **Bond:** 2% of the announced size, in the pool's quote token.
- **Check-in fee:** 2 bps of size, not refunded, paid out to liquidity providers.
- **Settlement,** from `windowEnd + markoutDelay`:
  - **Fill of 80% or more:** bond returned. Kept count and kept value go up. The markout is recorded.
  - **Fill under 80%, and the window's average R and the pool's average price are both past the limit:** excused, bond returned. If R had no fresh update, the pool's average price alone must be past the limit by `dMin/2`.
  - **Otherwise:** the bond is forfeited and queued for payout to liquidity providers; score -2.
- **Paying out forfeits:** in `afterSwap`, at most once per block, when `pendingDonation >= dripMin` **and** there is liquidity in range, the hook donates `min(pending, dripCap)`. Uniswap v4's `donate` reverts with no liquidity in range; that case is skipped, so a swap is never reverted. **Fallback:** donate in chunks at settlement through a keeper (disclose the just-in-time sniping risk).

### Markout and tiers

```
markoutBps = side * (R(tObs) - VWAP) / VWAP * 10_000     // side = +1 buy, -1 sell
tObs       = windowEndTime + markoutDelay                 // fixed at check-in, never chosen by the caller
```

`settle(id, roundId)` accepts only the first oracle round with `updatedAt >= tObs` (it checks that the previous round is earlier than `tObs`). Calling `settle` early, late, or many times can't change the price used. No round by `tObs + heartbeat`: the markout isn't counted for this announcement (K1).

The rolling markout is the value-weighted average of the agent's last 10 settled announcements.

| Tier | Needs | Size cap |
|---|---|---|
| T0 | New agent | min(base cap, 2% of the lowest recent liquidity) |
| T1 | >= 3 kept, kept value >= V1, rolling markout <= 30 bps | min(3x base, 5% of liquidity) |
| T2 | >= 10 kept, kept value >= V2, rolling markout <= 30 bps | min(10x base, 10% of liquidity) |

A rolling markout above the threshold drops the agent one tier and emits `ToxicFlow(node)`. This changes only pricing; the bond is never taken for it.

### Announcement format

```solidity
struct Announcement {
    bytes32 node;              // agent's ENS namehash
    bytes32 poolId;
    bool    zeroForOne;        // direction
    uint128 size;
    uint64  windowStart;       // block number
    uint64  windowEnd;
    uint160 limitSqrtPriceX96; // must sit >= dMin from R0
    uint128 sliceCap;
    uint256 nonce;
}
announcementHash = keccak256(abi.encode(Announcement))
ENS text "oath.plan" = abi.encode(Announcement) as hex  +  readable line
```

### Parameters (demo)

| Parameter | Value |
|---|---|
| Minimum lead time | 300 blocks, about 1 hour on Sepolia (constructor parameter; short on a local fork) |
| Window length | 25-150 blocks |
| Markout delay | 50 blocks |
| Bond / check-in fee | 2% of size / 2 bps of size |
| Minimum limit distance `dMin` | max(1.5%, 2 x oracle deviation threshold); volatility scaling optional |
| Minimum fill to keep the promise | 80% |
| Front-run threshold | Same direction, away from R beyond `tau`, over 25% of remaining size (per swap or per block) |
| Tolerance `tau` | max(30 bps, oracle deviation threshold) |
| Markout threshold `mMax` | 30 bps (rolling over the last 10) |
| Prune rule | 2 unexcused breaks in the last 10 announcements |
| Fleet lock | 2 or more prunes in 30 days: new children stay at T0 for 5 announcements |
| Stale R | Older than the oracle heartbeat: front-run lane off; excuse falls back to the pool |

## ENS integration

ENS holds who the agent is, what it has promised, and how it has behaved. Only the contracts can write the record.

| Record or feature | Job in Oathbook | Who can write it |
|---|---|---|
| Parent `oathbook-agents.eth` and subnames (`treasury.`, `payroll.`, `dca.`) | One agent per subname; scores are keyed to the namehash | FleetManager (spawn and prune) |
| `oath.plan` | The full current plan; liquidity-provider bots and other agents discover upcoming flow by resolving names | The agent only, through EAC |
| `oath.score`, `oath.tier`, `oath.markout` | Public promise-keeping and harmlessness record | OathScore only, through EAC |
| Address record | Who may check in for this name | Fleet owner |
| ENSIP-26 agent records | What the agent does; its MCP or A2A endpoint | Fleet owner |
| ENSIP-25 registry link | Links the name to its agent-registry entry | Fleet owner |
| ENSIP-28 owned accounts (with consent) | Every wallet the agent trades from; discounts and surcharges follow it | Fleet owner, with each account's signed consent |
| ENSIP-31 payment preferences | The payroll agent announces conversions of incoming payments | Fleet owner |
| Parent roll-up | The fleet answers for its pruned children | FleetManager |

**Why ENS is essential, not decorative:**

- Without the name there is no check-in, no discount, no score and no fleet.
- The plan is discoverable from the name.
- **A second pool, using the same hook, prices an agent by reading its score straight from ENS**, without trusting the first pool.

**Reading ENS from a contract:** OathBook reads the name's address and `oath.plan` at check-in only, so swaps never touch ENS. Day-1 check: confirm a contract can read ENSv2 text records on Sepolia. **No mirrored fallback (K3):** ENS is the only home of the plan; the check-in stores its hash. If the day-1 spike shows a contract can't read ENSv2 text records on Sepolia, the team drops the ENS prize instead of shipping a decorative mirror.

## Uniswap v4 integration and agents

**Uniswap v4:**

- A test pool (tWETH/tUSDC) with the dynamic-fee flag and OathHook, on the official v4 deployment on Sepolia. Confirm the PoolManager address on day 1.
- `beforeSwap` returns the lane fee with the override flag. `afterSwap` updates fills, the VWAP, the running averages, per-block volume, the liquidity reading and the forfeit payouts.
- A second pool with the same hook reads scores from ENS.
- Required: FEEDBACK.md, the developer feedback form with the file's link, and a README pointing to the contracts and lines.

**Agents (TypeScript):**

- **Announcers:** treasury rebalancer, payroll converter and DCA buyer. One LLM call drafts the plan; deterministic code checks `dMin`, caps and the bond before publishing.
- **Cheaters, all labelled:**
  - a tight-limit ghost (expects `LimitTooClose`);
  - a pool pusher (expects a forfeit);
  - an informed agent, fed the scripted reference move in advance (expects a markout downgrade);
  - a split copycat (expects the front-run lane).
- **Liquidity providers:** one reactive bot and one passive bot, for comparison.
- **Arbitrage bot:** anchors the pool to R and must always land in the normal lane.

## Invariants (Foundry, 45+ tests, fuzz 3, 5, 8 and 14)

1. No discount without a check-in at least 300 blocks before the window.
2. No check-in with a limit closer than `dMin` to R0.
3. Pushing the pool alone never produces an excuse while R is fresh.
4. A swap toward R is never charged the front-run fee.
5. Same-direction swaps split within one block pay the same lane as one combined swap.
6. A slice signature can't be reused across pools, hooks or nonces.
7. Cumulative discounted fill never exceeds the announced size.
8. Total donated never exceeds forfeits plus check-in fees.
9. Each bond is settled exactly once; `settle` succeeds even if the ENS write would fail.
10. An agent with a rolling markout over `mMax` never holds T1 or T2.
11. No announcement exceeds its tier cap or liquidity cap.
12. At most one active plan per agent per base asset.
13. A fleet with 2 or more recent prunes can't spawn a child above T0 for 5 announcements.
14. A pending payout never makes a swap revert (including with no liquidity in range).
15. With a stale R, no swap is charged the front-run fee.
16. Fees always stay between the tier floor and 1%.

---

**Next:** [Threat model, risks and honest limits](05-threat-model.md)
