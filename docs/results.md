# Results

Generated 2026-12-05T18:10:27.369Z by `npm run results` ([script](../scripts/results.mjs)). Every number is labelled by its source:

- **Controlled**: Foundry runs with the same order, price path and liquidity, with and without Oathbook ([test/Results.t.sol](../test/Results.t.sol), [test/LiquidityComparison.t.sol](../test/LiquidityComparison.t.sol)).
- **Fork drill**: the published drills on a Sepolia fork, with a labelled scripted reference price.
- **Live**: the always-on Sepolia market priced by Chainlink, read at block 12277413 (2026-12-05T18:10:00.000Z).

## Summary

| Measure | Without Oathbook | With Oathbook | Source |
|---|---|---|---|
| Front-runner profit, announced trade moves the pool ~2% (bps of its trade) | +138.47 | +108.27 | Controlled |
| Front-runner profit, pool 3x deeper (bps) | +6.19 | -23.81 | Controlled |
| Honest agent cost when front-run, 1x pool (bps vs reference) | 186.91 | 172.12 | Controlled |
| Honest execution cost, no front-runner (bps vs reference) | 79.45 | 48.12 (discount), 63.02 (equal fee) | Controlled |
| Honest total cost including modelled gas (bps) | 99.86 | 180.04 | Controlled |
| LP net after markout, before gas (bps of LP capital) | 1.98 | 1.67 | Controlled |
| LP net after markout and modelled gas (bps of LP capital) | 1.72 | -0.4 | Controlled |
| Pre-window drift on an unhooked pool (leakBps) | — | 4.986 | Controlled |
| Kept plans: execution cost vs Chainlink at each fill (bps) | — | mean 212.44 over 4 plans (range 4.26 to 320.93) | Live |
| Kept plans: cost vs Chainlink at check-in, incl. market moves (bps) | — | mean 318.86 (range 4.26 to 533.2) | Live |
| Bonded flow: LP fees + donations - markout cost (oUSD) | — | 0.21 + 2.018 - (-1.9) = 4.128 | Live |

Reading the front-run rows: the front-run lane charges a same-direction copy 60 bps instead of 30, and buying back toward the reference pays the normal 30. That costs the front-runner the extra fee on every attempt. When an announced trade moves a thin pool by about 2%, front-running still pays, just less. In a pool about 3x deeper it turns from a small profit into a loss. The surcharge is a fee, not a ban.

## Front-runner profit by pool depth (controlled)

| Pool depth | Front-runner, plain 0.3% pool | Front-runner, Oathbook | Honest agent cost, plain | Honest agent cost, Oathbook |
|---|---|---|---|---|
| 1x | +138.47 bps | +108.27 bps | 186.91 bps | 172.12 bps |
| 2x | +39.26 bps | +9.2 bps | 108.98 bps | 94.09 bps |
| 3x | +6.19 bps | -23.81 bps | 82.77 bps | 67.84 bps |
| 5x | -20.24 bps | -50.21 bps | 61.72 bps | 46.76 bps |

Fees charged: front-run 30 bps on the plain pool, 60 bps on Oathbook (front-run lane); buy-back 30 bps; the honest agent 30 bps plain, 15 bps in the Oath lane.

## Paired runs: honest trader and LP (controlled)

| Scenario | Fee | Execution cost | Total cost with modelled gas | LP net before gas | LP net after gas | Trader gas | LP gas |
|---|---|---|---|---|---|---|---|
| No announcement | 30 bps | 79.45 bps | 99.86 bps | 1.98 bps | 1.72 bps | 204,081 | 53,013 |
| Announcement, equal fee | 30 bps | 63.02 bps | 194.57 bps | 2.16 bps | 0.08 bps | 1,315,475 | 415,719 |
| Announcement, discount | 15 bps | 48.12 bps | 180.04 bps | 1.67 bps | -0.4 bps | 1,319,177 | 415,719 |

Announcing improves the fill (the reactive LP prepares and the Oath lane is cheaper) but adds check-in and settlement gas. On a 10-token trade that gas outweighs the saving, which is why the break-even size matters.

## Break-even trade size

| Tier | Fee saving | Controlled, flat outside price (tokens) | Controlled, with measured leak (tokens) | Live gas at 20 gwei, with leak (USD) | Live gas at 0.01 gwei, with leak (USD) |
|---|---|---|---|---|---|
| T0 | 0 bps | never | never | never | never |
| T1 | 15 bps | 86 | 139 | 70,004 | 35 |
| T2 | 25 bps | 48 | 62 | 31,144 | 15.57 |

S* = extra gas cost / (fee saving - 2 bps check-in - leak). Controlled extra gas: 1,115,096 units. Live commit + settle gas: 2,062,878 units; ETH at $1,359.84 (Chainlink). T0 has no discount, so announcing at T0 always costs money.

## Gas and fee per lane

| Source | Lane | Swaps | Fee | Average gas per swap transaction |
|---|---|---|---|---|
| Fork drill v2 | Oath | 5 | 30 / 15 bps | 242,299 |
| Fork drill v2 | Normal | 3 | 30 bps | 204,580 |
| Fork drill v2 | Front-run | 2 | 60 bps | 214,200 |
| Fork drill v2 | Promise-breaker | 1 | 100 bps | 150,862 |
| Fork drill v3 | Oath | 7 | 30 / 15 bps | 306,253 |
| Fork drill v3 | Normal | 3 | 30 bps | 241,546 |
| Fork drill v3 | Front-run | 2 | 60 bps | 225,900 |
| Fork drill v3 | Promise-breaker | 1 | 100 bps | 184,766 |
| Live | Normal | 18 | 30 bps | 336,361 |
| Live | Oath | 6 | 30 bps | 634,220 |

Gas is per transaction and includes the router and, for agents, the window checkpoint where it happens in the same call.

## Outcomes

| Source | Scenario | Outcome |
|---|---|---|
| Fork drill v2 | Honest trade 1 (T0) | Kept |
| Fork drill v2 | Honest trade 2 (T0) | Kept |
| Fork drill v2 | Honest trade 3 (T0) | Kept |
| Fork drill v2 | Honest trade 4 (T1) and market | Kept |
| Fork drill v2 | Cheater 2: pool pusher | Forfeited |
| Fork drill v2 | Cheater 3: informed agent | Kept |
| Fork drill v3 | Treasury trade 1 (T0) | Kept |
| Fork drill v3 | Payroll breaks its promise (1 of 2) | Forfeited |
| Fork drill v3 | DCA breaks its promise (1 of 2) | Forfeited |
| Fork drill v3 | Treasury trade 2: consented wallet slice | Kept |
| Fork drill v3 | Payroll breaks its promise (2 of 2) | Forfeited |
| Fork drill v3 | DCA breaks its promise (2 of 2) | Forfeited |
| Fork drill v3 | Treasury trade 3 and market | Kept |
| Fork drill v3 | Treasury trade 4 on pool B (ENS-priced) | Kept |
| Fork drill v3 | Respawned payroll trades while locked | Kept |
| Fork drill v3 | Cheater: informed agent (treasury) | Kept |
| Fork drill v3 | Cheater: pool pusher (payroll2 on pool B) | Forfeited |

### Live kept plans

| Trader | First fill (UTC) | Cost vs Chainlink at fill | Cost vs Chainlink at check-in |
|---|---|---|---|
| guest | 2026-12-05 11:41 | 4.26 bps | 4.26 bps |
| guest | 2026-12-05 11:57 | 255.06 bps | 255.06 bps |
| treasury | 2026-12-05 17:01 | 269.51 bps | 482.91 bps |
| dca | 2026-12-05 17:02 | 320.93 bps | 533.2 bps |

A cost far above the pool fee means the pool had not yet followed a Chainlink move when the plan filled. The arbitrage bot moves the pools to Chainlink every 10 minutes; before the always-on loop started (5 December, about 17:10 UTC) the bots ran only when started by hand, so pools could lag Chainlink by a few percent.

Live market since block 12274600: 7 bonded plans (2 by guests): 4 kept, 2 forfeited, 0 excused, 0 neutral refunds, 1 pending. 4 markouts recorded, mean -221.5 bps. Forfeits and check-in fees donated to LPs: 2.018 oUSD.

## Assumptions

- Controlled runs value tokens at the scripted reference price (1 output per input) and charge 0.0000001 test tokens per gas unit.
- The front-runner sells 3 tokens ahead of a 10-token announced sell in the same block and buys back after it; pool depth is a multiple of the seeded liquidity (1000e18 in ticks -600 to 600).
- Break-even sizes use the controlled gas difference or the live Sepolia commit and settle gas, with assumed gas prices of 20 gwei (an L1) and 0.01 gwei (an L2) at the live Chainlink ETH price; bond carrying cost is taken as zero.
- Live execution cost compares each kept plan's fills with the Chainlink round in effect at each fill (pool fee, price impact, and any gap between the pool and Chainlink), weighted by fill size; a second figure uses the Chainlink rate at check-in and so also includes the market's move before the fill.
- Live LP figures cover bonded flow: Oath-lane fees plus donated forfeits and check-in fees, minus each kept plan's recorded markout times its fill value (a negative markout cost means the price moved against the trader afterwards, which LPs gain).
