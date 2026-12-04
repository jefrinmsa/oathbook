# Oathbook project guidance

## Current hackathon scope

Four builders are starting from an empty codebase with a 72-hour window that includes development, testing, demo video production, and submission. Build one treasury agent and one Sepolia pool, with a live ENS plan, a bonded commitment, Uniswap v4 hook pricing, settlement, one reactive liquidity provider, and a live dashboard with a reproducible baseline comparison.

The agent acts within owner-set limits. The demo uses a labelled scripted reference feed. If required price data remains unavailable after a bounded wait, refund the bond without reputation credit. A live oracle, fleet management, a second pool, and complex surcharge lanes are stretch work.

Start with the hook and ENS integration checks, then complete a local bonded swap and refund. Add agent automation, settlement cases, LP comparison, and the testnet dashboard in that order. Follow the active schedule in docs/06-build-plan.md. The broader design below is reference material. Record actual AI contributions under the tool that made them.

## Imported design reference

Oathbook: sunshine trading for AI agents on Uniswap v4. Agents announce their trades in their ENS name ahead of time, post a bond, and get cheaper swaps for keeping their word. Entry for ETHGlobal Agentic Markets (hacking 3 Dec 22:30 IST to 6 Dec 22:30 IST). Its own team; Doomsday, Omertà and Rialto Syndicate are separate teams.

- Prizes: Uniswap "Build with Uniswap" and ENS "Best Integration of AI Agents with ENSv2".
- Chain: Sepolia (Uniswap v4 and ENSv2).
- Stack: Foundry plus v4-core/v4-periphery plus ENS contracts; TypeScript (pnpm workspaces, viem) for agents and the scheduler; Next.js dashboard on Vercel.
- Contracts: OathBook, OathHook, OathScore, FleetManager, OathRouter. ENS parent `oathbook-agents.eth`; text records `oath.plan`, `oath.score`, `oath.tier`, `oath.markout`.
- Docs: start at `README.md`; `docs/01-09` run from basic to advanced; full report in `docs/reports/` (v2.2); earlier spec in `docs/reference/SPEC_v2.md`.

## Key decisions
- Price limit must sit at least `dMin` from the reference price at check-in, plus a 2 bps check-in fee (closes the free option).
- The excuse uses an outside reference price, not only the pool's own price.
- The front-run fee applies only to swaps that push the pool away from the reference price; arbitrage always pays the normal fee.
- Tiers require kept value and a harmless rolling markout.
- `settle` and `syncToENS` are separate calls; forfeited bonds drip to liquidity providers.
- v2.2: markout at fixed `tObs` (first oracle round at or after it); break-even S*; ENS is the only home of the plan (no mirror); novelty narrowed against Amino Hooks.

## Commands
To be added once the repo is scaffolded (`forge test`, `pnpm dev`).
