# Results

Generated 2026-12-06T09:08:10.137Z by `npm run results` ([script](../scripts/results.mjs)). Every number is labelled by its source:

- **Controlled**: Foundry runs with the same order, price path and liquidity, with and without Oathbook ([test/Results.t.sol](../test/Results.t.sol), [test/LiquidityComparison.t.sol](../test/LiquidityComparison.t.sol)).
- **Fork drill**: the published drills on a Sepolia fork, with a labelled scripted reference price.
- **Live**: the always-on Sepolia market priced by Chainlink, read at block 12281374 (2026-12-06T09:07:00.000Z).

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
| Kept plans filled after the arbitrage fixes: cost vs Chainlink at fill (bps) | — | mean 30.77 over 19 (the T0 fee is 30) | Live |
| Kept plans, all fills: execution cost vs Chainlink at each fill (bps) | — | mean 74.89 over 26 plans (range 4.26 to 320.93) | Live |
| Kept plans: cost vs Chainlink at check-in, incl. market moves (bps) | — | mean 78.23 (range -83.28 to 533.2) | Live |
| Bonded flow: LP fees + donations - markout cost (oUSD) | — | 1.041 + 19.122 - (-1.0334) = 21.1964 | Live |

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
| T1 | 15 bps | 86 | 139 | 62,012 | 31.01 |
| T2 | 25 bps | 48 | 62 | 27,589 | 13.79 |

S* = extra gas cost / (fee saving - 2 bps check-in - leak). Controlled extra gas: 1,115,096 units. Live commit + settle gas: 1,776,150 units; ETH at $1,399.07 (Chainlink). T0 has no discount, so announcing at T0 always costs money.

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
| Live | Normal | 55 | 30 bps | 292,540 |
| Live | Oath | 31 | 15 / 30 bps | 500,076 |
| Live | Promise-breaker | 4 | 100 bps | 335,911 |
| Live | Front-run | 2 | 60 bps | 547,411 |

Gas is per transaction and includes the router and, for agents, the window checkpoint where it happens in the same call.

## Outcomes

Settled bonds only. Scenes that never reach settlement (the tight limit rejected at check-in, the surcharged copycat, arbitrage) appear in the lane table above and in the fleet drill scenes on the dashboard.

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
| payroll | 2026-12-05 17:21 | 216.65 bps | 216.65 bps |
| guest | 2026-12-05 18:32 | 148.18 bps | 30.4 bps |
| guest | 2026-12-05 18:31 | 147.92 bps | 30.13 bps |
| dca | 2026-12-05 19:47 | 30.14 bps | -83.28 bps |
| treasury | 2026-12-05 20:48 | 10.59 bps | 30.41 bps |
| guest | 2026-12-05 21:00 | 30.55 bps | 30.55 bps |
| guest | 2026-12-05 21:00 | 30.27 bps | 30.27 bps |
| dca | 2026-12-05 23:15 | 30.14 bps | -72.7 bps |
| payroll | 2026-12-06 00:36 | 30.95 bps | 130.06 bps |
| guest | 2026-12-06 00:29 | 30.41 bps | 30.41 bps |
| treasury | 2026-12-06 01:01 | 31.14 bps | 31.14 bps |
| dca | 2026-12-06 02:30 | 30.13 bps | 30.13 bps |
| guest | 2026-12-06 02:39 | 30.23 bps | 30.23 bps |
| treasury | 2026-12-06 05:21 | 30.13 bps | -78.98 bps |
| guest | 2026-12-06 05:31 | 30.53 bps | 30.53 bps |
| dca | 2026-12-06 05:51 | 30.13 bps | 30.13 bps |
| guest | 2026-12-06 05:49 | 31.06 bps | 31.06 bps |
| guest | 2026-12-06 06:07 | 31.6 bps | 31.6 bps |
| guest | 2026-12-06 06:24 | 15.27 bps | 15.27 bps |
| guest | 2026-12-06 07:42 | 51.31 bps | 51.31 bps |
| guest | 2026-12-06 07:42 | 49.93 bps | 49.93 bps |
| payroll | 2026-12-06 07:58 | 30.13 bps | 133.31 bps |

A cost far above the pool fee means the pool had not yet followed a Chainlink move when the plan filled. Before the always-on loop started (5 December, about 17:10 UTC) the bots ran only when started by hand, and until about 18:15 UTC each arbitrage swap was capped at 3 oWETH, so pools lagged Chainlink by a few percent. The two guest fills at 18:31 came 12 seconds after Chainlink published a 1.5% move, before the next arbitrage run: against Chainlink at check-in they cost about the 30 bps fee. Since about 19:00 UTC arbitrage runs every 2 minutes.

Live market since block 12274600: 47 bonded plans (32 by guests): 26 kept, 19 forfeited, 0 excused, 0 neutral refunds, 2 pending. 25 markouts recorded, mean -7.44 bps. Forfeits and check-in fees donated to LPs: 19.122 oUSD.

## Assumptions

- Controlled runs value tokens at the scripted reference price (1 output per input) and charge 0.0000001 test tokens per gas unit.
- The front-runner sells 3 tokens ahead of a 10-token announced sell in the same block and buys back after it; pool depth is a multiple of the seeded liquidity (1000e18 in ticks -600 to 600).
- Break-even sizes use the controlled gas difference or the live Sepolia commit and settle gas, with assumed gas prices of 20 gwei (an L1) and 0.01 gwei (an L2) at the live Chainlink ETH price; bond carrying cost is taken as zero.
- Live execution cost compares each kept plan's fills with the Chainlink round in effect at each fill (pool fee, price impact, and any gap between the pool and Chainlink), weighted by fill size; a second figure uses the Chainlink rate at check-in and so also includes the market's move before the fill.
- Live LP figures cover bonded flow: Oath-lane fees plus donated forfeits and check-in fees, minus each kept plan's recorded markout times its fill value (a negative markout cost means the price moved against the trader afterwards, which LPs gain).
