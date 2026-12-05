# Oathbook: Threat model, risks and honest limits

Part 5 of 9 in the Oathbook documentation. Start at the project's `README.md` if you're new.

## Threat model: all holes and fixes

| # | Attack or edge case | Severity | Fix |
|---|---|---|---|
| H1 | Free option through a self-set tight limit | Critical | `dMin` from R0 plus a 2 bps fee |
| H2 | Pushing the pool to fake an excuse | High | Excuse requires R past the limit as well |
| H3 | Splitting swaps to dodge the front-run lane | High | Per-block total |
| H4 | Front-run lane charging honest arbitrage | High | Swaps toward R always pay the normal fee |
| H5 | Just-in-time liquidity sniping forfeited bonds | Medium | Paid out over later swaps |
| H6 | Farming tiers with tiny or offsetting announcements | Medium | Tiers by kept value; caps tied to liquidity |
| H7 | Trading on information older than the lead time | Medium | Markout-gated tiers |
| H8 | Endless fresh subnames | Medium | Fleet roll-up lock |
| H9 | ENS looks optional | Medium | Full plan in ENS; second pool reads the score |
| H10 | ENS write failure locking a bond | Medium | `settle` and `syncToENS` are separate |
| H11 | Straddle across two pools | Low | One active plan per base asset |
| H12 | Slice signature replay | Low | Domain and nonce binding |
| H13 | Huge announcement griefing others | Low | Liquidity cap |
| R1 | Stale oracle or lag | Medium | `tau` and `dMin` scale with the oracle's deviation; front-run lane off when R is stale; pool fallback with extra margin |
| R2 | Gas cost of the hook | Medium | Fast path; once-per-block updates; signatures only in the Oath lane; published gas table |
| R3 | No liquidity in range makes `donate` revert (**a real bug**) and inflating the cap with liquidity | Medium | Skip payout when there is no liquidity; cap uses the lowest of recent readings |

## Risks, honest limits and claims not to make

### Risks

| Risk | Mitigation |
|---|---|
| On-chain ENSv2 reads or single-record EAC don't work | H0-H4 spike; fallbacks above |
| `donate` from the hook is fiddly or reverts | Liquidity guard; chunked fallback |
| Oracle lag or staleness | `tau` and `dMin` scale with the oracle; fail safe to the normal fee; pool fallback with extra margin |
| Gas eats the discount on small trades | Fast path; published gas table and break-even trade size |
| Results look staged | Label all bots; report reactive and passive liquidity providers separately; publish every run's transactions |
| Scope (about 10.5 extra must-have hours versus v1) | Cut list above; must-have items first |

### Honest limits (put these in the README)

- Announcing can move prices on other venues; we measure that leak (`leakBps`) on an unhooked pool and include it in the break-even size. T0 announcements cost money; savings start at T1 above S*.
- The demo reference feed is team-operated where Chainlink has no feed; it's labelled, and the markout uses Chainlink wherever one exists.

- The demo's reference price is a team-controlled feed standing in for other venues. Production uses Chainlink, which updates more slowly; Oathbook is trust-minimised only on that path.
- Markout over one window is noisy, so tiers use a rolling average over 10 and only adjust pricing.
- Agents can still trade from undeclared wallets at the normal fee. Oathbook prices the declared route; it doesn't police every route.
- Front-running on other venues can't be charged here. The limit distance, slices and lanes cap the damage, and the demo measures it.
- Passive liquidity providers gain less than ones that reposition; this is reported separately.
- The market is simulated with labelled bots on Sepolia; part of the statistics come from a labelled local fork.
- Describe the ENSIPs exactly as the ENS docs describe their status.
- Sunshine trading is Admati and Pfleiderer (1991). Oathbook implements it; it doesn't invent it.

### Claims not to make

- "Solves LVR". It reduces adverse selection from informed flow.
- "No trusted party". The live market's price is Chainlink, but its liquidity, its bots and the scripted drills' reference feed are the team's.
- "Keepers earn incentives". They don't, unless a tip is added.
- "Universal credit score across DeFi". Say "any protocol can read an agent's promise-keeping record from its name", and show the second pool.

### Live deployment limits (Sepolia)

- **Test tokens and team-run bots.** Apart from visitors, the only traders are the team's bots. Arbitrage profit is measured against Chainlink, not another market.
- **Neutral refunds are fork-tested only.** One needs Chainlink to stay silent for two hours after a close, which the live feed does not do.
- **Settlement speed.** Unfilled plans wait for the next Chainlink round (about hourly on Sepolia).
- **Scheduling.** The bots run on GitHub Actions in a self-dispatching loop, so runs can start late and a push restarts the loop.
- **Planner.** Free LLM tiers (Gemini, Groq) are rate-limited and change their terms. A draft that fails the code checks, or no key, falls back to the labelled rule-based plan.
- **Legacy roles.** Writer roles from earlier prototypes stay on the resolver until `npm run revoke:roles` is run.
- **Lock side effect.** Pruned guests count toward the fleet's respawn lock, so for 30 days afterwards every new name starts locked at T0 for five announcements.

See [How it works now](how-it-works.md) for the evidence behind each live claim.

---

**Next:** [Build plan](06-build-plan.md)
