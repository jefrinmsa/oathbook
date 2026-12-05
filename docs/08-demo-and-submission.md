# Oathbook: Demo, showcase and submission

Part 8 of 9 in the Oathbook documentation. Start at the project's `README.md` if you're new.

## Demo script

Open the [public Oathbook dashboard](https://oathbook-judge-demo.vercel.app/) in a clean browser. Use Next to hold each step on screen as you explain it.

| Time | On screen | Narration |
|---|---|---|
| 0:00–0:18 | Walkthrough landing view | A treasury bot knows it will trade later. Oathbook lets it announce the trade in advance and put down a deposit so liquidity providers can act on the signal. |
| 0:18–0:48 | Announce and Lock a deposit | The ENS name publishes the amount, minimum output, and trading window. The agent locks one test USD in the bond vault. |
| 0:48–1:12 | Prepare liquidity | The liquidity bot reads ENS, verifies the bond, then moves its liquidity before the trade window opens. |
| 1:12–1:42 | Execute and Return the deposit | The agent spends 10 test USD and receives about 9.9519 test WETH. The hook charges 15 basis points. Settlement returns the full deposit. |
| 1:42–2:04 | Expand the receipt list and open the swap receipt | Every step in this walkthrough was verified against the public Sepolia receipts. |
| 2:04–2:35 | Controlled comparison and live reads | In our controlled experiment, preparation improved the fill at the same fee. Modeled gas made total trader cost higher. The Chainlink read here is live. Settlement for the demo uses a labelled scripted reference feed. |

Record in your own voice and include the dashboard and repository links when submitting.

For the release recording, open **Cheater drills** after the public receipt walkthrough. Keep the fork label visible. Show the rejected tight limit, split copycat surcharge, pool-pusher forfeiture and informed trader's tier change. In **Comparison**, show the fill, total trader cost and break-even table. Once guest trading is deployed, leave the guest wallet idle after the swap and show the keeper's settlement receipt.

## Showcase text

Oathbook lets a treasury agent announce a future Uniswap trade in its ENS name and back it with a bond. A liquidity bot discovers the plan, checks the bond, and repositions before the trade window. A Uniswap v4 hook prices the committed swap, and settlement returns the bond when the agent follows through. Judges can step through the verified Sepolia trade in the public dashboard and inspect the receipts.

## Repository README template (fill in during the build)

```markdown
# <Project name>
<one-line pitch>

## The problem
## How it works (one diagram, one paragraph)
## Live demo / deployments (explorer links for every contract and key transaction)
## How the agent decides (required by several partner prizes)
## Partner integrations (with links to the exact lines of code)
## Measured results
## Honest limits
## Run it yourself (commands)
## Team, AI usage (link AI_USAGE.md), licence
```

## AI_USAGE.md template

```markdown
# AI usage
| File or asset | Tool | How AI was used | Human work |
|---|---|---|---|
| contracts/X.sol | Codex | drafted the first version of function Y | reviewed, rewrote Z, wrote all tests |
Prompts and specs used are committed in /docs and /prompts.
```

## Final submission checklist (all entries)

- [ ] Public GitHub repo with a full, frequent commit history
- [ ] README filled in from the template above, with explorer links
- [ ] AI_USAGE.md complete; specs and prompts committed
- [ ] Video 2-4 minutes in your own voice, uploaded and accepted
- [ ] Live demo link (not localhost) where a partner requires it
- [ ] At most 3 partner prizes selected, each with its requirements met (see `02-prizes-and-rules.md`)
- [ ] Partner feedback forms done where required (Uniswap FEEDBACK.md and form; ParticleCS form)
- [ ] Submitted before Sun 6 Dec 22:30 IST, aiming for 20:30 (2 hours of buffer)

---

**Next:** [Changelog and review history](09-changelog.md)
