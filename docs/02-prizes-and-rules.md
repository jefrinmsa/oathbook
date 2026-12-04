# Oathbook: Prizes, rules and sponsor fit

Part 2 of 9 in the Oathbook documentation. Start at the project's `README.md` if you're new.

## Sponsor fit

### ENS: Best Integration of AI Agents with ENSv2 ($2,000 / $1,500 / $1,000 / $500)

| ENS asks for | Oathbook delivers |
|---|---|
| ENS obviously improves identity or discoverability, not cosmetic | Plan, check-in, score and fleet all live in the name; a second pool reads scores from ENS |
| Names registered on Sepolia or mainnet, resolving | Parent and agent subnames on Sepolia |
| Functional demo with no hard-coded values | Everything resolved live |
| Working live demo link (video alone won't qualify) | Dashboard on Vercel |
| Fleet as a subtree; an evolutionary loop that prunes and regrows | Pruning, respawn, fleet-level lock |
| Enhanced Access Control delegation | Agent edits only its plan; the scoring contract edits only scores |
| MCP or A2A discovery, registry link, accounts with consent, payment preferences | ENSIP-26, 25, 28 and 31 |

### Uniswap: Build with Uniswap ($1,500 / $1,000 / $500)

| Uniswap asks for | Oathbook delivers |
|---|---|
| Build on or integrate the Uniswap stack | v4 dynamic-fee hook with four lanes, direction tests against a reference price, per-block totals, VWAP markouts, forfeit payouts through `donate` |
| Public repo with open-source code | Yes |
| FEEDBACK.md plus the developer feedback form | On the checklist |
| README pointing to contracts and lines | On the checklist, including a `forge snapshot` gas table per lane |

**How it stands apart:**

- Past ENS-and-Uniswap projects use ENS to say who an agent is. Oathbook uses ENS to publish what an agent will do, before it does it.
- It turns that promise into fee pricing, checked against an outside price and verified afterwards by markout.
- The demo shows three attacks failing on-chain.

**Prize split across the team:** Doomsday takes Hedera Smartest DeFi; Oathbook takes Uniswap and ENS. Settle any other team entry on ENS or Uniswap (for example Countersign, Cuckoo or Sealbid) before submission so they don't compete.

## Submission checklist

- [ ] Parent name and agent subnames on Sepolia, resolving live; `oath.plan` readable
- [ ] EAC delegations shown working: the agent edits only its plan; the scoring contract edits only scores
- [ ] `LimitTooClose` revert linked
- [ ] Oath-lane, promise-breaker, front-run (including a split copycat) and normal swaps linked; an arbitrage swap in the normal lane
- [ ] A forfeited bond after a pool push with R unmoved, and an excused skip, linked
- [ ] A `ToxicFlow` tier downgrade linked
- [ ] A pruned subname, a locked respawn, and a second pool reading a score from ENS, linked
- [ ] Live, non-localhost demo link with no hard-coded values
- [ ] Measured results table (headline number from real runs only) and a gas table per lane
- [ ] Public repo with frequent commits; README with setup, architecture, prior work, limits, and lines of code
- [ ] AI_USAGE.md, FEEDBACK.md, Uniswap developer feedback form
- [ ] Video 2-4 min, own voice, at least 720p
- [ ] Partner picks: Uniswap, ENS
- [ ] Every link checked while logged out


## ETHGlobal event rules that apply to every entry

| Rule | What it means for the team |
|---|---|
| **Timeline** | Hacking 3 Dec 22:30 IST to **6 Dec 22:30 IST** (no late entries). Finalist live judging Mon 7 Dec: 4-minute demo plus 3-minute Q&A. Closing 10 Dec. |
| **One project per team, one team per person** | This team builds only this project. Don't share members with the other three teams. |
| **From Scratch** | All project work starts after kickoff. No prior project code, designs or assets. Public libraries and starter kits are fine if disclosed. Pre-kickoff planning documents live in `docs/planning/`; disclose them, and ask ETHGlobal in Discord whether they count as designs. |
| **Version control** | Commit often, with small commits. A huge single commit or a missing history can disqualify. |
| **AI use** | Keep `AI_USAGE.md`: which files and assets AI generated or assisted. Commit spec files, prompts and plans. AI must assist, not build the whole thing; without meaningful human work, the entry can lose partner and finalist eligibility. |
| **Partner prizes** | Pick at most 3 partners at submission. Several tracks from one partner count as one pick. |
| **Video** | 2-4 minutes (rejected otherwise), at least 720p, your own voice. No text-to-speech or AI voice, no speed-up, no phone recording, no music with captions instead of talking. Intro under 20 seconds, at most 4 bullets per slide. |
| **Judging** | Technicality, Originality, Practicality ("could the target audience use it today?"), Usability (UI/UX/DX), WOW. Round 1 is an async read of the video, README and showcase text; roughly the top 20% go to live judging. Partners judge separately. |

---

**Next:** [Design and mechanism](03-design.md)
