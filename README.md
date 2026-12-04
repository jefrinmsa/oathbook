# Oathbook

Oathbook lets a treasury agent publish a future trade plan through ENS, back it with a bond, and execute through a Uniswap v4 hook. A liquidity provider can discover the commitment and adjust its position before the trade. The demo compares trader costs and LP outcomes with and without advance notice.

**Status:** Prototype 1 passed its live Sepolia bonded-swap and refund checkpoint. Prototype 2 automates publishing, bonding, swapping, and settlement and has been verified on a Sepolia fork. Prototype 3 adds tested missed-trade settlement and agent history. Prototype 4 adds a reactive LP and reproducible comparison. Prototype 5 adds a verified, interactive Sepolia trade replay. [Open the public judge demo](https://oathbook-judge-demo.vercel.app/).

## Build and review

- [Current scope and agent guidance](AGENTS.md)
- [Prototype 1 checkpoint and quick start](docs/prototype-1.md)
- [Prototype 2 treasury agent](docs/prototype-2.md)
- [Prototype 3 missed-trade settlement](docs/prototype-3.md)
- [Prototype 4 LP comparison](docs/prototype-4.md)
- [Prototype 5 judge replay](docs/prototype-5.md)
- [Core specification and acceptance criteria](SPEC.md)
- [72-hour build plan, including demo video](docs/06-build-plan.md)
- [Setup and stack](docs/07-setup.md)
- [Threat model and limitations](docs/05-threat-model.md)
- [Sponsor requirements](docs/02-prizes-and-rules.md) and [submission checklist](docs/08-demo-and-submission.md)
- [Progress](PROGRESS.md), [AI usage](AI_USAGE.md), and [Uniswap feedback](FEEDBACK.md)

## Sponsor integrations

**ENSv2.** A live Sepolia agent name publishes the plan with scoped edit permissions. The LP discovers the plan by name and verifies its bonded commitment before acting.

**Uniswap v4.** The hook [selects the swap fee](src/OathHook.sol#L30) and [records the fill](src/OathHook.sol#L49). The bond book [verifies the ENS plan and locks the bond](src/OathBook.sol#L139) and [settles the commitment](src/OathBook.sol#L181). The reactive LP [verifies the bonded announcement before repositioning](src/ReactiveLiquidity.sol#L55). See the [Prototype 1 Sepolia receipts](docs/prototype-1.md) for a completed bonded swap and refund. The [Prototype 5 judge demo](https://oathbook-judge-demo.vercel.app/) includes the verified LP reaction and settlement.

The core uses a labelled team-operated reference feed and test tokens. Comparative results will describe the simulated scenarios and their limits.

## Planning history

The [planning disclosure](docs/planning/README.md) records the earlier design work and the unresolved Classic-track eligibility question. The [v2 specification](docs/reference/SPEC_v2.md) and v2.2 report in [docs/reports](docs/reports/) are design references.

Code is provided under the [MIT license](LICENSE).
