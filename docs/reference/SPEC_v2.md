# Oathbook (formerly Sunshine) v2: hardened spec

Supersedes the mechanism sections (5, 6 and 12) of "Sunshine: Complete Project Report" (3 Dec 2026). Everything not changed here still holds: target prizes, chain, stack, video rules and submission checklist.

One-line pitch: **Swear your trade before you make it. Agents that keep their word pay less.**

What v2 adds: **the plan is fixed in advance, the price check uses an outside price the agent cannot push, and harmlessness is measured after each trade.** v1 trusted the promise. v2 checks it twice: before the trade (bonded, on-chain, in the ENS name) and after it (did the trade predict the price?).

---

## 1. Holes found, and where each is fixed

| # | Hole | Severity | Fixed by |
|---|---|---|---|
| H1 | **Free option.** The agent sets its own price limit. With the limit at the current price, any adverse move makes the window's average price pass the limit, so it is excused and gets its bond back. It trades only when the price moves its way. | Critical | Minimum limit distance and check-in fee (section 3) |
| H2 | **Excuse by pushing the price.** The excuse reads the pool's own time-weighted price, which can be pushed cheaply in a thin pool. | High | Excuse reads a reference price outside the pool (section 4) |
| H3 | **Front-run lane dodged by splitting.** It only checks one swap at a time (over 25% of the remaining size), so small swaps get through. | High | Per-block total, plus a direction test against the reference price (section 5) |
| H4 | **Front-run lane slows honest arbitrage.** When the outside price moves the same way as the announcement, arbitrageurs pay 0.6%. The pool falls behind the market and liquidity providers lose to arbitrage. | High (new) | Swaps that move the pool toward the reference price always pay the normal fee (section 5) |
| H5 | **Forfeited bonds can be sniped.** `donate` pays whoever is in range at that moment. An attacker can add liquidity, call `settle`, and remove it in one bundle. | Medium (new) | Forfeits are paid out a little on each later swap (section 7) |
| H6 | **Score farming.** Tiers count kept promises, so many tiny or offsetting announcements raise an agent to tier 2 cheaply. | Medium (new) | Tiers measured by value traded; size caps tied to pool depth (section 6) |
| H7 | **Long-term information.** A one-hour lead time only screens out information under an hour old. An agent that knows about tomorrow's token unlock still gets the discount. | Medium | Tiers also require that the agent's trades don't predict later price moves (section 6) |
| H8 | **Endless fresh names.** A pruned agent's fleet owner can spawn a new subname for free. | Medium | Reputation also counts against the parent name (section 8) |
| H9 | **ENS looks optional.** The text record holds only a hash, and the Book holds the plan anyway. | Medium (judging) | Full plan in ENS, score readable by other protocols, fleet accountability (section 8) |
| H10 | **Settlement can get stuck.** If the ENS score write fails, `settle` reverts and the bond is locked. | Medium (new) | Settle and ENS sync are separate calls (section 7) |
| H11 | **Straddle across pools.** An agent announces a buy in WETH/USDC and a sell in WETH/USDT, then keeps whichever leg suits it. | Low (new) | One active announcement per agent per base asset across all Oathbook pools (section 3) |
| H12 | **Slice signature replay.** A slice signature could be reused in another pool or deployment. | Low | EIP-712 domain includes chainId and hook address; the message includes poolId and a per-slice nonce (section 5) |
| H13 | **Griefing the front-run lane.** A huge announcement switches on the front-run lane for everyone else's trades. | Low (new) | Announcement size capped at a share of the pool's active liquidity (section 6) |

---

## 2. The protocol in one loop

```
ANNOUNCE (bonded, >= 1 h ahead, limit far enough away, small fee, full plan in ENS)
   -> TRADE  (signed slices in the Oath lane get the tier fee)
   -> SETTLE (after the window: kept / excused by the REFERENCE price / forfeited)
   -> MARKOUT (after a delay: did the agent's fills predict the price?)
   -> SCORE  (tier = kept value AND harmless markout; synced to ENS; rolled up to the parent)
   -> PRUNE  (repeat breakers lose the subname; the fleet's standing limits new children)
```

What is enforced at each step:
- **Before the trade:** the plan is locked, bonded and at least an hour ahead, with a limit far enough away to be a real commitment.
- **During the trade:** only swaps that match the plan get the discount; copycats pushing the price pay more; arbitrage is never penalised.
- **After the trade:** whether the promise was kept is decided against a price the agent cannot move, and whether the flow was harmless is measured, not assumed.

---

## 3. Fixing the free option (H1, H11)

**Rule A, minimum limit distance.** At check-in the Book reads the reference price R0 (section 4) and requires the limit to sit at least `dMin` away from it:

- buy: `limit >= R0 * (1 + dMin)`
- sell: `limit <= R0 * (1 - dMin)`

`dMin = max(dFloor, k * sigma)`, where `sigma` is the reference's recent volatility over the window length. Demo values: `dFloor = 1.5%`, `k = 2`. If sigma isn't available on-chain in time, use the fixed `dFloor` and say so.

Otherwise the check-in reverts with `LimitTooClose`.

**Rule B, check-in fee.** Each check-in pays 2 bps of size. It is not refunded and goes to liquidity providers through the drip (section 7).

**Why this closes the option:**
- For any adverse move smaller than `dMin`, skipping costs the full bond (2% of size), which is at least as much as the loss avoided. So the agent trades.
- Beyond `dMin`, skipping is just an ordinary limit order, which is legitimate for an uninformed trader.
- The 2 bps fee prices the remaining option.
- A judge-proof line: *"The only promises we excuse are ones a normal limit order would also excuse."*

**Rule C, one plan per base asset.** At most one active announcement per agent per base asset across all Oathbook pools (keyed by the base token). Otherwise it reverts with `AlreadyActive`. This closes the cross-pool straddle.

---

## 4. A reference price the agent cannot push (H2)

Interface `IReferencePrice { function price() view returns (uint256 p, uint256 updatedAt); }`

| Network | Source | Notes |
|---|---|---|
| Sepolia (production path) | Chainlink ETH/USD data feed (confirm the address on day 1; believed to be `0x694AA1769357215DE4FAC081bf1f309aDC325306`) | Reject a stale price if `block.timestamp - updatedAt` exceeds the heartbeat |
| Demo | `ReferenceFeed`, a labelled contract the team controls, standing in for "other venues" | Needed because the scripted demo moves the outside price. Disclose in the README |

**Running average over the window.** The hook keeps a time-weighted running total of R, updated in `beforeSwap` and by a public `poke()`. An optional keeper calls `poke()` each block during windows.

**Excuse rule v2.** If fill is under 80%, the promise is excused only if the window's average R is beyond the limit **and** the pool's average price is also beyond it. The pool price alone can't create an excuse, because R must agree.

Pushing the pool can no longer fake an excuse. It can only cost the pusher money.

---

## 5. Fee lanes v2 (H3, H4, H12)

Uniswap v4 detail that shapes this: in `beforeSwap`, `sender` is the router, not the trader. So non-announcers can't be identified one by one. Only totals and direction can be checked. v1's per-trader framing could not have been built as written.

| Lane | When it applies | Fee |
|---|---|---|
| **Oath** | Valid slice from the agent or a consented account. Slice message signed under EIP-712 with domain {name "Oathbook", version 2, chainId, verifyingContract = hook} over {announcementId, poolId, zeroForOne, amountSpecified, sliceNonce, deadline}. Inside the window, matching direction, within the slice cap and remaining size, pool price inside the limit, agent not suspended | Tier fee: T0 0.30%, T1 0.15%, T2 0.05% |
| **Promise-breaker** | Valid signature from an agent with an active or recent check-in, but the swap doesn't match its plan | 1.00% |
| **Front-run** | No valid slice, active window, same direction as the announcement, **and** the swap moves the pool price **away from R** by more than the tolerance `tau` (30 bps), **and** this swap's size or this block's total of such swaps exceeds 25% of the remaining announced size | 0.60% |
| **Normal** | Everything else, including **any swap that moves the pool toward R** (arbitrage) | 0.30% |

Notes:
- **Per-block total.** `blockSameDirVolume[poolId][block.number]` holds same-direction, away-from-R volume from non-announcers. Splitting a swap within one block no longer helps. Splitting across blocks means the front-runner carries price risk for longer, and each piece still pays if it pushes the price away from R.
- **Arbitrage is never surcharged** (H4). If the outside price rises along with an announced buy, arbitrageurs moving the pool up toward R pay the normal fee, so the pool doesn't fall behind the market.
- **Slice nonces** are tracked as `usedSliceNonce[announcementId][nonce]` (H12).

---

## 6. Scores and tiers: prove the flow was harmless (H6, H7, H13)

**Markout.** Settlement opens at `windowEnd + markoutDelay` (demo: 50 blocks). The hook tracks a volume-weighted average fill price (VWAP) for each announcement in `afterSwap`.

```
markoutBps = side * (R_at_settle - VWAP) / VWAP * 10_000      // side = +1 buy, -1 sell
```

- A positive markout means the trade "knew" where the price was going.
- `OathScore` keeps a rolling, value-weighted average markout over each agent's last 10 settled announcements.

**Tier rules:**

| Tier | Needs | Size cap |
|---|---|---|
| T0 | New agent | min(base cap, 2% of the pool's active liquidity at check-in) |
| T1 | >= 3 kept **and** kept value >= V1 **and** rolling markout <= `mMax` (30 bps) | 3x base, still capped at 5% of liquidity |
| T2 | >= 10 kept **and** kept value >= V2 **and** rolling markout <= `mMax` | 10x base, still capped at 10% of liquidity |

What happens after each outcome:
- **Kept:** bond returned, kept count and value go up, and the markout is recorded.
- **Kept but toxic** (rolling markout above `mMax`): bond returned, because nothing was broken. The tier drops one level and the event `ToxicFlow(node)` is emitted. That is pricing, not punishment: the trade was allowed, it just doesn't get the discount.
- **Excused:** bond returned, score unchanged.
- **Forfeited:** bond goes to the drip, score -2, counts as a break.

**Why this closes farming and long-term information:**
- Farming with tiny or offsetting announcements builds kept count but not kept value.
- A farmer whose trades are harmless doesn't matter anyway: harmless flow deserves the discount.
- An agent using information more than an hour old shows a positive markout and loses its tier.
- So the protocol no longer has to trust that announced trades are uninformed; it measures it.

**Griefing cap (H13).** The liquidity-based caps also stop a huge announcement from switching on the front-run lane for everyone. Read the active liquidity at check-in with `StateLibrary.getLiquidity`.

---

## 7. Settlement and payouts (H5, H10)

**`settle(id)`.** Anyone may call it once `windowEnd + markoutDelay` has passed. It only changes Book and Score state (kept, excused or forfeited; markout; tier) and never touches ENS. It sets the flag `needsSync[node] = true`.

**`syncToENS(node)`.** Anyone may call it. It writes `oath.score`, `oath.tier` and `oath.markout` through Enhanced Access Control (EAC). If the ENS write fails, only this call reverts; the bond is already settled.

**Drip to liquidity providers (H5).** Forfeited bonds and check-in fees go into `pendingDonation[poolId]`. In `afterSwap`, the hook donates `min(pendingDonation, dripCap)` per swap through `poolManager.donate`. Since this runs inside the swap's unlock, the hook must settle its own currency debt within the same callback. Spike this early. A sniper would have to stay in range across many later swaps, which makes adding liquidity just before settlement worthless.

**Fallback** if a donate from inside the hook is too fiddly: donate at settle in N chunks spread over N blocks through a keeper, and disclose the remaining just-in-time risk.

---

## 8. ENS is essential, not decorative (H8, H9)

| ENS feature | v2 job | Why removing it breaks Oathbook |
|---|---|---|
| Subnames under `oathbook-agents.eth` | One agent per subname; the score is keyed to the namehash | Reputation follows the name across wallets (ENSIP-28 consented accounts) and across pools |
| `oath.plan` text record | **The full plan**, ABI-encoded hex plus a readable line (e.g. "BUY 5 tWETH, blocks 812300-812400, limit 3,120"). The Book checks `keccak256(plan) == announcement hash` | Liquidity-provider bots and outside agents find upcoming flow by resolving names, without an indexer. This is the "discoverability" ENS judges ask for |
| `oath.score`, `oath.tier`, `oath.markout` | Written only by OathScore through EAC | **Other protocols can price an agent from its name.** Show a second pool with the same hook reading the score from ENS |
| Parent-name roll-up | `fleetBreaks[parent]` counts pruned children over the last 30 days | If 2 or more children were pruned recently, new children are locked at T0 for their first 5 announcements. Respawning costs the fleet owner real standing (H8) |
| EAC | Agent edits only `oath.plan`; Score edits only score fields; fleet owner edits address and ENSIP records | Neither the agent nor the owner can forge a score |
| ENSIP-26 / 25 / 31 | Endpoint and description, registry link, payroll agent's payment preference | Same as v1 |

ENS pitch line: *"The agent's name holds its promise before it trades and its record afterwards, and only the contracts can write the record."*

**Size limit on the plan record.** It costs gas, but it is written by the agent, not the hook, and only once per announcement. If it is too costly on ENSv2 Sepolia, write the full plan as a compact hex record and keep the readable line in the dashboard.

---

## 9. Invariants (Foundry): v1 set plus

1. No check-in with a limit closer than `dMin` to R0.
2. At most one active announcement per agent per base asset.
3. Pushing the pool price alone can never produce an excuse. Test: push the pool past the limit while R stays put, and expect a forfeit.
4. A swap that moves the pool toward R is never charged the front-run fee.
5. Same-direction swaps split within one block pay the same lane as one combined swap.
6. A slice signature can't be reused: not in another pool, not with another hook, not with a reused nonce.
7. `settle` succeeds even when the ENS write would revert; the bond is settled exactly once.
8. Total donated is never more than total forfeits plus total check-in fees.
9. An agent whose rolling markout exceeds `mMax` never holds T1 or T2.
10. No announcement exceeds its tier cap or its share of liquidity.
11. A fleet with 2 or more recent prunes can't spawn a child above T0 for its first 5 announcements.
12. Fees stay between the tier floor and 1%.

Aim for 45+ tests. Fuzz invariants 3, 5 and 8.

---

## 10. Demo v2 (3:40): every hole becomes a beat

| Time | On screen | Voice |
|---|---|---|
| 0:00-0:20 | Title; Admati and Pfleiderer (1991) plus the Hyperliquid result | "Traders who announce get better prices. We brought it to Uniswap, for AI agents." |
| 0:20-0:55 | `treasury.oathbook-agents.eth` resolved live; the **full plan read from ENS**; check-in an hour ahead with bond and fee (Etherscan) | "The plan lives in the name, before the market can move." |
| 0:55-1:15 | **Cheater 1** tries a limit 0.2% from the price: `LimitTooClose` revert | "You can't promise something you'll never have to keep." |
| 1:15-1:45 | Window opens. Slices fill at the tier fee. A split copycat pays the front-run fee. **An arbitrageur following the outside price pays the normal fee** | "Copying costs extra. Arbitrage never does." |
| 1:45-2:15 | **Cheater 2** pushes the pool past its limit to fake an excuse. The reference price didn't move: forfeit, and the bond drips to liquidity providers | "You can push our pool. You can't push the world." |
| 2:15-2:40 | **Cheater 3**, an agent with advance knowledge, keeps every promise but its markout is positive: tier drops, `ToxicFlow` | "Keeping your word isn't enough. Your flow has to be harmless, and we measure it." |
| 2:40-3:00 | A second break leads to pruning; the fleet's new child is locked at T0; a second pool reads the score straight from ENS | "Reputation lives in the name, and the whole fleet answers for it." |
| 3:00-3:30 | Measured results with and without Oathbook: honest agents' cost (bps), liquidity providers' net after markouts, front-runner profit, cheater outcomes | "Here's what actually happened." |
| 3:30-3:40 | Honest limits; repo; live link | "Say what you'll do, then do it." |

---

## 11. Build delta (what v2 costs)

| Change | Extra hours | Priority |
|---|---|---|
| `dMin` check, check-in fee, one plan per base asset | 1.5 | **Must** |
| `IReferencePrice` plus `ReferenceFeed` plus running average and excuse v2 | 3 | **Must** |
| Front-run lane v2 (direction vs R, per-block total), slice nonce | 2 | **Must** |
| Separate `settle` and `syncToENS` | 1 | **Must** |
| VWAP plus markout plus tier rules by value | 3 | **Must** (it is the headline fix) |
| Drip donations in `afterSwap` | 2.5 | Should (fallback: chunked donate) |
| Full plan in ENS plus a second pool reading the score | 2 | Should |
| Fleet roll-up lock | 1.5 | Should |
| Chainlink adapter (production path) | 1 | Could |
| Volatility-scaled `dMin` | 1 | Could (use `dFloor`) |

Must items come to **about 10.5 hours**. Should items add **about 6 hours** more.

To make room, use the v1 cut list (the cross-venue front-runner bot is now covered by `ReferenceFeed` moves; the ENSIP-31 payroll flow; Tier 2 polish). **Never cut:** H1, H2, H3/H4 and the markout. Those four are what make Oathbook hold up.

---

## 12. Honest limits v2 (README)

- The demo's reference price is a feed the team controls, standing in for other venues. The production path is Chainlink, which is slower to update. Disclose it.
- Markout over one window is noisy. Tiers use a rolling average over 10 announcements and only adjust pricing, never confiscate.
- Agents can still trade from undeclared wallets at the normal fee. Oathbook prices the declared route; it doesn't police every route.
- Front-running on other venues can't be charged here. The limit distance, the slices and the reference-based lanes cap the damage, and the demo measures it.
- Passive liquidity providers gain less than ones that reposition; this is reported separately.
- Sunshine trading is Admati and Pfleiderer (1991). Oathbook implements it on an AMM; it doesn't invent it.

---

## 13. Lines for Q&A

- **"Isn't this just reputation-based fees?"** "No. Reputation hooks price who you are. We price what you promised, enforce it with a bond, and then check the result against an outside price."
- **"What stops an informed agent?"** "Three things: an hour's lead time, a limit far enough out to be a real commitment, and markout scoring that removes the discount from any agent whose trades predict the price."
- **"Doesn't the surcharge hurt arbitrage?"** "Any swap that moves the pool toward the outside price pays the normal fee. We only surcharge swaps that push away from it in the announced direction."
- **"Why ENS?"** "The plan, the score and fleet accountability all live in the name, and a second pool reads the score from ENS without trusting us."

---

## 14. Follow-ups from the Gemini review (4 Dec)

### R1. Stale oracle prices and lag (valid)
Chainlink only updates on its heartbeat or when the price moves past a deviation threshold (often 0.5-1%). Between updates, R lags the real price. Arbitrage moving the pool toward the true price can then look like it is moving away from R and get surcharged, and a stale R can wrongly allow or deny an excuse.

Fixes:
- **Tolerance follows the oracle.** `tau = max(30 bps, oracleDeviationThreshold)`. A swap is only "moving away from R" when it leaves a band at least as wide as the feed's own noise.
- **dMin follows the oracle.** `dFloor >= 2 * oracleDeviationThreshold`. Oracle noise alone can never create an excuse.
- **Fail safe when R is stale.** If `block.timestamp - updatedAt > maxAge`, the front-run lane switches off (those swaps pay the normal fee), so no honest trader is ever surcharged on a stale price.
- **Excuse when R didn't update in the window.** If R has no fresh update inside the window, the excuse uses the pool's average price, which must be past the limit by an extra `dMin / 2`. Pushing the pool that far costs more than the bond.
- Invariant 13: with a stale R, no swap is charged the front-run fee.

### R2. Gas cost in the hooks (valid)
Fix: make the common path cheap, and publish the numbers.
- **Fast path.** `activeCount[poolId] == 0` means one storage read and the normal fee. Pools with no open window cost about the same as a plain dynamic-fee pool.
- Signature checks and the VWAP run only in the Oath lane.
- R and pool accumulators update at most once per block (on the first swap in each block).
- The drip runs only when `pendingDonation >= dripMin`, at most once per block.
- In the README: `forge snapshot` gas per lane, plus the trade size where the discount outweighs the extra gas. On an L2 it is negligible; on L1 Sepolia, state the number.

### R3. Edge cases when liquidity is thin (valid, and it hides a real bug)
- **Bug:** Uniswap v4's `donate` reverts when the current tick has no liquidity (`NoLiquidityToReceiveFees`). A drip in `afterSwap` would then **revert the user's swap**.
  - Fix: skip the drip when `getLiquidity(poolId) == 0`, and keep the balance pending.
  - Invariant 14: a pending drip can never make a swap revert.
- **Inflating the cap at check-in.** An agent could add a lot of liquidity just before check-in to raise its size cap, then remove it.
  - Fix: the hook records active liquidity once per block in `afterSwap`. The cap uses `min(L_now, smallest of the last 5 recorded values)`, and every tier keeps an absolute cap as well.
- **Liquidity drops during the window.** The cap is fixed at check-in and never re-checked during the window. Slices only check the price limit and remaining size, and settlement doesn't depend on liquidity. A slice that would fill past the limit reverts on its own price limit, as in any v4 swap.

### Claims NOT to make (Gemini overstated these)
- **"Solves LVR."** No. Loss-versus-rebalancing comes from arbitrageurs trading against stale prices. Oathbook reduces **adverse selection from informed order flow** and prices harmless flow lower. Say exactly that.
- **"No trusted party."** The demo's `ReferenceFeed` is controlled by the team. The trust-free version depends on Chainlink, so say "trust-minimised in production; demo feed labelled".
- **"Keepers earn incentives."** The spec has no keeper rewards. `poke`, `settle` and `syncToENS` are open to anyone but unpaid. Either add a small tip or don't claim it.
- **"Universal credit score across DeFi."** Too broad for a hackathon pitch. Say "any protocol can read an agent's promise-keeping record from its name", and show the second pool doing exactly that.
