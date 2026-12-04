# Prototype 6: Oathbook v2 protocol

Prototype 6 brings the contracts up to the core of the v2.2 report. It adds honest check-in rules, four fee lanes, LP payouts, scoring with markouts and tiers, and an ENS score written back by the protocol. Then it runs every scenario in one drill on a Sepolia fork.

## What changed

| Area | Behaviour | Code |
|---|---|---|
| Check-in | Needs a reference price no older than one hour. The worst acceptable rate must sit at least `dMin` (1.5%) below it, or check-in reverts with `LimitTooClose`. The book records R0. | [`OathBook.commit`](../src/OathBook.sol#L260), [`OathBookLogic.checkIn`](../src/OathBookLogic.sol#L96) |
| Check-in | The bond is 2% of the plan's value, with the prototype's 1 USD minimum. A non-refundable 2 bps fee is queued for LPs. `checkInCost` quotes both. | [`checkInCost`](../src/OathBook.sol#L252) |
| Check-in | Named errors: `LeadTooShort`, `NotNameOwner`, `NotAnnounced`, `UnknownPool`, `ReferenceStale`, `AlreadyActive`, `OverTier`. There is one active plan per agent per pool. | [`OathBook`](../src/OathBook.sol#L90) |
| Fills | Exact-input slices up to the plan size. Each slice must meet the limit pro rata. Filling 80% or more keeps the promise. | [`recordFill`](../src/OathBook.sol#L312) |
| Excuse | Both the outside reference at window close and the average of pool observations during the window must be past the limit. Pushing the pool alone never excuses. Missing reference data still refunds without credit. | [`OathBookLogic.outcome`](../src/OathBookLogic.sol#L129), [`OathHook.observe`](../src/OathHook.sol#L157) |
| Fee lanes | **Oath** (tier fee: T0 0.30%, T1 0.15%, T2 0.05%), **promise-breaker** (1%), **front-run** (0.6%) and **normal** (0.3%). | [`beforeSwap`](../src/OathHook.sol#L81) |
| Front-run lane | Applies during an announced window to same-direction swaps that are not moving the pool toward the reference by more than `tau` (30 bps), once the swap or its block's same-direction total exceeds 25% of the remaining announced size. It switches off when the reference is stale. | [`_publicLane`](../src/OathHook.sol#L187) |
| LP payouts | Forfeited bonds and check-in fees drip to in-range LPs through `donate`, at most once per block. With no liquidity in range they wait. A payout can never revert a swap. | [`drip`](../src/OathHook.sol#L136) |
| Score | Kept, excused, forfeited and neutral counts; score +1 per kept trade and −2 per forfeit; kept value. | [`OathScore.recordOutcome`](../src/OathScore.sol#L95) |
| Markout | Measured at the fixed time `tObs` (window close plus delay), using only the reference quote keyed at `tObs`. A quote not published within the grace period is not counted. The rolling markout is value-weighted over the last 10 measured trades. | [`recordMarkout`](../src/OathScore.sol#L133) |
| Tiers | T1 needs 3 kept trades and 5 USD kept value; T2 needs 10 and 50 USD. A rolling markout above 30 bps means T0 and emits `ToxicFlow`. The bond is never taken for it. Size caps are 1×, 3× and 10× the base cap. | [`tier`](../src/OathScore.sol#L177) |
| ENS | `syncToENS` writes `oath.score`, `oath.tier` and `oath.markout`. It is separate from `settle`. The ENSv2 resolver grants OathScore only those three records, and the agent keeps only `oath.plan`. | [`syncToENS`](../src/OathScore.sol#L199) |

**Deployment size.** Sepolia caps a transaction at 2^24 gas (EIP-7825), and contract code currently costs about 1,580 gas per byte there. That allows roughly 10 KB of runtime code per contract. OathBook keeps its external interface but delegates the ENS plan check, check-in pricing, settlement outcome, trader registration and flow bookkeeping to the linked library [`OathBookLogic`](../src/OathBookLogic.sol). Pool observations live in the hook ([`observe`](../src/OathHook.sol#L157)). The build uses `via_ir` with `optimizer_runs = 1`. Measured deploy gas on Sepolia: OathBook 15.7M, OathBookLogic 8.5M, hook factory 13.7M. Deploy scripts link the library with [`scripts/link.mjs`](../scripts/link.mjs). Tests read time with `vm.getBlockTimestamp()`, because the IR pipeline can cache `block.timestamp` across `vm.warp` within a test.

The `Plan` struct and the router's `swapCommitted` are unchanged, so the treasury agent, LP runner, judge server and dashboard keep working. Wallet flows approve `checkInCost` (bond plus fee) and fall back to `bondAmount` for the deployed prototype books.

## Tests

```sh
npm run build
npm test                                   # 48 Foundry tests (60 runs including inherited suites)
node --test test/*.test.mjs                # agent policy and trade-window tests
```

| Suite | Covers (report §12 invariants) |
|---|---|
| [CheckInRules](../test/CheckInRules.t.sol) | Tight-limit ghost, fuzzed `dMin` boundary (2), notice (1), name owner, stale reference, unknown pool, bond sizing and fee, one active plan (12), slices and the 80% rule (7) |
| [FeeLanes](../test/FeeLanes.t.sol) | Split copycat (5), large copy, opposite direction, fuzzed arbitrage toward R (4), stale R (15), promise-breaker, router misuse, payout with no liquidity (14), forfeit donation (8), fuzzed fee bounds (16) |
| [ScoreAndCheaters](../test/ScoreAndCheaters.t.sol) | Tier 1 discount, informed agent and `ToxicFlow` (10), pool pusher on a real pool (3), excused market move, fixed-time markout, tier cap (11), ENS write-back with scoped grants (9) |
| [MissedTrade](../test/MissedTrade.t.sol) | Excused, forfeited and missing-data outcomes, quote boundary fuzz, pool push without a reference move |

## Drill on a Sepolia fork

```sh
anvil --fork-url <Sepolia RPC> --chain-id 11155111   # or node_modules/@foundry-rs/anvil-*/bin/anvil
npm run build
npm run drill:v2                                      # writes dashboard/dist/drill.json
```

The drill deploys the v2 stack against the official Sepolia PoolManager and the live `oathbook-agents.eth` ENSv2 resolver, impersonating the owner and agent. Every step is a mined fork transaction. The [dashboard](../dashboard/dist/index.html#drills) renders the result. Results from the committed run:

| Scenario | Result |
|---|---|
| Honest trades 1–3 (T0) | Oath lane at 30 bps; bond returned; markout −49 bps; T1 after the third |
| ENS sync | `oath.score` 3, `oath.tier` T1, `oath.markout` −49, read back through the Universal Resolver |
| Cheater 1: tight-limit ghost | Check-in with a 0.2% limit reverted with `LimitTooClose` |
| Cheater 4: split copycat | Two 0.6 USD slices in one block: 30 bps, then 60 bps |
| Arbitrage | After a 2% outside move, a same-direction swap of 75% of the remaining size paid 30 bps |
| Promise-breaker | The agent swapping against its own plan paid 100 bps; no fill recorded |
| Honest trade 4 (T1) | Oath lane at 15 bps; kept |
| Cheater 2: pool pusher | Pool pushed 15% past the limit with the reference unchanged: bond forfeited; score −2; bond donated to in-range LPs on the next swap |
| Cheater 3: informed agent | Kept, but the reference at `tObs` sat 10% below its fill: rolling markout 125 bps, `ToxicFlow`, T0; ENS now reads `T0` |
| Payouts | 1.0028 USD queued, 1.0028 USD donated |

Average gas per swap (including router overhead): Oath 242k, normal 205k, front-run 214k, promise-breaker 151k.

## Deploy on Sepolia

1. Build, start `npm run wallet:sepolia`, and open `http://localhost:4179/?profile=v2` in the MetaMask browser. The v2 profile deploys a two-minute-notice book. The owner signs the token, book library, book, router, factory, hook, pool and liquidity steps. Then the owner signs the feed, OathScore, pool registration, two reference prices and three ENS grants. The LP wallet deploys and seeds its position.
2. A reference price must be published within an hour before each check-in and at the window opening (for the front-run lane). For a missed trade, it must also be published at the window close; for a kept trade, at `tObs` (window close + 10 minutes) for the markout. The scripted feed's publisher is the owner.
3. Run the treasury agent and LP runners as in [Prototype 5](prototype-5.md). After settlement, anyone can call `OathScore.recordMarkout(id)` once the `tObs` quote exists, then `syncToENS(agent)`.

## Limits and differences from the v2.2 report

- The reference is the labelled scripted feed, which the team controls. Production would use Chainlink, which updates more slowly.
- One ENS identity (`oathbook-agents.eth`) plays each scripted role in turn in the drill. Fleet subnames, pruning and respawn locks (FleetManager) are not built.
- The router authenticates the plan's trader as the sender. EIP-712 signed slices and consented extra accounts (ENSIP-28) are not built.
- The pool-side excuse check averages observations that anyone can record during the window (`OathHook.observe`), not a time-weighted pool average. The front-run lane tracks one aggregate window per pool and direction. When several plans overlap, the window is their union.
- An unbonded swap's first slice in a block pays the normal fee when it alone is under the 25% threshold. Only later same-block slices see the combined total.
- One active plan per agent per **pool** (the report says per base asset across pools; there is one pool).
- The tier cap uses a fixed base cap; the liquidity-based cap is not built. No second pool reads scores yet.
- Drill transaction hashes exist only on the local fork. The public Sepolia replay in Prototype 5 still uses the prototype contracts until the v2 stack is deployed with the steps above.
