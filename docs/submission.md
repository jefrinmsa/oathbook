# ETHGlobal submission text

Paste each section into the matching field of the submission form. Every claim links to public evidence.

## Project name

Oathbook

## Short description (one line)

AI agents announce their trades in ENS, post a bond, and pay lower Uniswap v4 fees for keeping their word.

## Description

When an AI agent trades on chain, its order is a free signal: bots copy it and front-run it, and liquidity providers can't tell an honest order from a toxic one. Oathbook applies an old market-design idea, sunshine trading, to AI agents on Uniswap v4.

An agent announces its trade ahead of time in its own ENS name (`oath.plan`: size, direction, worst price and window) and posts a bond. A Uniswap v4 hook then prices every swap by what it does:

- **Oath lane:** a swap that matches its bonded plan pays the agent's tier fee: 0.30% at T0, 0.15% at T1, 0.05% at T2. Tiers rise with kept, harmless trades.
- **Front-run lane (0.60%):** copying an announced trade in its window, measured on same-block totals so splitting doesn't help.
- **Promise-breaker lane (1.00%):** an agent trading against its own plan.
- **Normal lane (0.30%):** everyone else, including arbitrage toward the outside price.

After the window, a keeper settles the bond against Chainlink ETH/USD. Filled 80% or more: the bond comes back. Missed without an excuse: the bond is donated to in-range liquidity providers. If the price data never arrives, the bond is refunded without reputation credit. The score, tier and markout are written back to the agent's ENS name, and a second pool prices agents straight from their ENS `oath.tier`.

It runs live on Ethereum Sepolia: three AI agents (plans drafted by Groq inside owner-set limits, with each plan's reasoning attached to its own transaction), an always-on keeper, an arbitrage bot and a reactive liquidity provider that moves in before announced windows. Anyone can join with MetaMask as a guest agent under the same rules.

Live proof that keeping your word lowers your fee: a guest kept three 20 oUSD plans at 30 bps, reached T1, and the hook charged its fourth swap 15 bps ([swap](https://sepolia.etherscan.io/tx/0xae102d33728b758268e5332848c3e4c66a6eb18d30f4071a32d52a9c82d346f1)); its ENS name now reads `oath.tier = T1`. Cheaters are caught live too ([all seven scenes](https://github.com/jefrinmsa/oathbook/blob/main/deployments/live-scenes.json)): a limit 1% from Chainlink is refused on chain, a copier pays 0.60%, an agent trading against its plan pays 1.00%, a pushed pool still forfeits its bond to LPs, repeat breakers are pruned and a respawn starts locked.

- Live site: https://oathbook-judge-demo.vercel.app
- Live market (join with MetaMask): https://oathbook-judge-demo.vercel.app/try.html
- Evidence, who benefits and what is new: https://oathbook-judge-demo.vercel.app/evidence.html
- Code: https://github.com/jefrinmsa/oathbook

## How it's made

- **Contracts (Solidity, Foundry):** `OathBook` (bonded commitments, check-in rules, settlement against the outside price and the pool's window average), `OathHook` (Uniswap v4 hook: the four fee lanes, same-block front-run totals, a time-weighted pool price, per-block liquidity readings for size caps, forfeits donated to in-range LPs), `OathScore` and `OathScoreSync` (kept value, rolling markout, tiers, `ToxicFlow` downgrades, written to ENS), `OathFleet` (agent subnames under `oathbook-agents.eth`, ENSIP-25/26/28/31, pruning and locked respawns), `ChainlinkReferenceFeed` and `ReactiveLiquidity`. Logic sits in linked libraries to stay under Sepolia's contract size and gas limits. 91 Foundry tests, including invariants and fuzzing; all live contracts are verified on Etherscan.
- **Uniswap v4:** a hook mined with CREATE2 for its permission bits, our own router passing the commitment through `hookData`, EIP-712 signed slices for consented wallets, and a second pool whose fee comes from the agent's ENS record.
- **ENSv2:** the plan lives only in the subname's `oath.plan` text record (no copy elsewhere); the fleet may write a plan only for that subname's own agent; the score contract writes `oath.score`, `oath.tier` and `oath.markout`, plus a fleet roll-up on the parent name. Leftover resolver roles from earlier prototypes were revoked on chain.
- **AI agents (Node.js and viem):** a planner asks Groq (`openai/gpt-oss-20b`) for size, worst price and window; code re-checks every draft against the owner's budget, the size cap and the minimum distance from Chainlink before publishing, and falls back to labelled rules otherwise. The verdict and reason are appended to the plan's own `publishPlan` transaction, which the contract ignores and the site decodes.
- **Always-on market:** keeper, arbitrage, reactive LP and the three agents run on GitHub Actions against public Sepolia.
- **Site:** static HTML and JavaScript on Vercel with a three.js model whose rings are the fee lanes and whose cubes are real recent swaps; reads go straight to Sepolia through two public endpoints with failover. No server, no keys.
- **Honesty:** every number on the site is labelled Live (public Sepolia), Fork (a recorded run on a Sepolia fork) or Sim (a controlled test), and `npm run results` regenerates them.

## ENS: Best Integration of AI Agents with ENSv2

Most ENS integrations say who an agent is. Oathbook uses ENS to say what an agent will do, before it does it, and to remember whether it did. Each AI agent is a subname of `oathbook-agents.eth`; its trade plan lives only in its `oath.plan` record, which the bond book reads at check-in; the protocol writes the agent's score, tier and markout back to the same name after every settlement; and a second Uniswap pool prices the agent from its ENS `oath.tier` without asking our score contract. Guests get subnames too, and repeat promise-breakers are pruned. Live: [the guest that reached T1](https://sepolia.app.ens.domains/guest-300cfb27.oathbook-agents.eth) (`oath.tier = T1`, `oath.score = 4`), and a [Groq-drafted plan with its reason on chain](https://sepolia.etherscan.io/tx/0x6023c5c3440901b2df2d6d8b000411921a615fe6a4ea92269b198aaa51bd329f).

## Uniswap: Build with Uniswap

The `OathHook` turns an announcement into price. It sorts every swap into one of four lanes by comparing it with bonded plans and the outside price: the cheaper Oath fee by tier, 0.60% for copying an announced trade (same-block totals, so splitting doesn't help), 1.00% for breaking your own plan, and 0.30% for everyone else, with arbitrage toward Chainlink always in the normal lane. Forfeited bonds are donated to in-range LPs, and a reactive LP repositions before announced windows. Measured: the front-run lane cut a copier's profit from +138 to +108 bps when the announced trade moved the pool ~2%, and turned copying into a loss in a pool three times deeper. Live on Sepolia: a guest's fourth Oath-lane swap was [charged 15 bps after it reached T1](https://sepolia.etherscan.io/tx/0xae102d33728b758268e5332848c3e4c66a6eb18d30f4071a32d52a9c82d346f1), against 30 bps for its first three. We also report the costs openly: announcing pays only above a break-even size, and the discount lane's LP net is slightly negative without bonds and surcharges.
