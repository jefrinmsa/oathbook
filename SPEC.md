# Oathbook core specification

One autonomous treasury agent, one test USDC/WETH Uniswap v4 pool on Sepolia, one reactive LP, ENS discovery, and a live dashboard. The [build plan](docs/06-build-plan.md) defines the review schedule.

1. The owner sets allowed assets, budget, and price limits. Validate independently of agent-generated output and account for trade, bond, and fees.
2. The agent publishes an ENS plan containing pair, direction, amount, window, and price limit. Register its matching commitment before the window and escrow the bond.
3. The LP resolves the agent name and verifies the commitment before changing liquidity. A matching, authorized fill can receive eligible pricing. Record actual fills for settlement.
4. Resolve each bond exactly once. Return it for a kept commitment or valid price excuse. Forfeit an unexcused miss. If required reference data is still missing after a bounded wait, refund without reputation credit.
5. Show real testnet actions and clearly label the scripted reference feed. Compare runs with the same order, starting LP capital, reference path, and a same-fee control.

Acceptance requires balance checks on settlement, a rejected out-of-budget plan and unauthorized ENS edit, fee evidence from actual swaps, and reproducible trader and LP results. Exact timing and fill parameters are settled before implementing settlement. Fleet management, a second pool, complex surcharges, and a live oracle are stretch work.
