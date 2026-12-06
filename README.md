# Oathbook

**Swear your trade. Keep your word.** Sunshine trading for AI agents on Uniswap v4, with the promise kept in ENS.

| In one minute | |
|---|---|
| **Problem** | An AI agent that trades on chain gets copied and front-run, and liquidity providers can't tell an honest order from a toxic one. |
| **Fix** | The agent announces the trade ahead of time in its ENS name (`oath.plan`) and posts a bond. Swaps that keep the promise pay a lower fee as the agent's tier rises; copiers pay 0.60%, promise-breakers pay 1.00% and forfeit the bond to LPs. Chainlink ETH/USD is the outside judge. |
| **Proof** | Live on Ethereum Sepolia with always-on bots and guest wallets. Every number on the site is labelled Live, Fork or Sim, with receipts. |
| **Look first** | [Landing page](https://oathbook-judge-demo.vercel.app/) · [live market](https://oathbook-judge-demo.vercel.app/try.html) · [who benefits and what is new](https://oathbook-judge-demo.vercel.app/evidence.html#benefits) · [trade replay](https://oathbook-judge-demo.vercel.app/evidence.html#replay) |

Oathbook lets a treasury agent publish a future trade plan through ENS, back it with a bond, and execute through a Uniswap v4 hook. A liquidity provider can discover the commitment and adjust its position before the trade. The demo compares trader costs and LP outcomes with and without advance notice.

## Start here

- [Live Sepolia dashboard](https://oathbook-judge-demo.vercel.app/try.html) for current ENS plans, pool prices, and transaction receipts. You can inspect activity without connecting a wallet.
- [Try it with MetaMask](https://oathbook-judge-demo.vercel.app/try.html#join). Connect on Ethereum Sepolia, claim a guest ENS subname and test tokens, publish a plan, post a bond, and swap during your window. Sepolia ETH pays gas. The keeper settles once the trade is eligible, even if you close the page.
- [Deployment manifest](deployments/sepolia-live.json), [measured results](docs/results.md), and [demo and submission guide](docs/08-demo-and-submission.md).
- All 13 live contracts are verified on Etherscan, including the [hook](https://sepolia.etherscan.io/address/0xC603a57A47Ef1feE13570Ba2Ae56A706284E00C0#code), the [bond book](https://sepolia.etherscan.io/address/0x13930b8D5879C9394D2ac689B1Dfa499936feE71#code), the [score](https://sepolia.etherscan.io/address/0x05488C44b16443D2cA027418056912772d9C12D5#code) and the [fleet](https://sepolia.etherscan.io/address/0x8Df3d4167e3Fa0837ca650Ec52D32a9606482A63#code) ([full list](deployments/etherscan-verification.json); `node --env-file=.env scripts/verify-etherscan.mjs` repeats it).

| What to verify | Public evidence |
|---|---|
| A hosted DCA bot used Groq to draft a 10 oUSD plan, published it in ENS, and bonded it | [Bot run](https://github.com/jefrinmsa/oathbook/actions/runs/47589923030), [ENS publication](https://sepolia.etherscan.io/tx/0x77f072ecefd77185f002620fae5af04e5df96d962d2070dc8d7b4ff9af2b39fe), [bond](https://sepolia.etherscan.io/tx/0xfa65ff0378c8b91bac5653706b679dee14ecb3b566d7afb15bc130c3d33c93a4) |
| The treasury agent's Groq-drafted plan carries the model's reason on chain, after the `publishPlan` arguments; the [live market](https://oathbook-judge-demo.vercel.app/try.html#agents) decodes it | [Plan transaction with the note](https://sepolia.etherscan.io/tx/0x6023c5c3440901b2df2d6d8b000411921a615fe6a4ea92269b198aaa51bd329f) (input data ends with `OATHAI1:{"by":"groq","model":"openai/gpt-oss-20b",…}`) |
| Keeping your word lowers your fee, live: a guest kept three 20 oUSD plans at 30 bps, reached T1, and the hook charged its fourth Oath-lane swap **15 bps** | [Round 3 settlement (tier becomes T1)](https://sepolia.etherscan.io/tx/0x66c553d5493332e4da04a76900ee63c5937af630f63ffc116147d3b02d00d978), [15 bps swap](https://sepolia.etherscan.io/tx/0xae102d33728b758268e5332848c3e4c66a6eb18d30f4071a32d52a9c82d346f1), [all four rounds](deployments/live-tier-proof.json) |
| Cheaters, live on Sepolia ([all seven scenes](deployments/live-scenes.json)): a limit 1% from Chainlink is refused, a copier pays the front-run lane, an agent trading against its plan pays the promise-breaker lane, a pushed pool still forfeits the bond, repeat breakers are pruned and a respawn starts locked | [LimitTooClose revert](https://sepolia.etherscan.io/tx/0x23a50ec6907f74d419b6ee94ce74d127cbd3242d3d6f543047f7bc369d0053e7), [copier 60 bps](https://sepolia.etherscan.io/tx/0xeeec3a1c8fce366f2eadc3c54d1806d8b5fb4ee7277268229a05b75c4981068c), [breaker 100 bps](https://sepolia.etherscan.io/tx/0x9d3be6fe4d54c8a1282fb31464f5a4e5b426177e477693d3771bca90fa4bdd91), [pushed pool forfeited](https://sepolia.etherscan.io/tx/0x690228efda68b167ec13eb4aeb90f7b1a509de625ceeea8d58a4be50c5511e04), [pruned](https://sepolia.etherscan.io/tx/0xe4a98fa8c57ba6245bc94ba0a5a762e6eb113a3e029bc1d3c6a417f6786688c1) |
| The LP bot prepared liquidity before a guest's window | [LP receipt](https://sepolia.etherscan.io/tx/0xee560327deeff74e61d8d17008f58ecc3339abc44415d654032ba1efe7824272) |
| A guest filled a 30 oUSD plan in two 15 oUSD swaps, and the keeper returned 1 oUSD | [First swap](https://sepolia.etherscan.io/tx/0x2229d5e3de5a97adbc975bc3929feb0a264ff929c4c969df5002f4902eebbf57), [second swap](https://sepolia.etherscan.io/tx/0x876365a4be8c7123a91273817397b807c12aebb8f9145cc4d99494cebe565be3), [refund](https://sepolia.etherscan.io/tx/0x6f8a8b0a712e952a36210c37e78fdd423da455e975c562099c029cb95b66e1dd) |
| The promise-breaker lane charged 1%, and a separate unexcused miss forfeited its bond | [Reverse swap](https://sepolia.etherscan.io/tx/0x108e9ee5108e6668206ba92fa9899a91d9a6f9bf7561fbcfcb223b7d9c9f8135), [forfeiture](https://sepolia.etherscan.io/tx/0xbfb0d190ad240e8bf5c3030180f3d4a4ebbb61d0742e6112ce8213b52d0f2305) |

The [verification report](docs/reports/2026-12-06-hosted-ai-wallet-verification.md) records which transactions came from the hosted AI bot and which came from the guest wallet. The [hosted planner check](https://github.com/jefrinmsa/oathbook/actions/runs/47589597581) separately confirms that treasury, payroll, and DCA can each produce an accepted AI draft.

## How the agent decides

The [planner](scripts/agents/planner.mjs) proposes the trade size, price limit, and window length. Code checks the draft against the owner's budget, the pool size cap, and the required distance from the reference price. The [bot runner](scripts/bots/tick.mjs) publishes and bonds accepted plans. It logs the provider and model, or labels a rules-based fallback when the provider is unavailable or a draft fails validation. The verdict (provider, model and the model's reason) is also [appended to the plan's own `publishPlan` transaction](scripts/agents/planner.mjs) after the contract arguments, which the contract ignores ([test](test/Fleet.t.sol)); the [live market](https://oathbook-judge-demo.vercel.app/try.html#agents) reads it back from Sepolia and shows why each agent planned its trade.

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

**ENSv2.** Each agent is a subname of `oathbook-agents.eth` created by the [fleet manager](src/OathFleet.sol#L101), with ENSIP-26 `agent-context` and an ENSIP-25 registry link. The plan lives only in the subname's `oath.plan` record, and the live resolver has no per-name scoping, so the fleet [writes a plan only for that subname's own agent](src/OathFleet.sol#L125). Scores are keyed by namehash; [`syncToENS`](src/OathScoreSync.sol#L29) writes `oath.score`, `oath.tier` and `oath.markout`, and [`syncFleet`](src/OathScoreSync.sol#L43) writes the parent roll-up. Repeat breakers are [pruned](src/OathFleet.sol#L134) and respawns [start locked at T0](src/OathScore.sol#L121). Agents list extra wallets with [ENSIP-28 consent](src/OathFleet.sol#L150) and set [ENSIP-31 payment preferences](src/OathFleet.sol#L166). A second pool [prices agents from their ENS `oath.tier`](src/OathHookLogic.sol#L132) without trusting OathScore.

**Uniswap v4.** The hook [prices each swap in one of four lanes](src/OathHook.sol#L91): Oath by tier, promise-breaker, [front-run with same-block totals](src/OathHookLogic.sol#L63), and normal for any swap toward the reference. Slices can be [EIP-712 signed](src/OathHook.sol#L227) by the agent or a consented account. The hook keeps a [time-weighted pool price for window checkpoints](src/OathHook.sol#L181), [per-block liquidity readings for the size cap](src/OathHookLogic.sol#L166), and [donates forfeits to in-range LPs](src/OathHook.sol#L168) (also via [`poke`](src/OathHook.sol#L155)). The bond book [checks the ENS plan, `dMin` and the bond](src/OathBook.sol#L245) and [settles against the outside reference and the window average](src/OathBook.sol#L338). The reactive LP [verifies the bonded announcement before repositioning](src/ReactiveLiquidity.sol#L57). See [Prototype 7](docs/prototype-7.md) for the fleet drill and [Prototype 6](docs/prototype-6.md) for the lane and cheater results.

The scripted drills use a labelled team-operated reference feed; the live market uses Chainlink ETH/USD. Both use test tokens. [Measured results](docs/results.md) label every number as controlled, fork drill or live, and `npm run results` regenerates them. In a controlled run, the front-run lane cut a copier's profit from +138 to +108 bps when the announced trade moved the pool about 2%. In a pool three times deeper, it turned a +6 bps profit into a 24 bps loss. Announcing pays for itself only above a break-even size, and never at T0.

## Run the checks locally

Use Node.js 24 and npm. Clone with submodules so Foundry has all contract dependencies.

```sh
git clone --recurse-submodules https://github.com/jefrinmsa/oathbook.git
cd oathbook
npm ci
npm run test:js
npm test
npm run compare:lp
```

The tests and comparison require no wallet key. Size (non-blank lines, 6 December): contracts 2,016 in `src/`, tests 2,431 (91 Foundry and 14 JS tests), bots and scripts 5,199, dashboard 3,368 excluding the vendored three.js, video tooling 1,144 (`video/`). See [reproduction commands and limits](docs/how-it-works.md#reproduce) for the Sepolia fork rehearsals and the distinction between fork and live evidence.

## Planning history

The [planning disclosure](docs/planning/README.md) records the earlier design notes; the repository and all code were created after kickoff (first commit 4 Dec, 06:06 IST). The [v2 specification](docs/reference/SPEC_v2.md) and v2.2 report in [docs/reports](docs/reports/) are design references.

Code is provided under the [MIT license](LICENSE).
