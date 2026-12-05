# Oathbook

Oathbook lets a treasury agent publish a future trade plan through ENS, back it with a bond, and execute through a Uniswap v4 hook. A liquidity provider can discover the commitment and adjust its position before the trade. The demo compares trader costs and LP outcomes with and without advance notice.

**Status:** Prototype 1 passed its live Sepolia bonded-swap and refund checkpoint. Prototype 2 automates publishing, bonding, swapping, and settlement and has been verified on a Sepolia fork. Prototype 3 adds tested missed-trade settlement and agent history. Prototype 4 adds a reactive LP and reproducible comparison. Prototype 5 adds a verified, interactive Sepolia trade replay. Prototype 6 implements the v2 core: dMin and check-in fees, four fee lanes, LP payouts, markout tiers and an ENS score written back by the protocol, with a full cheater drill. Prototype 7 adds the agent fleet on ENS (subnames, prune and respawn lock, ENSIP-25/26/28/31), EIP-712 signed slices from consented accounts, a second pool priced from ENS, a liquidity size cap, window averages and an LLM planner. Prototype 8 runs it live: Chainlink ETH/USD as the reference, independent agent, keeper, arbitrage and LP bots, and a [live page](dashboard/dist/try.html) where any wallet joins as a guest agent. Agents plan with Claude or a free Gemini or Groq tier when a key is set, checked in code, with a labelled rule-based fallback. Fresh wallets on the public page were kept and refunded, or forfeited, by the keeper with nobody clicking Settle ([evidence](docs/how-it-works.md#evidence)). [Open the public judge demo](https://oathbook-judge-demo.vercel.app/).

## Build and review

- **[How it works now](docs/how-it-works.md)**: the live system, addresses, rules, evidence and limits on one page
- [Invariants and their tests](docs/invariants.md)
- [Current scope and agent guidance](AGENTS.md)
- [Prototype 1 checkpoint and quick start](docs/prototype-1.md)
- [Prototype 2 treasury agent](docs/prototype-2.md)
- [Prototype 3 missed-trade settlement](docs/prototype-3.md)
- [Prototype 4 LP comparison](docs/prototype-4.md)
- [Prototype 5 judge replay](docs/prototype-5.md)
- [Prototype 6 v2 protocol and cheater drill](docs/prototype-6.md)
- [Prototype 7 agent fleet, signed slices and ENS-priced pool](docs/prototype-7.md)
- [Prototype 8 live market: Chainlink price, always-on agents, guest trading](docs/prototype-8.md)
- [Measured results: front-runner profit, honest cost, LP net, break-even, gas per lane](docs/results.md)
- [Core specification and acceptance criteria](SPEC.md)
- [72-hour build plan, including demo video](docs/06-build-plan.md)
- [Setup and stack](docs/07-setup.md)
- [Threat model and limitations](docs/05-threat-model.md)
- [Sponsor requirements](docs/02-prizes-and-rules.md) and [submission checklist](docs/08-demo-and-submission.md)
- [Progress](PROGRESS.md), [AI usage](AI_USAGE.md), and [Uniswap feedback](FEEDBACK.md)

## Sponsor integrations

**ENSv2.** Each agent is a subname of `oathbook-agents.eth` created by the [fleet manager](src/OathFleet.sol#L81), with ENSIP-26 `agent-context` and an ENSIP-25 registry link. The plan lives only in the subname's `oath.plan` record, and the live resolver has no per-name scoping, so the fleet [writes a plan only for that subname's own agent](src/OathFleet.sol#L107). Scores are keyed by namehash; [`syncToENS`](src/OathScoreSync.sol#L29) writes `oath.score`, `oath.tier` and `oath.markout`, and [`syncFleet`](src/OathScoreSync.sol#L43) writes the parent roll-up. Repeat breakers are [pruned](src/OathFleet.sol#L116) and respawns [start locked at T0](src/OathScore.sol#L121). Agents list extra wallets with [ENSIP-28 consent](src/OathFleet.sol#L132) and set [ENSIP-31 payment preferences](src/OathFleet.sol#L148). A second pool [prices agents from their ENS `oath.tier`](src/OathHookLogic.sol#L132) without trusting OathScore.

**Uniswap v4.** The hook [prices each swap in one of four lanes](src/OathHook.sol#L91): Oath by tier, promise-breaker, [front-run with same-block totals](src/OathHookLogic.sol#L63), and normal for any swap toward the reference. Slices can be [EIP-712 signed](src/OathHook.sol#L227) by the agent or a consented account. The hook keeps a [time-weighted pool price for window checkpoints](src/OathHook.sol#L181), [per-block liquidity readings for the size cap](src/OathHookLogic.sol#L166), and [donates forfeits to in-range LPs](src/OathHook.sol#L168) (also via [`poke`](src/OathHook.sol#L155)). The bond book [checks the ENS plan, `dMin` and the bond](src/OathBook.sol#L245) and [settles against the outside reference and the window average](src/OathBook.sol#L338). The reactive LP [verifies the bonded announcement before repositioning](src/ReactiveLiquidity.sol#L55). See [Prototype 7](docs/prototype-7.md) for the fleet drill and [Prototype 6](docs/prototype-6.md) for the lane and cheater results.

The scripted drills use a labelled team-operated reference feed; the live market uses Chainlink ETH/USD. Both use test tokens. [Measured results](docs/results.md) label every number as controlled, fork drill or live, and `npm run results` regenerates them. In a controlled run, the front-run lane cut a copier's profit from +138 to +108 bps when the announced trade moved the pool about 2%. In a pool three times deeper, it turned a +6 bps profit into a 24 bps loss. Announcing pays for itself only above a break-even size, and never at T0.

## Planning history

The [planning disclosure](docs/planning/README.md) records the earlier design work and the unresolved Classic-track eligibility question. The [v2 specification](docs/reference/SPEC_v2.md) and v2.2 report in [docs/reports](docs/reports/) are design references.

Code is provided under the [MIT license](LICENSE).
Guest trading is deployed on public Sepolia. [Open the guest dashboard](https://oathbook-judge-demo.vercel.app/try.html) or inspect the [addresses and setup receipts](deployments/sepolia-live.json). The first contract deployment confirmed in block 12274601. The manifest starts indexing one block earlier. Run `npm run compare:lp` to reproduce the controlled fills, modeled trader costs and outside-pool price drift. The 4.986 bps drift comes from a scripted 0.25-token response. See the [guest runbook](docs/prototype-8.md).
