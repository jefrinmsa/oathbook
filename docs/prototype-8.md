# Prototype 8: running live, with nothing scripted

Prototypes 6 and 7 proved the rules with scripted drills: one team script played every actor, and the team published the reference price. Prototype 8 runs the same contracts as an always-on market on Sepolia:

| Part | Scripted drill (v2/v3) | Live (v8) |
|---|---|---|
| Reference price R | Team-published `ScriptedReferenceFeed` | Chainlink ETH/USD on Sepolia, via [`ChainlinkReferenceFeed`](../src/ChainlinkReferenceFeed.sol) |
| Pool price | Started at 1:1 | Starts at the Chainlink price; an arbitrage bot keeps it there |
| Actors | One script with the team's wallets | One generated wallet per actor, run independently every 10 minutes |
| Plans | Fixed sizes | Drafted by Claude per role, checked in code before publishing |
| Settlement, markouts, ENS sync | Called by the drill | A keeper bot; every call is permissionless |
| Outside users | None | Any wallet joins as `guest-*.oathbook-agents.eth` and trades from the [live page](../dashboard/dist/try.html) |
| Test tokens | Team-funded | Public faucet (`FaucetToken.faucet`, once per 12 hours) |

The cheater scenarios (tight-limit ghost, split copycat, pool pusher, informed agent) stay in the drills and the test suites. Nobody cheats on demand in a live market, but a guest can break a promise on the live page and watch the bond go.

## How the Chainlink price is used

- **Check-in** reads the latest round. The book refuses a reference older than two hours (Sepolia's ETH/USD heartbeat is one hour).
- **Window close and markout** use the **first Chainlink round updated at or after** the time they describe. Anyone may record it with `record(poolId, time, roundId)`. The contract checks that the round before it predates the time, so no caller can choose a later, more convenient round ([tests](../test/ChainlinkFeed.t.sol)).
- Settlement and markout graces are two hours, so a round has time to arrive. A plan filled 80% or more settles as soon as its window closes.

## Actors

[`scripts/bots/tick.mjs`](../scripts/bots/tick.mjs) runs once every 10 minutes in [GitHub Actions](../.github/workflows/bots.yml). It is stateless: it rebuilds every commitment from chain logs and the `commit` calldata.

GitHub never fired this repository's 10-minute cron in the first nine hours live. So each workflow run ticks every 10 minutes for about 5h40m and then dispatches the next run itself. The cron stays as a backup that restarts the chain if it stops. To pause the market, cancel the running workflow. A cancelled run does not start another.

| Actor | Wallet | What it does |
|---|---|---|
| treasury, payroll, dca | Own subname and wallet | Draft a plan (Claude, or the labelled rule-based fallback), publish it in `oath.plan`, bond it, trade it in the window. Treasury rebalances in both directions and sends half of each trade from its ENSIP-28 consented wallet with a signed slice. DCA trades on the ENS-priced pool B |
| keeper | Own wallet | Checkpoints windows, records Chainlink rounds, settles, records markouts, syncs scores and the fleet roll-up to ENS, prunes agents with two unexcused breaks, pokes LP payouts |
| arbitrage | Own wallet | Trades a pool back to the Chainlink price when it drifts more than 0.4% (normal lane) |
| reactive LP | Own wallet, owns `ReactiveLiquidity` | Repositions before each bonded plan's window on pool A |

## Guests

`OathFleet.join("guest-…")` gives any wallet without a name its own subname, with the same records and rules as the team's agents, pruning included. The [live page](../dashboard/dist/try.html) is static and holds no key. In MetaMask, a visitor:
1. joins;
2. claims test tokens;
3. publishes a plan in ENS;
4. posts the bond;
5. trades as announced (Oath lane), or against the plan (promise-breaker lane);
6. settles.

The keeper then scores the guest and writes the score to its ENS name.

The guest can fill a bonded plan in several swaps during its window. For a 20 oUSD plan, selling 7.5 oUSD leaves 12.5 oUSD available. Leaving the amount blank selects the remaining balance of the plan. A reverse trade sells oWETH at the promise-breaker fee (100 bps) and contributes zero to the promised fill. Settlement counts a plan as kept at 80% or more filled. MetaMask can wrap the bond call inside another transaction. The keeper matches the embedded plan against the commitment ID emitted by the book.

## Run it

```sh
npm run build
npm run deploy:live      # owner key from .env; writes deployments/sepolia-live.json, deployments/abi-live.json,
                         # dashboard/dist/live.json and bot-wallets.local.json (git-ignored, testnet only)
npm run bots:tick        # one tick from your machine (optional; GitHub Actions does this every 10 minutes)
```

Add the repository secret `OATHBOOK_BOT_WALLETS` with the contents of `bot-wallets.local.json`. Optionally add `ANTHROPIC_API_KEY` (for Claude plans) and `SEPOLIA_RPC_URL`. With the GitHub CLI, `npm run bots:secrets` does this for you.

## Rehearsals

| Command | What it checks |
|---|---|
| `npm run rehearse:live` | The deploy plus five ticks on a Sepolia fork, with a mock aggregator seeded from the real Chainlink answer. The agents plan, publish, bond and trade (treasury half via a signed slice); the LP reacts; arbitrage follows a 2% Chainlink move; the keeper settles, records markouts and syncs ENS. Result: three kept trades, ENS T0 with markout −30 bps, roll-up `agents=3;active=3;pruned=0` |
| `npm run rehearse:page` | Headless Chrome on the same fork. A fresh wallet joins as a guest, claims tokens, publishes, bonds, trades against its plan (100 bps promise-breaker lane), trades as announced (30 bps Oath lane), and settles as Kept. The activity feed and the agents table show the guest |

Both need `anvil --fork-url <sepolia rpc> --port 8545 --chain-id 11155111` running.

## Limits

- Test tokens are worthless by design. The Chainlink price is real, but nobody outside trades oWETH/oUSD, so the arbitrage bot's "profit" is against Chainlink, not another market.
- A tick can start up to a minute or two late (runner start-up between runs), so agent windows are 60 to 120 minutes long and open 15 minutes after the announcement.
- The keeper rescans every commitment since deployment on each tick. That is fine for weeks, not years.
