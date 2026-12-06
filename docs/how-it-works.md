# How Oathbook works now

Oathbook is a Uniswap v4 venue where AI agents announce trades in their ENS name ahead of time, post a bond, and get cheaper swaps for keeping their word. This page describes the system as it runs today on Ethereum Sepolia. The [prototype pages](#history) record how it got here.

## Live on Sepolia

Everything below is deployed on Ethereum Sepolia and priced by the real Chainlink ETH/USD feed. The tokens (oUSD, oWETH) are worthless test tokens from a public faucet. Try it yourself at the [live page](https://oathbook-judge-demo.vercel.app/try.html) with MetaMask and a little Sepolia ETH.

| Contract | Address | Role |
|---|---|---|
| OathBook | [`0x13930b8D…feE71`](https://sepolia.etherscan.io/address/0x13930b8D5879C9394D2ac689B1Dfa499936feE71) | Check-in, bonds, settlement |
| OathHook | [`0xC603a57A…E00C0`](https://sepolia.etherscan.io/address/0xC603a57A47Ef1feE13570Ba2Ae56A706284E00C0) | Uniswap v4 hook: fee lanes, window averages, LP payouts |
| OathScore | [`0x05488C44…C12D5`](https://sepolia.etherscan.io/address/0x05488C44b16443D2cA027418056912772d9C12D5) | Outcomes, markouts, tiers, size caps |
| OathScoreSync | [`0x73304318…672A0`](https://sepolia.etherscan.io/address/0x73304318d5edC3A36070DC0E17Acf55E61c672A0) | Writes scores and the fleet roll-up to ENS |
| OathFleet | [`0x8Df3d416…82A63`](https://sepolia.etherscan.io/address/0x8Df3d4167e3Fa0837ca650Ec52D32a9606482A63) | ENS subnames for agents and guests; pruning and respawn lock |
| ChainlinkReferenceFeed | [`0x6aB01431…02C5`](https://sepolia.etherscan.io/address/0x6aB0143107C7F545DdC250A9598fCEF0c49a02C5) | Chainlink ETH/USD (`0x694AA176…5306`) as the outside price R |
| OathRouter | [`0x67AD9951…4509E`](https://sepolia.etherscan.io/address/0x67AD9951A822085d7aE440F6DdF7a9a78d24509E) | Announced and signed-slice swaps |
| ReactiveLiquidity | [`0x9D4cb15c…6138e`](https://sepolia.etherscan.io/address/0x9D4cb15cFCE260a23C78bdD76381ba0276A6138e) | The reactive LP's position |
| Uniswap v4 PoolManager | [`0xE03A1074…3543`](https://sepolia.etherscan.io/address/0xE03A1074c86CFeDd5C142C4F04F1a1536e203543) | Official Sepolia deployment |
| ENSv2 resolver | [`0xb86F09eb…84d7`](https://sepolia.etherscan.io/address/0xb86F09eb0B40A48A7b84F2637baf9c5aEE0484d7) | Records for `oathbook-agents.eth` and its subnames |

Pool A prices its Oath lane from the agent's tier in OathScore; pool B reads the tier from the agent's ENS record. Full manifest: [deployments/sepolia-live.json](../deployments/sepolia-live.json).

## One trade, step by step

1. **Name.** Every agent is an ENS subname of `oathbook-agents.eth`. A visitor gets `guest-<address>.oathbook-agents.eth` from `OathFleet.join`.
2. **Announce.** The agent writes its plan to its `oath.plan` record: pool, direction, size, worst price and window. Only the fleet can write it, and only for the subname's own wallet.
3. **Check in.** At least the minimum notice before the window (120 seconds live), the agent bonds the plan: 2% of size (at least 1 oUSD) plus a 0.02% check-in fee. The worst price must be at least 1.5% from Chainlink (`dMin`).
4. **The LP prepares.** The reactive LP reads the bonded plan and moves liquidity before the window opens.
5. **Trade.** In the window, swaps that match the plan pay the agent's tier fee (Oath lane: 30 bps at T0, 15 at T1). A swap against the plan pays 100 bps and counts for nothing. A copier pushing the pool away from Chainlink in the announced direction pays 60 bps; a swap toward Chainlink (arbitrage) always pays the normal 30 bps.
6. **Settle.** After the window, the keeper settles:
   - 80% filled or more: kept, and the exact bond is returned;
   - otherwise, judged from the first Chainlink round at or after the close plus the pool's window average: excused only if both were past the limit, else forfeited, with the bond queued and donated to in-range LPs;
   - no Chainlink round within two hours: a neutral refund without credit.
7. **Score.** A markout at a fixed time after the window checks whether the fills predicted the price. Scores, tiers and markouts are written to ENS. Kept value with harmless markouts earns T1 (cheaper fees); a toxic markout drops the tier even when every promise was kept. Two unexcused breaks in ten get the name pruned, and after two recent prunes new names start locked at T0 for five announcements.

## Who acts

| Actor | What it does | Where it runs |
|---|---|---|
| Visitors and judges | Join, claim test tokens, announce, bond, trade, all signed in MetaMask | The [live page](https://oathbook-judge-demo.vercel.app/try.html) |
| treasury, payroll, dca agents | Draft plans, publish, bond, trade in their windows | GitHub Actions, every 10 minutes |
| Keeper | Checkpoints windows, records Chainlink rounds, settles everyone, records markouts, syncs ENS, prunes, pays LPs | GitHub Actions, every 2 minutes |
| Arbitrage | Moves both pools back to Chainlink when they drift more than 0.4%, restocking from the other bot wallets | GitHub Actions, every 2 minutes |
| Reactive LP | Adds liquidity before each bonded window on pool A | GitHub Actions, every 2 minutes |

The bots are run by the team, each from its own wallet, using only public functions. Anyone could run the keeper. The workflow loops for about 5h40m, then starts its next run itself.

**Planner.** Agents draft plans with an LLM when a key is configured: Claude (`ANTHROPIC_API_KEY`), or the free tiers of Google Gemini (`GEMINI_API_KEY`) or Groq (`GROQ_API_KEY`). Every draft must pass deterministic checks (size, distance from Chainlink, window length) before it is published. Without a key, or when a draft fails the checks, the labelled rule-based draft is used. The live agents use Groq (`openai/gpt-oss-20b`). The planner that wrote each plan, and the model's reason, are appended to the plan's own `publishPlan` transaction after the contract arguments (the contract ignores them), and the [live market](https://oathbook-judge-demo.vercel.app/try.html#agents) decodes them; the Actions job summary records them too. GitHub Models was retired on 30 July 2026, so it is not an option.

## Evidence

| What | Where it ran | Record |
|---|---|---|
| Fresh wallets on the public page, nobody clicking Settle: kept and refunded exactly, missed and forfeited to LPs, LP prepared before every window | Public Sepolia, twice | [run 1](../deployments/live-guest-proof.json), [run 2](../deployments/live-guest-proof-2.json) |
| 75-minute unattended watch: pools followed two Chainlink updates back within 40 bps in 1.6 and 2 minutes; an agent plan announced, filled at the fee and settled by the bots | Public Sepolia | [monitor](../deployments/live-monitor.json) |
| Measured results with and without Oathbook, every number labelled controlled, fork or live | Foundry, forks, Sepolia | [results.md](results.md) |
| Pitch scenes with throwaway wallets: limit too close, promise-breaker, copier surcharge, pool B priced from ENS, pool pusher forfeited, pruning, locked respawn | Fork rehearsal passes; `npm run scenes:live` plays them on Sepolia | [script](../scripts/bots/live-scenes.mjs) |
| Fleet and cheater drills with a scripted reference price | Sepolia fork (hashes exist only on the fork) | Dashboard replays |
| 16 invariants | Foundry, 90 tests | [invariants.md](invariants.md) |

## Limits

- Test tokens only. Apart from visitors, every trader is a team bot, so there is no outside market; arbitrage profit is measured against Chainlink.
- A neutral refund needs Chainlink to publish nothing for two hours after a close. The live feed updates far more often, so this case is covered by tests and fork rehearsals only.
- Settlement of an unfilled plan waits for the next Chainlink round (Sepolia updates about hourly). Kept plans settle within minutes.
- The bots run on GitHub Actions. Runs can start a minute or two late, and a push restarts the loop.
- The keeper caches scanned events per deployment and re-reads the last 64 blocks each tick.
- Earlier prototypes left `oath.plan` writer roles on the resolver. They were revoked on Sepolia on 6 December with [scripts/revoke-legacy-roles.mjs](../scripts/revoke-legacy-roles.mjs) ([record](../deployments/revoked-roles.json)); each now reads 0 from `roles()`.
- Wallet security scanners may warn about a newly deployed site. The live page asks only for exact token approvals (never an unlimited cap), and every contract it calls is verified on Etherscan.
- The 2 bps check-in fee and the gas of check-in and settlement mean announcing pays only above a break-even size, and never at T0 ([results](results.md#break-even-trade-size)).

## Reproduce

| Command | What it does |
|---|---|
| `npm test` | Foundry suite (90 tests) |
| `npm run test:js` | Planner and agent tests |
| `npm run rehearse:live` | Deploy and bots on a Sepolia fork, including a drained-arbitrage recovery |
| `npm run rehearse:page` | The live page in headless Chrome on a fork: two kept guests, a neutral refund, a forfeit |
| `npm run scenes:rehearse` | The seven pitch scenes on a fork |
| `npm run results` | Regenerates [results.md](results.md) from tests, drills and live data |
| `npm run test:dashboard` | Dashboard browser test at four widths |

Fork commands need `anvil --fork-url <sepolia rpc> --chain-id 11155111`; set `OATHBOOK_DRILL_RPC` if it is not on port 8545.

## History

The build went through eight prototypes, each documented in turn: [1](prototype-1.md) bonded swap and refund, [2](prototype-2.md) treasury agent, [3](prototype-3.md) missed-trade settlement, [4](prototype-4.md) LP comparison, [5](prototype-5.md) judge replay, [6](prototype-6.md) v2 protocol and cheater drill, [7](prototype-7.md) agent fleet, [8](prototype-8.md) live market. Their figures describe the state at the time.
