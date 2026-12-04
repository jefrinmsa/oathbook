# Prototype 4 reactive liquidity and comparison

The LP runner resolves the agent name, reads its current plan, and checks the approved pool, registered bond, trading window, and LP gas limits. The owner-funded liquidity contract independently matches the ENS record against the commitment. It moves its broad position into a tighter, direction-aware range before the trade. Each commitment can trigger this position once.

## Reproduce the comparison

Run `npm run compare:lp -- --offline` with the pinned Solidity compiler already installed. One Foundry snapshot supplies the same initialized pool, LP inventory and starting position to three independent runs. Each executes a 10-token input order in the same direction against the same flat 1:1 scripted reference path. The measured LP starts with 100 units in each asset. The background position is unchanged. Announced trades both use the bonded route and settle after the window. The ordinary-fee route still records the committed fill and refunds the bond.

| Scenario | Swap fee | Tokens received | Trader cost | LP net |
|---|---:|---:|---:|---:|
| No announcement | 30 bps | 9.920546 | 0.090527 | +0.034118 |
| Announcement and repositioning, same fee | 30 bps | 9.936976 | 0.169102 | -0.004743 |
| Announcement and repositioning, discount | 15 bps | 9.951877 | 0.154199 | -0.014676 |

Trader cost is input paid minus output marked at the scripted reference plus measured call gas. LP net is the change in the value of the LP's inventory after withdrawing its position, less measured call gas. The measured calls use a fixed assumed conversion of 0.0000001 input tokens per gas unit. Fixture setup, common initial funding, approval transactions, intrinsic gas, and operational costs are outside these measurements. The bonded cases include publication, commitment and settlement call gas. The LP cases include closing the position and, when applicable, repositioning. These are simulation results, not live transaction costs or fee revenue estimates. Repositioning improved execution at the same fee, but neither participant recovered the extra call cost in this scenario.

## Run the LP against a deployment

Deploy the current hook, router and book together for the two eligible fee routes. Deploy `ReactiveLiquidity` with the approved manager, book and pool key. Fund its address with the two demo ERC-20 tokens and have its owner call `seed`. This LP uses fixed prototype ranges and is meant for the controlled test pool.

Create a local policy JSON with `name`, `lp`, `book`, `poolId`, `liquidity` (18-decimal liquidity units), `maxGas` (whole gas units) and `maxFeeGwei`. Run `npm run lp:sepolia -- <policy.json> --check` to inspect one current plan. In broadcast mode the runner polls until it sees an eligible announcement, submits one LP transaction and waits for confirmation. It uses the LP owner signer configured locally in `OATHBOOK_LP_PRIVATE_KEY`. The contracts enforce the commitment, clock, matching record and one-use rules independently of the runner.

The Solidity suite passed locally and against the deployed ENS resolver and PoolManager on a Sepolia fork. The fork uses fresh prototype contracts and token fixtures. The live LP runner and new contracts have not been deployed or broadcast on public Sepolia.
