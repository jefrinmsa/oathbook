# Oathbook: Demo, showcase and submission

Part 8 of 9 in the Oathbook documentation. Start at the project's `README.md` if you're new.

## Demo script (3:40)

**The wow moment:** an honest agent pays less, and three cheaters fail on-chain one after another, each for a different reason. Pre-record the drills and label them; keep the dashboard live.

| Time | On screen | Voice |
|---|---|---|
| 0:00-0:20 | Title; Admati and Pfleiderer plus the Hyperliquid result | "Traders who announce get better prices. We brought it to Uniswap, for AI agents." |
| 0:20-0:55 | `treasury.oathbook-agents.eth` resolved live; full plan read from ENS; check-in an hour ahead with bond and fee (Etherscan) | "The plan lives in the name, before the market can move." |
| 0:55-1:15 | Cheater 1 tries a limit 0.2% from the price: `LimitTooClose` | "You can't promise something you'll never have to keep." |
| 1:15-1:45 | Window opens; slices fill in the Oath lane; a split copycat pays the front-run fee; an arbitrageur following R pays the normal fee | "Copying costs extra. Arbitrage never does." |
| 1:45-2:15 | Cheater 2 pushes the pool past its limit to fake an excuse; R didn't move; bond forfeited and paid out to liquidity providers | "You can push our pool. You can't push the world." |
| 2:15-2:40 | Cheater 3 keeps every promise but its markout is positive: tier drops, `ToxicFlow` | "Keeping your word isn't enough. Your flow has to be harmless, and we measure it." |
| 2:40-3:00 | Second break, so the subname is pruned; the new child is locked at T0; a second pool reads the score from ENS | "Reputation lives in the name, and the whole fleet answers for it." |
| 3:00-3:30 | Paired runs (same order, same price path) and the break-even chart (S* by tier, measured leakBps). Measured results with and without Oathbook: honest cost (bps), liquidity providers' net after markouts, front-runner profit, cheater outcomes, gas per lane | "Here's what actually happened." |
| 3:30-3:40 | Honest limits; repo; live link | "Swear your trade. Keep your word." |

**Video rules (ETHGlobal):**

- 2-4 minutes, at least 720p.
- Your own voice: no text-to-speech or AI voiceover.
- No speed-up; no phone recording.
- Intro under 20 seconds; at most 4 bullets per slide.

**Headline number:** fill it only from real runs, never estimate it.

## Showcase text (paste-ready)

**Short:** AI agents swear trades in their ENS name ahead of time, bond them, and swap cheaper on Uniswap.

**Long:**

Liquidity providers can't tell harmless agent trades from informed ones, so everyone pays fees priced for the worst case. Market-microstructure research shows that announcing trades in advance reduces this problem. Oathbook brings that idea to Uniswap v4 for AI agents.

An agent writes its plan into its ENS name and checks it in on-chain at least an hour ahead, with a bond, a small fee, and a price limit far enough out to be a real commitment. A dynamic-fee hook does three things during the window:

- it charges matching swaps a lower fee;
- it surcharges an agent that trades against its own plan;
- it charges extra to copycats that push the pool away from the outside price. Arbitrage always pays the normal fee.

After the window, the promise is judged against an outside reference price, so pushing the pool can't fake an excuse. Then a markout checks whether the agent's trades predicted the price. Only flow that is both promised and proven harmless keeps the discount.

Using ENSv2's Enhanced Access Control, agents can edit only their plan, and only the scoring contract can write their score. A second pool reads that score straight from ENS. Repeat promise-breakers lose their subname, and their fleet answers for it. Swear your trade. Keep your word.

## Q&A lines

- **"Isn't this just reputation-based fees?"** "No. Reputation hooks price who you are. We price what you promised, enforce it with a bond, and then verify the result against an outside price."
- **"What stops an informed agent?"** "Three layers: the one-hour lead time, a limit far enough out to be a real commitment, and markout scoring that removes the discount from any agent whose trades predict the price."
- **"Doesn't the surcharge hurt arbitrage?"** "Any swap toward the outside price pays the normal fee, and if the oracle is stale the surcharge switches off."
- **"What about gas?"** "Pools with no open window cost one storage read. The full table per lane is in the README."
- **"Why ENS?"** "The plan, the score and the fleet's accountability live in the name, and a second pool reads the score from ENS without trusting us."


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
