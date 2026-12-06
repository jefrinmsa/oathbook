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

Status checked on 6 December (Live = public Sepolia, Fork = recorded run on a Sepolia fork, Test = Foundry).

- [x] Parent name and agent subnames on Sepolia, resolving live; `oath.plan` readable. Live: the [agents table](https://oathbook-judge-demo.vercel.app/try.html#agents) reads them from ENS.
- [x] EAC delegations shown working: the agent edits only its plan; the scoring contract edits only scores. The fleet writes a plan only for the subname's own agent (Test: `testOnlyTheSubnamesAgentCanPublishItsPlan`), and score sync writes the scores. Live: the five roles left over from earlier prototypes were revoked on 6 December ([deployments/revoked-roles.json](../deployments/revoked-roles.json), e.g. [revoke tx](https://sepolia.etherscan.io/tx/0xd8fe2bcabced0ea34a3d7a8197f524d38c2e0ca055d94b021a1045d635640e0c)); each now reads 0 from `roles()`, while the live fleet, the live score sync and the owner keep theirs.
- [x] `LimitTooClose` revert linked. Live: [revert on Sepolia](https://sepolia.etherscan.io/tx/0x23a50ec6907f74d419b6ee94ce74d127cbd3242d3d6f543047f7bc369d0053e7) ([live scenes](../deployments/live-scenes.json)); Fork: the fleet drill.
- [x] Oath-lane, promise-breaker, front-run (including a split copycat) and normal swaps linked; an arbitrage swap in the normal lane. Live: [copier, front-run lane 60 bps](https://sepolia.etherscan.io/tx/0xeeec3a1c8fce366f2eadc3c54d1806d8b5fb4ee7277268229a05b75c4981068c), [promise-breaker 100 bps](https://sepolia.etherscan.io/tx/0x9d3be6fe4d54c8a1282fb31464f5a4e5b426177e477693d3771bca90fa4bdd91), [arbitrage, normal 30 bps](https://sepolia.etherscan.io/tx/0x94c1b64e5d2a6bf855fa1b8faf3f6e265da7c411e1d123365007659a9a86317c), and an Oath-lane swap at the T1 fee of 15 bps (README).
- [ ] A forfeited bond after a pool push with R unmoved, and an excused skip, linked. Live: the [pool push](https://sepolia.etherscan.io/tx/0x398ec81745b61010d305628e1ebbad8d5907fbf0693aaa0621f4a6ba38f38bc2) left Chainlink unmoved and the keeper [forfeited the bond](https://sepolia.etherscan.io/tx/0x690228efda68b167ec13eb4aeb90f7b1a509de625ceeea8d58a4be50c5511e04). **Open:** no excused skip has happened on chain; covered by Test `testExcusedSkipReturnsBondAndRecordsExcuse` and `testRealMarketMoveIsExcused`.
- [x] A `ToxicFlow` tier downgrade linked. Fork: fleet drill, "Informed agent keeps its word" (tier T1 to T0).
- [x] A pruned subname, a locked respawn, and a second pool reading a score from ENS, linked. Live: two names [pruned](https://sepolia.etherscan.io/tx/0xe4a98fa8c57ba6245bc94ba0a5a762e6eb113a3e029bc1d3c6a417f6786688c1) by the keeper after two breaks each, then `guest-931038f8` respawned locked for 5 announcements ([live scenes](../deployments/live-scenes.json)); pool B priced a fill from the ENS tier. Fork: the fleet drill.
- [x] Live, non-localhost demo link with no hard-coded values: <https://oathbook-judge-demo.vercel.app>.
- [x] Measured results table (headline number from real runs only) and a gas table per lane: [docs/results.md](results.md), and the Evidence page's "Measured results".
- [x] Public repo with frequent commits; README with setup, architecture, prior work, limits, and lines of code.
- [x] AI_USAGE.md, FEEDBACK.md, Uniswap developer feedback form. Both files exist, and the team submitted the form on 6 December.
- [ ] Video 2-4 min, own voice, at least 720p. **Open.**
- [ ] Partner picks: Uniswap, ENS. **Open:** chosen in the submission form.
- [x] Every link checked while logged out: all 81 README links returned 200 in a final check on 6 December; the live site's links were checked the same day.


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
