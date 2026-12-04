# Oathbook: Design and mechanism

Part 3 of 9 in the Oathbook documentation. Start at the project's `README.md` if you're new.

## Prior work and what is new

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

## Actors

| Actor | What it is | What it does |
|---|---|---|
| Announcing agents | LLM agents with subnames under `oathbook-agents.eth` (treasury, payroll, DCA) | Write plans to their ENS record, check in with a bond, trade in slices |
| Fleet owner (human) | Owns the parent name through FleetManager | Spawns and prunes subnames, sets delegations |
| Liquidity-provider bots | Concentrated-liquidity managers (one reactive, one passive) | Read plans from ENS and reposition toward the absorbing side |
| Cheater bots (labelled) | Tight-limit ghost, pool pusher, informed agent, split copycat | Try to abuse the protocol; each should fail on-chain |
| Arbitrage bot | Keeps the pool near the reference price | Stands in for other venues |
| Reference feed | `ReferenceFeed` in the demo (team-controlled, labelled); Chainlink ETH/USD in production | Supplies the outside price R |
| Oathbook contracts | OathBook, OathHook, OathScore, FleetManager, OathRouter | Check-ins, fee lanes, settlement, markouts, scores, pruning, payouts to liquidity providers |

## The full protocol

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

**Next:** [Technical specification (advanced)](04-technical-spec.md)
