# Prototype 3 missed-trade settlement

The bond book settles each commitment once. A completed matching swap returns the bond and increments fulfilled history. For a missed trade, the book reads a labelled, team-operated quote keyed by pool, direction, and the exact close timestamp. The on-chain pool price is not used for this decision.

| Result | Rule | Bond | History |
|---|---|---|---|
| Filled | Matching swap completed | Returned | Fulfilled +1 |
| Excused | A timely close quote implies less than the promised minimum output | Returned | Excused +1 |
| Forfeited | A timely close quote implies at least the promised minimum output | Sent to the configured recipient | Missed +1 |
| Neutral refund | Required quote is unavailable after the grace deadline | Returned | Unverifiable +1 only; no fulfillment or excuse credit |

Before or at the grace deadline, a missing quote leaves the bond pending. A quote published exactly at the deadline counts. Quotes published later, or for a different observation timestamp or direction, cannot substitute. The publisher controls the simulated price and can submit the exact historical observation during the grace period. This prototype does not claim oracle independence or use the design report's proposed window average.

## Reproduce

Run `npm test -- --offline --match-contract MissedTradeTest -vvvv` to see actual token movements, outcome events, and history checks for the three cases. The sample trade spends 10 test USD with a 9 test WETH minimum and uses 15 minutes of grace. The feed rate is raw output per raw input, scaled by 1e18. The equality boundary is executable, so 0.9 qualifies as a valid market for this plan.

For a new deployment, deploy the scripted feed with the intended publisher address, then have the book owner call `configureSettlement(feed, recipient, graceSeconds)` before the first commitment. The book locks these parameters once configured or used. Settle after the trade window with `settle(plan)`; any account may request settlement, and recipients are determined by the contract. The previously deployed Prototype 1 book cannot be upgraded in place. No new public deployment or forfeiture was performed for this checkpoint.

Verification includes the exact price boundary, unauthorized publication, immutable quotes, stale and late data, the grace boundary, ledger history and actual balances, and repeated settlement for each outcome. The regressions also cover a successful swap and refund using the real ENS resolver and PoolManager on a Sepolia fork.
