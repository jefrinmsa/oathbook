# Oathbook: Complete Project Report

Version 2.2, 4 Dec 2026 (v2.2 adds the third-review fixes in section 0). Version 2 replaced "Sunshine: Complete Project Report" (3 Dec). The project was renamed from Sunshine to Oathbook. The mechanism has been hardened against 16 attacks and edge cases.

---

## 0. What changed in v2.2 (third review)

| # | Issue | Fix |
|---|---|---|
| K1 | **Settlement timing could be gamed.** The markout used `R_at_settle`, and anyone can call `settle` whenever they like, so a keeper could pick a flattering moment. | The markout price is observed at a **fixed time** `tObs = windowEndTime + markoutDelay`. `settle(id, roundId)` must pass the **first oracle round at or after `tObs`**: the contract checks `round.updatedAt >= tObs` and `previousRound.updatedAt < tObs`. The caller can't choose the price. If no round lands within `tObs + heartbeat`, the markout is not counted (the stale-R rule). Section 7. |
| K2 | **A cheaper fee is not a cheaper trade.** At T1 the fee drops 15 bps, but the check-in fee, gas, bond capital and any leak from announcing all eat into it. T0 gets no discount at all. | A break-even rule and chart (section 2.1). The demo shows paired runs on the same order and price path, with and without an announcement: the trader's **total** cost and the LPs' net. We claim "cheaper above size S*", never "always cheaper". |
| K3 | **The ENS fallback weakened the ENS case.** Mirroring a Book-side record into ENS makes ENS decorative. | `oath.plan` in ENS is the **only** source of the plan. The check-in reads it on chain and stores only its hash. Pools and ENS share one chain (Sepolia) so the read is direct. The mirrored fallback is removed; if the day-1 read fails, the ENS prize is dropped rather than faked. Section 8. |
| K4 | **Prior art (Amino Hooks) is close.** | Novelty claim narrowed: Oathbook's new piece is a **dated, bonded, public promise of a specific future trade**, which gives LPs time to reposition, then a reputation another pool can read. Bonded identity and post-swap markouts are not claimed as new. Section 4. |
| K5 | **Announcing can move prices on other venues**, which this hook can't stop. | Stated as an honest limit. Measured as `leakBps` in the paired runs (pre-window drift on a second, unhooked pool) and included in S*. |
| K6 | **Pre-kickoff designs.** The From Scratch rule covers "no prior project code, designs or assets". The Sunshine report predates kickoff. | Commit all pre-kickoff planning documents under `docs/planning/` with their original dates, list them in the README, and ask ETHGlobal in Discord whether planning docs count as designs. Build nothing from them before an answer, beyond what the rule allows. |

---

## 1. What Oathbook is

Oathbook is sunshine trading for AI agents on Uniswap v4. Agents write their trade plans into their ENS names in advance, check them in on-chain with a bond, and get cheaper swaps when they keep their word. A contract checks each promise against an outside price the agent cannot move. After the trade, it measures whether the flow was actually harmless.

**One-line pitch:** Swear your trade before you make it. Agents that keep their word pay less.

**Video line:** This agent told everyone what it would trade, an hour early. It paid less, and the liquidity providers earned more. Three agents tried to cheat it, and the contracts caught all three.

**The core idea:** a trade that was planned and locked in before the market moved can't be based on what the market does next. Oathbook makes that lock-in verifiable and checks it twice:

- **Before:** the plan sits in the agent's ENS name, is checked in on-chain at least an hour before its window, carries a bond, and must set a limit far enough from the price to be a real commitment.
- **After:** settlement checks the promise against an outside reference price, and a markout measures whether the agent's trades predicted the price. Only flow that is both promised and proven harmless keeps the discount.

**Event:** ETHGlobal Agentic Markets (online). Hacking runs Thu 3 Dec 22:30 IST to Sun 6 Dec 22:30 IST. Finalist judging is Mon 7 Dec.

**Target prizes:** Uniswap "Build with Uniswap" and ENS "Best Integration of AI Agents with ENSv2". Neither overlaps with the team's flagship entry, Doomsday (Hedera).

**Network:** Sepolia, where Uniswap v4 and ENSv2 both run, so the whole system lives on one chain.

**Name:** Oathbook. The npm name was free on 4 Dec; check GitHub before the first commit.

---

## 2. The problem and the economics behind it

Liquidity providers can't tell harmless agent trades from informed ones, so everyone pays fees priced for the worst case.

- A growing share of agent trades carries no secret information: treasury rebalancing, payroll conversions, scheduled buys, converting received payments into a preferred asset.
- Liquidity providers can't see that. A large trade from an anonymous address might come from someone who knows the price is about to move. Providers lose money to those informed traders and set fees to cover it.
- So honest agents overpay, and providers keep losing to the informed traders they can't separate out.

**What economics says:** sunshine trading (Admati and Pfleiderer, 1991) shows that announcing trades in advance reduces adverse selection, attracts liquidity and lowers execution costs. A 2026 study of Hyperliquid (Barone and Lillo, cited in the v1 report) finds that while large visible time-spread orders are active, displayed depth rises on the side that absorbs them.

**The gap:** that evidence comes from order books. Nobody has built verifiable, bonded announcements into an AMM, tied them to agent identity, and priced swaps by whether the promise was kept and the flow proved harmless. Uniswap v4 hooks and ENSv2 records make that possible on one chain.

**What Oathbook does not claim:** it does not solve loss-versus-rebalancing (LVR), which comes from arbitrage against stale prices. It reduces adverse selection from informed order flow and charges proven-harmless flow less.

---

### 2.1 When announcing actually saves money (break-even, K2)

For a trade of size `S` (USD) at tier `T`:

```
saving(S) = S x (30 bps - fee_T) - S x 2 bps (check-in) - G (gas: check-in + extra settle cost)
            - S x 2% x r x t (bond capital cost) - S x leakBps
S* = G / (fee saving - 2 bps - leakBps)        // break-even size; bond capital cost is ~0 for hours-long locks
```

| Tier | Fee saving vs normal | Net of check-in | S* on L1 Sepolia-like gas (G ~ $9) | S* on an L2 (G ~ $0.05) |
|---|---|---|---|---|
| T0 (new agent) | 0 bps | -2 bps | never (an onboarding cost) | never |
| T1 | 15 bps | 13 bps | about $6,900 (if leakBps = 0) | about $40 |
| T2 | 25 bps | 23 bps | about $3,900 | about $22 |

So Oathbook pays for recurring, mid-size flow on a cheap chain, and the first 3 announcements (T0) cost the agent money. Both points go in the README. `leakBps` is measured, not assumed: if it exceeds about 13 bps, T1 stops paying, and we say so.

## 3. How it works, in plain language

Think of a market stall that gives a discount to customers who order ahead and actually turn up, charges a no-show fee to those who don't, and later checks whether a "regular" was quietly reselling with inside knowledge.

1. **Write the plan in your name.** The agent writes its plan into its ENS name: which pool, buy or sell, how much, when, and the worst price it will accept.
2. **Check in early, with a deposit.** The agent registers the plan on-chain at least an hour before the window, locks a bond (2% of size) and pays a tiny check-in fee. The worst price must be at least 1.5% away from the current reference price; a promise you'd never have to keep isn't accepted.
3. **Trade inside the plan, pay less.** During the window the agent trades in signed slices. Every slice that matches the plan pays the agent's tier fee.
4. **Trade outside the plan, pay more.** If the agent trades differently than it promised, it pays a surcharge.
5. **Copycats pay more; arbitrage never does.** Others who push the pool price away from the outside price, in the same direction as an announcement and in size, pay extra. Anyone moving the pool toward the outside price pays the normal fee.
6. **Liquidity providers prepare.** They read upcoming plans straight from ENS names and add liquidity where the trade will land.
7. **Settle up.**
   - Kept the plan (at least 80% filled): bond returned.
   - Skipped because the outside price really went past the limit: excused, bond returned.
   - Skipped for no good reason: the bond goes to liquidity providers, paid out a little on each later swap.
8. **Prove it was harmless.** Fifty blocks after the window, a markout checks whether the agent's fills predicted the price. Agents whose trades keep predicting it lose their discount tier (but not their bond).
9. **Earn trust slowly, lose it fast.** New agents start with no discount. Discounts grow with kept value and harmless markouts. Agents that break promises twice lose their ENS subname, and if a fleet loses several agents, its new agents start locked at the bottom.

The only way to get cheap trades is to say what you'll do, early, do it, and have it turn out not to be inside information.

---

## 4. Prior work and what is new

ENS plus Uniswap is a crowded combination. Oathbook prices a bonded promise, verified after the trade, not an identity.

| Work | What it does | How Oathbook differs |
|---|---|---|
| Admati and Pfleiderer (1991) | Theory of sunshine trading | Oathbook implements it on an AMM, with enforcement |
| Hyperliquid evidence (Barone and Lillo 2026, per v1) | Visible order plans attract depth | Order book, not AMM; no enforcement |
| Amino Hooks (HackMoney 2026) | Bonded agent identity, risk-adjusted Uniswap fees and a post-swap markout-style check: **the closest prior art** | Oathbook's only new piece is the dated, bonded, public promise of a specific future trade (LPs can reposition before it), plus a record a second pool reads. We don't claim bonds or markouts as new |
| ToxicFlow Passport | Post-swap markout to detect toxic flow | Oathbook combines a bonded pre-commitment with the markout; neither alone is enough |
| ProofOfPool (Lisbon 2026) | Fee tiers per wallet from behaviour | Oathbook's discount is earned per announcement, with bonds for no-shows |
| World ID fee hooks | Lower fee for verified humans | Oathbook rewards announced intent, not who you are |
| allowance.eth (ENS prize, New York 2026) | Spending policy stored on an ENS identity | Oathbook stores a binding, bonded trade plan and a contract-written score |
| Agentic Trade Router, Rebalancheese, MoltQore | Swap preferences or strategies in ENS records | Those are preferences; Oathbook's records are commitments that are checked |
| Uniswap v4 TWAMM hook | Executes long orders over time | Oathbook makes the plan public and verifiable in advance, and prices fees by it |

No sunshine-trading Uniswap hook with ENS announcements was found (ETHGlobal showcase and web search, 3-4 Dec; not exhaustive).

**README line:** "Sunshine trading is an established idea in market microstructure (Admati and Pfleiderer, 1991). Oathbook is, as far as we found, its first implementation as a Uniswap v4 hook, with ENS-based agent commitments and markout verification."

---

## 5. Actors

| Actor | What it is | What it does |
|---|---|---|
| Announcing agents | LLM agents with subnames under `oathbook-agents.eth` (treasury, payroll, DCA) | Write plans to their ENS record, check in with a bond, trade in slices |
| Fleet owner (human) | Owns the parent name through FleetManager | Spawns and prunes subnames, sets delegations |
| Liquidity-provider bots | Concentrated-liquidity managers (one reactive, one passive) | Read plans from ENS and reposition toward the absorbing side |
| Cheater bots (labelled) | Tight-limit ghost, pool pusher, informed agent, split copycat | Try to abuse the protocol; each should fail on-chain |
| Arbitrage bot | Keeps the pool near the reference price | Stands in for other venues |
| Reference feed | `ReferenceFeed` in the demo (team-controlled, labelled); Chainlink ETH/USD in production | Supplies the outside price R |
| Oathbook contracts | OathBook, OathHook, OathScore, FleetManager, OathRouter | Check-ins, fee lanes, settlement, markouts, scores, pruning, payouts to liquidity providers |

---

## 6. The full protocol

### The loop

```
ANNOUNCE  bonded, >= 300 blocks ahead, limit >= dMin from R, 2 bps fee, full plan in ENS
   -> TRADE    signed slices in the Oath lane get the tier fee
   -> SETTLE   after the window: kept / excused (judged on R) / forfeited
   -> MARKOUT  after a 50-block delay: did the fills predict R?
   -> SCORE    tier = kept value AND harmless markout; synced to ENS; rolled up to the parent
   -> PRUNE    repeat breakers lose the subname; a fleet's prune record limits new children
```

### Happy path

1. **Plan.** The agent builds an announcement: pool, direction, size, window start and end, price limit, slice cap, nonce.
2. **Publish.** The agent writes the full plan to its ENS text record `oath.plan` (ABI-encoded hex plus a readable line). Enhanced Access Control (EAC) lets it edit only this record.
3. **Check in.** The agent calls `OathBook.announce(node, announcement)` with the bond and fee. The Book checks that:
   - the name resolves to the caller;
   - `keccak256(oath.plan)` equals the announcement hash;
   - the window starts at least 300 blocks (about an hour) later;
   - the limit is at least `dMin` from the reference price R0;
   - the agent has no other active plan on the same base asset;
   - the size fits both the tier cap and the liquidity cap.

   It records R0 and the check-in block, and caches the agent's consented accounts (ENSIP-28).
4. **Prepare.** Liquidity-provider bots resolve names, read new plans and add liquidity on the absorbing side before the window.
5. **Trade.** Inside the window, the agent swaps in slices through OathRouter, which passes `{announcementId, sliceNonce, deadline, signature}` in the hook data. Matching slices pay the tier fee. The hook tracks the fill and the volume-weighted average fill price (VWAP).
6. **Settle.** After `tObs` (window end plus the markout delay), anyone calls `OathScore.settle(id, roundId)` with the first oracle round at or after `tObs`: the outcome (kept, excused or forfeited), the markout, and the tier. It never touches ENS.
7. **Sync.** Anyone calls `syncToENS(node)`, which writes `oath.score`, `oath.tier` and `oath.markout` through EAC. If the ENS write fails, only this call fails.
8. **Prune.** After 2 unexcused breaks in the last 10 announcements, FleetManager revokes the subname. If the fleet has 2 or more prunes in the last 30 days, a replacement is locked at tier 0 for its first 5 announcements.

### Failure paths

| Case | Result |
|---|---|
| Check-in fewer than 300 blocks before the window | `LeadTooShort` |
| ENS plan doesn't match, or the name doesn't resolve to the caller | `NotAnnounced` / `NotNameOwner` |
| Limit closer than `dMin` to R0 (the free option) | `LimitTooClose` |
| Second active plan on the same base asset, in any Oathbook pool | `AlreadyActive` |
| Size above the tier cap or the liquidity cap; bond too small | `OverTier` / `OverLiquidityCap` / `BondTooSmall` |
| Agent swaps against its own plan | Promise-breaker lane (1.00%) |
| Agent skips while R stayed inside the limit | Bond forfeited and paid out to liquidity providers over later swaps; score -2 |
| Agent pushes the pool past its limit to fake an excuse | Fails: the excuse needs R to be past the limit too |
| R had no update during the window | Excuse uses the pool's average price, which must be past the limit by an extra `dMin/2` |
| Large same-direction swap by someone else that pushes the pool away from R | Front-run lane (0.60%) |
| Same, split into small swaps within one block | Counted together per block, so same result |
| Swap that moves the pool toward R (arbitrage) | Normal fee, always |
| R is stale | Front-run lane switches off; normal fee |
| Agent keeps promises but its trades predict the price | Bond returned; tier drops; `ToxicFlow` event |
| Many tiny announcements to farm a tier | Tiers need kept value, not count |
| Liquidity added just before check-in to raise the size cap | Cap uses the lowest of the last 5 per-block liquidity readings |
| Reused slice signature (another pool, deployment or nonce) | Rejected |
| Spam announcements | Each needs a bond and a fee; spam costs money |
| Pruned agent returns under a new subname | Tier 0; locked there if the fleet has a prune record |
| Agent trades from an undeclared wallet | Normal fee; no discount and no protection |

---

## 7. Contracts, fee lanes, bonds, scoring and data formats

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

---

## 8. ENS integration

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

---

## 9. Uniswap v4 integration and agents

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

---

## 10. Sponsor fit

### ENS: Best Integration of AI Agents with ENSv2 ($2,000 / $1,500 / $1,000 / $500)

| ENS asks for | Oathbook delivers |
|---|---|
| ENS obviously improves identity or discoverability, not cosmetic | Plan, check-in, score and fleet all live in the name; a second pool reads scores from ENS |
| Names registered on Sepolia or mainnet, resolving | Parent and agent subnames on Sepolia |
| Functional demo with no hard-coded values | Everything resolved live |
| Working live demo link (video alone won't qualify) | Dashboard on Vercel |
| Fleet as a subtree; an evolutionary loop that prunes and regrows | Pruning, respawn, fleet-level lock |
| Enhanced Access Control delegation | Agent edits only its plan; the scoring contract edits only scores |
| MCP or A2A discovery, registry link, accounts with consent, payment preferences | ENSIP-26, 25, 28 and 31 |

### Uniswap: Build with Uniswap ($1,500 / $1,000 / $500)

| Uniswap asks for | Oathbook delivers |
|---|---|
| Build on or integrate the Uniswap stack | v4 dynamic-fee hook with four lanes, direction tests against a reference price, per-block totals, VWAP markouts, forfeit payouts through `donate` |
| Public repo with open-source code | Yes |
| FEEDBACK.md plus the developer feedback form | On the checklist |
| README pointing to contracts and lines | On the checklist, including a `forge snapshot` gas table per lane |

**How it stands apart:**

- Past ENS-and-Uniswap projects use ENS to say who an agent is. Oathbook uses ENS to publish what an agent will do, before it does it.
- It turns that promise into fee pricing, checked against an outside price and verified afterwards by markout.
- The demo shows three attacks failing on-chain.

**Prize split across the team:** Doomsday takes Hedera Smartest DeFi; Oathbook takes Uniswap and ENS. Settle any other team entry on ENS or Uniswap (for example Countersign, Cuckoo or Sealbid) before submission so they don't compete.

---

## 11. Threat model: all holes and fixes

| # | Attack or edge case | Severity | Fix |
|---|---|---|---|
| H1 | Free option through a self-set tight limit | Critical | `dMin` from R0 plus a 2 bps fee |
| H2 | Pushing the pool to fake an excuse | High | Excuse requires R past the limit as well |
| H3 | Splitting swaps to dodge the front-run lane | High | Per-block total |
| H4 | Front-run lane charging honest arbitrage | High | Swaps toward R always pay the normal fee |
| H5 | Just-in-time liquidity sniping forfeited bonds | Medium | Paid out over later swaps |
| H6 | Farming tiers with tiny or offsetting announcements | Medium | Tiers by kept value; caps tied to liquidity |
| H7 | Trading on information older than the lead time | Medium | Markout-gated tiers |
| H8 | Endless fresh subnames | Medium | Fleet roll-up lock |
| H9 | ENS looks optional | Medium | Full plan in ENS; second pool reads the score |
| H10 | ENS write failure locking a bond | Medium | `settle` and `syncToENS` are separate |
| H11 | Straddle across two pools | Low | One active plan per base asset |
| H12 | Slice signature replay | Low | Domain and nonce binding |
| H13 | Huge announcement griefing others | Low | Liquidity cap |
| R1 | Stale oracle or lag | Medium | `tau` and `dMin` scale with the oracle's deviation; front-run lane off when R is stale; pool fallback with extra margin |
| R2 | Gas cost of the hook | Medium | Fast path; once-per-block updates; signatures only in the Oath lane; published gas table |
| R3 | No liquidity in range makes `donate` revert (**a real bug**) and inflating the cap with liquidity | Medium | Skip payout when there is no liquidity; cap uses the lowest of recent readings |

---

## 12. Invariants (Foundry, 45+ tests, fuzz 3, 5, 8 and 14)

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

## 13. Demo script (3:40)

**The wow moment:** an honest agent pays less, and three cheaters fail on-chain one after another, each for a different reason. Pre-record the drills and label them; keep the dashboard live.

| Time | On screen | Voice |
|---|---|---|
| 0:00-0:20 | Title; Admati and Pfleiderer plus the Hyperliquid result | "Traders who announce get better prices. We brought it to Uniswap, for AI agents." |
| 0:20-0:55 | `treasury.oathbook-agents.eth` resolved live; full plan read from ENS; check-in an hour ahead with bond and fee (Etherscan) | "The plan lives in the name, before the market can move." |
| 0:55-1:15 | Cheater 1 tries a limit 0.2% from the price: `LimitTooClose` | "You can't promise something you'll never have to keep." |
| 1:15-1:45 | Window opens; slices fill in the Oath lane; a split copycat pays the front-run fee; an arbitrageur following R pays the normal fee | "Copying costs extra. Arbitrage never does." |
| 1:45-2:15 | Cheater 2 pushes the pool past its limit to fake an excuse; R didn't move; bond forfeited and paid out to liquidity providers | "You can push our pool. You can't push the world." |
| 2:15-2:40 | Cheater 3 keeps every promise but its markout is positive: tier drops, `ToxicFlow` | "Keeping your word isn't enough. Your flow has to be harmless, and we measure it." |
| 2:40-3:00 | Second break, so the subname is pruned; the new child is locked at T0; a second pool reads the score from ENS | "Reputation lives in the name, and the whole fleet answers for it." |
| 3:00-3:30 | Paired runs (same order, same price path) and the break-even chart (S* by tier, measured leakBps). Measured results with and without Oathbook: honest cost (bps), liquidity providers' net after markouts, front-runner profit, cheater outcomes, gas per lane | "Here's what actually happened." |
| 3:30-3:40 | Honest limits; repo; live link | "Swear your trade. Keep your word." |

**Video rules (ETHGlobal):**

- 2-4 minutes, at least 720p.
- Your own voice: no text-to-speech or AI voiceover.
- No speed-up; no phone recording.
- Intro under 20 seconds; at most 4 bullets per slide.

**Headline number:** fill it only from real runs, never estimate it.

---

## 14. Build plan (72 hours, v2)

H0 = Thu 3 Dec 22:30 IST. Submit by Sun 6 Dec 20:30 IST, leaving a 2-hour buffer. The one-hour lead time means every Sepolia run has to be scheduled ahead.

| Hours | Work | Exit check |
|---|---|---|
| H0-H4 | Repo, SPEC.md, AI_USAGE.md. Spikes: a contract reading an ENSv2 text record on Sepolia; a subname plus one EAC delegation; a dynamic-fee v4 hook overriding the fee; a Chainlink ETH/USD read; `donate` from inside `afterSwap`; `StateLibrary.getLiquidity` | One overridden-fee swap and one ENS read on Etherscan |
| H4-H18 | OathBook (dMin, fee, base-asset lock, liquidity cap), OathHook (lanes v2, R and pool averages, per-block volume, VWAP, fast path, guarded payouts), OathScore (settle, markout, tiers, sync), FleetManager, OathRouter, ReferenceFeed; Foundry tests and invariants | 45+ tests green |
| H18-H26 | Deploy two pools with the hook; liquidity; a fleet of three subnames with delegations; first full announce -> trade -> settle -> markout -> sync | Oath-lane and front-run swaps linked |
| H26-H38 | Agents: announcers, 4 labelled cheaters, a reactive liquidity provider, an arbitrage bot anchored to R; hourly scheduled runs (sleep in between) | All four cheater outcomes on-chain |
| H38-H46 | Dashboard on Vercel: ENS records live, pool vs R, live fee lanes, prune and respawn, second-pool score read | Live, non-localhost link |
| H46-H56 | Measured runs with and without Oathbook on Sepolia; a labelled local-fork sweep for statistics; `forge snapshot` gas table | Results table filled |
| H56 | Feature freeze | -- |
| H56-H68 | README (architecture, prior work, limits, lines of code, gas), FEEDBACK.md, Uniswap feedback form, video in your own voice | Video uploaded |
| H70 | Submit; check every link logged out | Submitted |

### Fallbacks

| When | If | Then |
|---|---|---|
| H4 | A contract can't read ENSv2 text records | Drop the ENS prize; keep Uniswap (no decorative mirror, K3) |
| H4 | EAC can't scope a single record | A small resolver-side contract enforces the one-record rule (disclose) |
| H4 | v4 not usable on Sepolia | Another testnet with v4, with the check-in reading a mirrored ENS snapshot (disclose) |
| H4 | `donate` from `afterSwap` too fiddly | Chunked donate at settlement through a keeper (disclose the sniping risk) |
| H4 | Chainlink unusable | ReferenceFeed only, labelled; Chainlink adapter becomes roadmap |
| H24 | One-hour lead time too slow for testing | Lead time is a constructor parameter: short on the local fork, one hour on Sepolia |
| H36 | Liquidity-provider bots too complex | One reactive bot that adds a fixed range ahead of each window |

**Cut list, in order:**

1. ENSIP-31 payroll conversions
2. Passive liquidity-provider bot
3. Volatility-scaled `dMin` (use the fixed floor)
4. Chainlink adapter (keep ReferenceFeed)
5. Fleet roll-up lock
6. Payouts inside the swap (switch to the chunked fallback)

**Never cut:** lead-time check-in, `dMin` and the fee, the R-based excuse, lanes v2 (direction plus per-block), markout-gated tiers, EAC delegations, `oath.plan` in ENS, pruning, the second pool reading the score, measured results, and the honesty section.

---

## 15. Setup, stack and accounts

Everything runs on Sepolia and free tiers, so the budget is $0.

**Do first:**

- Get Sepolia test ETH for every key.
- Register `oathbook-agents.eth` on ENSv2 Sepolia.
- Find the official v4 PoolManager and helper addresses on Sepolia, and the Chainlink ETH/USD feed address (believed to be `0x694AA1769357215DE4FAC081bf1f309aDC325306`; confirm).
- Check that `oathbook` is free on GitHub.
- Create the public repo; commit SPEC.md and AI_USAGE.md first.

**Accounts (all free):** one LLM API key for plan drafting (for example Gemini through Google AI Studio), a Sepolia RPC, Vercel.

**Wallets, one key per role:** fleet owner, each announcer and its consented accounts, liquidity-provider bots, cheater bots, arbitrage bot, ReferenceFeed operator, deployer. Keys go in a `.env` listed in `.gitignore`.

| Part | Choice |
|---|---|
| Contracts | Foundry; Uniswap v4-core and v4-periphery (HookMiner); ENS contracts; Chainlink interface |
| Language | TypeScript (Node), pnpm workspaces |
| Chain access | viem (ENS resolution and contract calls) |
| Agents | `apps/agents`: announcers, cheaters, liquidity providers, arbitrage |
| Scheduler | `apps/scheduler`: plans runs an hour ahead; keeper for `poke`, `settle` and `syncToENS` |
| Dashboard | `apps/dashboard`: Next.js on Vercel, live ENS resolution |

**Rules that can disqualify you:**

- All project work starts after kickoff; disclose libraries and starter kits.
- Commit often; a few large commits or a missing history can disqualify.
- Document AI-generated or AI-assisted files in AI_USAGE.md; commit specs and prompts.

---

## 16. Risks, honest limits and claims not to make

### Risks

| Risk | Mitigation |
|---|---|
| On-chain ENSv2 reads or single-record EAC don't work | H0-H4 spike; fallbacks above |
| `donate` from the hook is fiddly or reverts | Liquidity guard; chunked fallback |
| Oracle lag or staleness | `tau` and `dMin` scale with the oracle; fail safe to the normal fee; pool fallback with extra margin |
| Gas eats the discount on small trades | Fast path; published gas table and break-even trade size |
| Results look staged | Label all bots; report reactive and passive liquidity providers separately; publish every run's transactions |
| Scope (about 10.5 extra must-have hours versus v1) | Cut list above; must-have items first |

### Honest limits (put these in the README)

- Announcing can move prices on other venues; we measure that leak (`leakBps`) on an unhooked pool and include it in the break-even size. T0 announcements cost money; savings start at T1 above S*.
- The demo reference feed is team-operated where Chainlink has no feed; it's labelled, and the markout uses Chainlink wherever one exists.

- The demo's reference price is a team-controlled feed standing in for other venues. Production uses Chainlink, which updates more slowly; Oathbook is trust-minimised only on that path.
- Markout over one window is noisy, so tiers use a rolling average over 10 and only adjust pricing.
- Agents can still trade from undeclared wallets at the normal fee. Oathbook prices the declared route; it doesn't police every route.
- Front-running on other venues can't be charged here. The limit distance, slices and lanes cap the damage, and the demo measures it.
- Passive liquidity providers gain less than ones that reposition; this is reported separately.
- The market is simulated with labelled bots on Sepolia; part of the statistics come from a labelled local fork.
- Describe the ENSIPs exactly as the ENS docs describe their status.
- Sunshine trading is Admati and Pfleiderer (1991). Oathbook implements it; it doesn't invent it.

### Claims not to make

- "Solves LVR". It reduces adverse selection from informed flow.
- "No trusted party". The demo feed is the team's.
- "Keepers earn incentives". They don't, unless a tip is added.
- "Universal credit score across DeFi". Say "any protocol can read an agent's promise-keeping record from its name", and show the second pool.

---

## 17. Submission checklist

- [ ] Parent name and agent subnames on Sepolia, resolving live; `oath.plan` readable
- [ ] EAC delegations shown working: the agent edits only its plan; the scoring contract edits only scores
- [ ] `LimitTooClose` revert linked
- [ ] Oath-lane, promise-breaker, front-run (including a split copycat) and normal swaps linked; an arbitrage swap in the normal lane
- [ ] A forfeited bond after a pool push with R unmoved, and an excused skip, linked
- [ ] A `ToxicFlow` tier downgrade linked
- [ ] A pruned subname, a locked respawn, and a second pool reading a score from ENS, linked
- [ ] Live, non-localhost demo link with no hard-coded values
- [ ] Measured results table (headline number from real runs only) and a gas table per lane
- [ ] Public repo with frequent commits; README with setup, architecture, prior work, limits, and lines of code
- [ ] AI_USAGE.md, FEEDBACK.md, Uniswap developer feedback form
- [ ] Video 2-4 min, own voice, at least 720p
- [ ] Partner picks: Uniswap, ENS
- [ ] Every link checked while logged out

---

## 18. Showcase text (paste-ready)

**Short:** AI agents swear trades in their ENS name ahead of time, bond them, and swap cheaper on Uniswap.

**Long:**

Liquidity providers can't tell harmless agent trades from informed ones, so everyone pays fees priced for the worst case. Market-microstructure research shows that announcing trades in advance reduces this problem. Oathbook brings that idea to Uniswap v4 for AI agents.

An agent writes its plan into its ENS name and checks it in on-chain at least an hour ahead, with a bond, a small fee, and a price limit far enough out to be a real commitment. A dynamic-fee hook does three things during the window:

- it charges matching swaps a lower fee;
- it surcharges an agent that trades against its own plan;
- it charges extra to copycats that push the pool away from the outside price. Arbitrage always pays the normal fee.

After the window, the promise is judged against an outside reference price, so pushing the pool can't fake an excuse. Then a markout checks whether the agent's trades predicted the price. Only flow that is both promised and proven harmless keeps the discount.

Using ENSv2's Enhanced Access Control, agents can edit only their plan, and only the scoring contract can write their score. A second pool reads that score straight from ENS. Repeat promise-breakers lose their subname, and their fleet answers for it. Swear your trade. Keep your word.

---

## 19. Q&A lines

- **"Isn't this just reputation-based fees?"** "No. Reputation hooks price who you are. We price what you promised, enforce it with a bond, and then verify the result against an outside price."
- **"What stops an informed agent?"** "Three layers: the one-hour lead time, a limit far enough out to be a real commitment, and markout scoring that removes the discount from any agent whose trades predict the price."
- **"Doesn't the surcharge hurt arbitrage?"** "Any swap toward the outside price pays the normal fee, and if the oracle is stale the surcharge switches off."
- **"What about gas?"** "Pools with no open window cost one storage read. The full table per lane is in the README."
- **"Why ENS?"** "The plan, the score and the fleet's accountability live in the name, and a second pool reads the score from ENS without trusting us."

---

## 20. Revision notes

| Version | Change |
|---|---|
| v1 (3 Dec, as Sunshine) | Original design, including fixes from the 3 Dec external review |
| v2 (4 Dec) | Renamed to Oathbook. Fixed H1-H13 (free option, pushing the pool, split front-running, arbitrage surcharge, JIT sniping, score farming, long-term information, endless fresh names, ENS looking optional, stuck settlement, straddles, signature replay, griefing) |
| v2.1 (4 Dec) | After the Gemini review: oracle lag and staleness rules (R1), a gas fast path and published gas table (R2), a fix for `donate` reverting with no liquidity plus the liquidity-inflation fix (R3), and the list of claims not to make |
