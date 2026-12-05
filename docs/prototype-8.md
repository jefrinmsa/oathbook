# Prototype 8: running live, with nothing scripted

Prototypes 6 and 7 proved the rules with scripted drills: one team script played every actor, and the team published the reference price. Prototype 8 runs the same contracts as an always-on market on Sepolia:

| Part | Scripted drill (v2/v3) | Live (v8) |
|---|---|---|
| Reference price R | Team-published `ScriptedReferenceFeed` | Chainlink ETH/USD on Sepolia, via [`ChainlinkReferenceFeed`](../src/ChainlinkReferenceFeed.sol) |
| Pool price | Started at 1:1 | Starts at the Chainlink price; an arbitrage bot keeps it there |
| Actors | One script with the team's wallets | One generated wallet per actor, run independently every 10 minutes |
| Plans | Fixed sizes | Drafted by an LLM per role (Claude, or a free Gemini or Groq tier), checked in code before publishing; labelled rule-based fallback |
| Settlement, markouts, ENS sync | Called by the drill | A keeper bot; every call is permissionless |
| Outside users | None | Any wallet joins as `guest-*.oathbook-agents.eth` and trades from the [live page](../dashboard/dist/try.html) |
| Test tokens | Team-funded | Public faucet (`FaucetToken.faucet`, once per 12 hours) |

The cheater scenarios (tight-limit ghost, split copycat, pool pusher, informed agent) stay in the drills and the test suites. Nobody cheats on demand in a live market, but a guest can break a promise on the live page and watch the bond go.

## How the Chainlink price is used

- **Check-in** reads the latest round. The book refuses a reference older than two hours (Sepolia's ETH/USD heartbeat is one hour).
- **Window close and markout** use the **first Chainlink round updated at or after** the time they describe. Anyone may record it with `record(poolId, time, roundId)`. The contract checks that the round before it predates the time, so no caller can choose a later, more convenient round ([tests](../test/ChainlinkFeed.t.sol)).
- Settlement and markout graces are two hours, so a round has time to arrive. A plan filled 80% or more settles as soon as its window closes.

## Actors

[`scripts/bots/tick.mjs`](../scripts/bots/tick.mjs) runs in [GitHub Actions](../.github/workflows/bots.yml). The keeper, arbitrage and the reactive LP run every 2 minutes; the full tick, which adds the three agents, runs every 10. The tick is stateless: it rebuilds each recent commitment from chain logs and the `commit` calldata, and skips plans settled more than 8 hours ago.

GitHub never fired this repository's 10-minute cron in the first nine hours live, so the workflow does not depend on it:
- Each run loops for about 5h40m, then dispatches the next run itself.
- The cron stays as a backup that restarts the chain if it ever stops.
- A push that changes the bots or the deployment replaces the running loop. That run loops for 4 minutes and hands off to a full-length run, so every push also proves the hand-off.
- To pause the market, cancel the running workflow. A cancelled run does not start another.

| Actor | Wallet | What it does |
|---|---|---|
| treasury, payroll, dca | Own subname and wallet | Draft a plan (Claude, Gemini or Groq, whichever key is set, or the labelled rule-based fallback), publish it in `oath.plan`, bond it, trade it in the window. Treasury rebalances in both directions and sends half of each trade from its ENSIP-28 consented wallet with a signed slice. DCA trades on the ENS-priced pool B |
| keeper | Own wallet | Checkpoints windows, records Chainlink rounds, settles (guests included, so nobody needs to click Settle), records markouts, syncs scores and the fleet roll-up to ENS, prunes agents with two unexcused breaks, and pokes queued forfeits out to LPs |
| arbitrage | Own wallet | Every 2 minutes, trades a pool back to the Chainlink price when it drifts more than 0.4% (normal lane). Each swap is capped at 10 oWETH or 15,000 oUSD and stops exactly at the Chainlink price, which follows a move of about 3.5% per tick. A trending price drains one token (on 5 December Chainlink fell about 7% and the bot ran out of oWETH, leaving the pools 1-2% high), so before trading it restocks from the bot wallets holding the most, never taking a donor below 10 oWETH or 10,000 oUSD. Every transfer is logged |
| reactive LP | Own wallet, owns `ReactiveLiquidity` | Repositions before each bonded plan's window on pool A, guests' plans included. Guest windows open at least 5 minutes after the announcement so it has time to react |

## Guests

`OathFleet.join("guest-…")` gives any wallet without a name its own subname, with the same records and rules as the team's agents, pruning included. The [live page](../dashboard/dist/try.html) is static and holds no key. In MetaMask, a visitor:
1. joins;
2. claims test tokens;
3. publishes a plan in ENS;
4. posts the bond;
5. trades as announced (Oath lane), or against the plan (promise-breaker lane);
6. waits: the keeper settles within a few minutes of the close, returns the bond if the promise was kept, scores the guest and writes the score to its ENS name. A manual Settle button remains for anyone who wants it.

A guest's name is `guest-` plus the first 8 hex digits of its address. If another wallet already holds that name, the page uses 16 digits, then the full address.

The **Commitment** panel shows the visitor's latest plan, or any commitment ID (also linked from the activity feed). It rebuilds the plan from the bond transaction and checks it against the book's `planId`. It shows:
- the promise, the bond and the check-in fee, and the window;
- whether the reactive LP added liquidity before the window;
- each fill;
- the outcome, and who settled it;
- **why**: the fill percentage against the 80% rule, the Chainlink round recorded for the close, the pool's window average, and the worst price;
- **where the bond went**: back to the trader, or queued for the pool's LPs and then donated to them.

Each step links to its Sepolia receipt.

The guest can fill a bonded plan in several swaps during its window. For a 20 oUSD plan, selling 7.5 oUSD leaves 12.5 oUSD available. Leaving the amount blank selects the remaining balance of the plan. A reverse trade sells oWETH at the promise-breaker fee (100 bps) and contributes zero to the promised fill. Settlement counts a plan as kept at 80% or more filled. MetaMask can wrap the bond call inside another transaction. The keeper matches the embedded plan against the commitment ID emitted by the book.

## Live proof on public Sepolia

On 5 December, three brand-new testnet wallets used the **public** page in headless Chrome, signing through a wallet shim. Nobody clicked Settle ([script](../scripts/bots/live-guests.mjs), [evidence](../deployments/live-guest-proof.json)):

| Guest | What it did | LP prepared before the window | Settlement | Bond |
|---|---|---|---|---|
| A: `guest-c1849ae1.oathbook-agents.eth` | Traded its whole plan | [0x8e8c9739…](https://sepolia.etherscan.io/tx/0x8e8c97393c60005a49bc7f5857b76e6426b91af5e41c4daa04cfd4a318872bea) | Kept, by the keeper bot ([0xac5ddce5…](https://sepolia.etherscan.io/tx/0xac5ddce5e6bb04561ba9257019fa17627e70dfbd71ca1b5d02f0a6002d76a3df)) | 1 oUSD back to the same wallet |
| B: `guest-273fefdf.oathbook-agents.eth` | Traded its whole plan | [0x162b2f53…](https://sepolia.etherscan.io/tx/0x162b2f53dbae226b29b6750fdc24252d9647ff1165a7c214944573d8ca1c5531) | Kept, by the keeper bot ([0x1e2b5c3d…](https://sepolia.etherscan.io/tx/0x1e2b5c3df2c6104378b4f05263da9b2862fe5b476db4ff35233702cbc2c078f3)) | 1 oUSD back to the same wallet |
| C: `guest-8690031f.oathbook-agents.eth` | Bonded, never traded | [0x5deeb009…](https://sepolia.etherscan.io/tx/0x5deeb00911a01ddbb2800cc4dd71ddd1b355489e802bf30432259d1ca2a284d0) | Forfeited, by the keeper bot ([0xfcc9ce5e…](https://sepolia.etherscan.io/tx/0xfcc9ce5e2da03bdc63c59bfea7b3d77572eecdb42b97f053bc273b680bdfd9be)) | Donated to pool A LPs ([0xb809482a…](https://sepolia.etherscan.io/tx/0xb809482ac6091de14b9307eb1eb742b593e7881d8e9e20389ca4b292c5217465)) |

The keeper settled the kept plans about 3 minutes after the 18:40 UTC close. It settled the missed plan from the first Chainlink round after the close, published at 19:22 UTC. Chainlink had not passed the limit, so the bond was forfeited. Each public Commitment panel showed the outcome, why, and where the bond went. A neutral refund needs Chainlink to stay silent for two hours after a close, so it cannot be produced on demand on a live feed; the fork rehearsal covers it.

### Unattended watch

From 19:28 to 20:43 UTC on 5 December, [a read-only monitor](../scripts/bots/monitor.mjs) sampled Chainlink and both pools every minute while nobody touched the market ([evidence](../deployments/live-monitor.json)). At the start, both pools sat 1.1% and 1.8% above Chainlink, because the arbitrage bot had run out of oWETH. The restock fix went live at about 19:34, and both pools were at 0 bps by 19:35. Chainlink then updated twice, each time by about 1%: the pools were back within 40 bps after 1.6 minutes and 2 minutes. Over the watch, 87.8% of samples were within 40 bps. The agents announced and bonded 2 new plans on their own. Dca bonded one at 19:30. It filled at 19:47 for 30.14 bps against Chainlink at the fill, which is the 30 bps T0 fee, and the keeper settled it Kept at 20:47.

## Run it

```sh
npm run build
npm run deploy:live      # owner key from .env; writes deployments/sepolia-live.json, deployments/abi-live.json,
                         # dashboard/dist/live.json and bot-wallets.local.json (git-ignored, testnet only)
npm run bots:tick        # one tick from your machine (optional; GitHub Actions does this every 10 minutes)
```

Add the repository secret `OATHBOOK_BOT_WALLETS` with the contents of `bot-wallets.local.json`. Optionally add a planner key: `GEMINI_API_KEY` (free tier, from Google AI Studio), `GROQ_API_KEY` (free plan, from console.groq.com/keys) or `ANTHROPIC_API_KEY`; and `SEPOLIA_RPC_URL`. With the GitHub CLI, `npm run bots:secrets` does this for you.

## Rehearsals

| Command | What it checks |
|---|---|
| `npm run rehearse:live` | The deploy plus five ticks on a Sepolia fork, with a mock aggregator seeded from the real Chainlink answer. The agents plan, publish, bond and trade (treasury half via a signed slice); the LP reacts; arbitrage follows a 2% Chainlink move; the keeper settles, records markouts and syncs ENS. Result: three kept trades, ENS T0 with markout −30 bps, roll-up `agents=3;active=3;pruned=0` |
| `npm run rehearse:page` | Headless Chrome on the same fork, with the keeper and LP bots running and nobody clicking Settle. Guest A trades against and then with its plan, the LP prepares, and the keeper settles it Kept and returns the exact bond. Guest B, a second fresh wallet whose short name collides with A's, repeats it under a longer name. Guest C bonds and misses with no Chainlink round in the grace, so it gets a neutral refund. Guest D bonds and misses, so its bond is forfeited and donated to pool A's LPs. For each guest the Commitment panel shows the outcome, why, where the bond went and linked receipts. It also checks lookups by ID and from the activity feed, and that the phone layout never scrolls sideways |

Both need `anvil --fork-url <sepolia rpc> --chain-id 11155111` running; set `OATHBOOK_DRILL_RPC` if it is not on port 8545.

## Limits

- Test tokens are worthless by design. The Chainlink price is real, but nobody outside trades oWETH/oUSD, so the arbitrage bot's "profit" is against Chainlink, not another market.
- A tick can start up to a minute or two late (runner start-up between runs), so agent windows are 60 to 120 minutes long and open 15 minutes after the announcement.
- The keeper still scans every commitment event since deployment on each tick (it only re-reads transactions for recent ones). That is fine for weeks, not years.
- The hook pays LPs inside `try/catch`, so a gas estimate can succeed while the payout itself runs out of gas. The keeper sends `poke` with a fixed 800k gas limit and checks for the `PayoutDonated` event.
- Results from the live market and the controlled runs are in [results.md](results.md) (`npm run results`).
