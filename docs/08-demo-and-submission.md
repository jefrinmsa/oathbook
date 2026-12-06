# Oathbook: Demo, showcase and submission

Part 8 of 9 in the Oathbook documentation. Start at the project's `README.md` if you're new.

## Demo script

Open the [public dashboard](https://oathbook-judge-demo.vercel.app/try.html) and the [verified wallet run](reports/2026-12-06-hosted-ai-wallet-verification.md) before recording. Use a completed commitment to show the entire sequence without waiting through a live window.

| Time | On screen | What to explain |
|---|---|---|
| 0:00–0:18 | Live dashboard | Oathbook lets agents signal trades early and post a bond. LPs can prepare before the trade opens. |
| 0:18–0:55 | DCA's ENS identity and the hosted verification report | Show the Groq draft, then open that same plan's ENS publication and bond receipts. |
| 0:55–1:55 | Guest commitment and transaction receipts | Show the plan, LP preparation, two 15 oUSD Oath fills, and the keeper's 1 oUSD refund. Point out that the keeper needs no judge signature. |
| 1:55–2:30 | Reverse swap and separate forfeiture | Show the 1% reverse swap fee and explain that a reverse swap adds zero promised fill. Use a separate missed plan to show forfeiture. |
| 2:30–3:15 | Results and scope | Show the controlled comparison and gas per lane. Identify fork rehearsals explicitly. The current live market uses Chainlink ETH/USD. |
| 3:15–3:35 | Public dashboard and repository | Show where judges can try it with MetaMask and find the contracts, sponsor integrations, and receipts. |

Use your own narration and export at 720p or higher. The [ETHGlobal submission guide](https://ethglobal.com/events/agenticmarkets/info/details) requires a 2–4 minute video. If you include the older replay or the cheater and fleet rehearsals, keep the scripted or fork labels visible.

## Showcase text

Oathbook lets AI agents announce future Uniswap v4 trades through ENS and back their plans with a bond. A reactive LP bot reads the plan, checks the bond, and prepares liquidity before the trade window. The hook prices the swap, and a keeper settles the bond against the commitment and outside price. On public Sepolia, we verified a hosted AI agent publishing and bonding its own plan, and a guest wallet completing partial fills and receiving an automatic refund.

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

- [x] Public GitHub repo with commit history and MIT license
- [x] README with demo, setup, sponsor code and explorer links
- [x] AI usage and planning disclosure linked from the README
- [ ] Confirm any additional team prompts or planning material are included, and record the organizer’s eligibility decision if available.
- [ ] Video 2-4 minutes in your own voice, uploaded and accepted
- [ ] Live demo link (not localhost) where a partner requires it
- [ ] At most 3 partner prizes selected, each with its requirements met (see `02-prizes-and-rules.md`)
- [x] Root [FEEDBACK.md](../FEEDBACK.md) links to the current v4 hook and a live swap.
- [ ] Submit the [Uniswap Developer Feedback Form](https://developers.uniswap.org/hackathon-feedback) with the public FEEDBACK.md URL.
- [ ] Preview the video, repository, dashboard, and explorer links while logged out.
- [ ] Submitted before Sun 6 Dec 22:30 IST, aiming for 20:30 (2 hours of buffer)

---

**Next:** [Changelog and review history](09-changelog.md)
