# Oathbook: progress

## 2026-12-04
- Renamed from Sunshine to Oathbook (the user did not like the old name). The original report still says Sunshine.
- Contract names: SunshineBook/Hook/Score/Router -> OathBook/OathHook/OathScore/OathRouter. ENS: oathbook-agents.eth with oath.* records. Repo name: oathbook (free on npm, checked 4 Dec).
- Hardened spec written: `docs/SPEC_v2.md`. It fixes 13 holes. Four are must-fix: the free option, the excuse based on the pool's own price, the front-run lane (split swaps and arbitrage), and harmlessness measured by markout.
- No code yet.

- Gemini review checked: oracle lag, gas and thin-liquidity fixes added (spec section 14). Real bug found: `donate` reverts with no liquidity in range, which would have reverted swaps.
- Complete report v2.1: `docs/Oathbook_Complete_Project_Report.md` (+ .pdf, 15 pages; .html is the PDF source). It replaces the original Sunshine report.

## Next
1. Day-1 spikes from the v1 report: a contract reading an ENSv2 text record on Sepolia; a dynamic-fee v4 hook overriding the fee on Sepolia. Add: Chainlink ETH/USD read on Sepolia; a donate from inside `afterSwap`.
2. Contracts in this order: Book (dMin, fee, one plan per base asset) -> Hook (lanes v2, running reference average, VWAP) -> Score (settle, markout, tiers) -> sync and drip.
3. Then agents, scheduler and dashboard, following the active 72-hour schedule in docs/06-build-plan.md, including video production and submission.

- v2.2 (4 Dec, third review): fixed-time markout (tObs, first oracle round at or after it); break-even rule S* (T0 never saves); ENS is the only home of the plan (mirror fallback removed); novelty narrowed against Amino Hooks; leakBps measured; disclose pre-kickoff docs. Separate team.

- 4 Dec: documentation restructured. README.md (start here) plus docs/01-09 from basic to advanced, docs/reports, docs/reference, docs/planning; glossary and day-1 checklist added.
## Prototype 1 local checkpoint

Foundry integration tests pass for an ENS-shaped plan record, bonded swap on a real local Uniswap v4 pool, fee override, and one-time refund. Sepolia verification is outstanding. See [the checkpoint runbook](docs/prototype-1.md).

## 2026-12-05: Prototype 6 (v2 core)

- Pending Prototype 5 work committed (multi-trader book, judge plan publisher, judge-chosen windows, live judge runner).
- Contracts: dMin and `LimitTooClose`, 2 bps check-in fee, 2% bond, named check-in errors, one active plan per agent per pool, slices with an 80% keep rule, excuses that need both the reference and pool observations, four fee lanes with same-block totals and a stale-reference switch, LP payouts through `donate`, and `OathScore` with fixed-time markouts, tiers, `ToxicFlow` and `syncToENS`.
- Tests: 48 Foundry tests (60 runs including inherited suites) and 6 JS tests pass. The Prototype 5 fork rehearsal passes against the v2 contracts.
- Fork drill: honest agent T0 to T1 (30 to 15 bps), four cheaters fail as designed, arbitrage pays the normal fee, forfeits donated to LPs, ENS tier read back T1 then T0. See [Prototype 6](docs/prototype-6.md).
- Next: the team deploys the v2 stack on Sepolia with `?profile=v2` and reruns the drill or agent live; then video and submission.

## December 5 report assessment after the v2 deployment

Estimated completion against the full v2.2 report is **78/100**, up from 65/100 using the same weights. ENS and agent workflow earns 18/20, Uniswap and settlement 19/20, advanced protocol scenarios 16/20, testing and measurement 12/15, the judge dashboard 10/15, and submission materials 3/10.

All 14 setup receipts in the [Sepolia deployment manifest](deployments/sepolia-v2.json) succeeded. The v2 book emitted zero commitment events from its configuration block through block 12272010. The earlier [Prototype 5 public trade](dashboard/prototype-5-receipts.json) and the [v2 fork drill](dashboard/dist/drill.json) provide distinct evidence. The current test run passed all 60 Foundry executions across seven suites, including inherited cases, and all six JavaScript tests.

Outstanding report deliverables include the public v2 trade and drill receipts, fleet pruning and locked respawn, a second pool reading reputation, and the measured break-even analysis. The Vercel replay root returned HTTP 200 and its v2 drill JSON returned 404 during this check. Final video upload, sponsor-form completion, and submission confirmation remain unverified.

## 2026-12-05: Prototype 7 (agent fleet, v3)

- v2 deployed on Sepolia (`deployments/sepolia-v2.json`); live v2 drill run by the team with `npm run drill:live`.
- Built: `OathFleet` (subnames, prune, respawn lock, ENSIP-25/26/28/31), name-keyed scores with `OathScoreSync` roll-up, EIP-712 signed slices from consented accounts, an ENS-priced second pool, a liquidity-based size cap, window averages, `poke`, and a Claude planner with deterministic checks. Contracts split into linked libraries to fit Sepolia's 2^24 gas cap.
- Tests: 76 Foundry runs and 10 JS tests pass. The v3 deploy and the five-round v3 drill pass on a Sepolia fork against the live ENS resolver (93 transactions). See [Prototype 7](docs/prototype-7.md).
- Next: `npm run deploy:v3` and `npm run drill:v3` on Sepolia; push; redeploy the dashboard; revoke the pre-fleet `oath.plan` roles; video and submission.

## 2026-12-05: Prototype 8 (live, nothing scripted)

- The live v2 drill stopped after three kept trades because the v3 rebuild changed the ABIs it loaded. Fixed by pinning the v2 artifacts (`deployments/artifacts-v2`, matching the Sepolia bytecode). Re-run `npm run drill:live`.
- Built: the Chainlink reference feed, faucet tokens, guest join, the live deploy, always-on bots on GitHub Actions, and the live page. Tests: 85 Foundry runs and 10 JS tests pass. The live and page rehearsals pass on a Sepolia fork. See [Prototype 8](docs/prototype-8.md).
- Next (team): `npm run deploy:live`, add the `OATHBOOK_BOT_WALLETS` secret, push, redeploy the dashboard.

## 2026-12-05: Live market hardening and evidence (phases 1 to 5)

- **Always-on bots:** GitHub never fired the bots' cron (only manual runs ticked), and two agent bonds were forfeited while no keeper ran. The workflow now loops for about 5h40m and dispatches its successor. A push replaces the loop with a 4-minute run that hands off, and that hand-off was verified on GitHub. The keeper and LP run every 2 minutes, the full tick every 10. On Sepolia, treasury and dca kept their next plans and the keeper settled both unattended. The judge container check is green again: its fork demo now links `OathHookLogic`.
- **Keeper fixes:** `poke` used a gas estimate that let the hook's guarded payout run out of gas, so forfeits stayed queued. It now sends a fixed limit and checks the donation. Arbitrage swaps up to 10 oWETH or 15,000 oUSD, and the price limit stops each one at Chainlink.
- **Judge page:** a Commitment panel shows the promise, bond, LP reaction, fills, the Chainlink round and pool average used at settlement, the outcome and why, who settled it, and where the bond went, with receipts. Guest names no longer collide. The page rehearsal now covers two guests kept and refunded by the keeper, a neutral refund and a forfeit paid to LPs.
- **Fleet drill:** re-run on a fresh fork against the current contracts (93 transactions) and published on the dashboard, with a recorded result for each pitch scene: pruning, locked respawn, pool B priced from the ENS tier, and the `ToxicFlow` tier drop.
- **Results:** [docs/results.md](docs/results.md), regenerated by `npm run results`, adds front-runner profit by pool depth, honest and LP figures from the paired runs, break-even sizes, gas per lane and live outcomes, each labelled by source.
- **Tests:** 90 Foundry tests, 10 JS tests, the dashboard browser test at four widths, and both fork rehearsals pass.
- **Public:** the Vercel dashboard is redeployed (only `dashboard/dist` is uploaded) and passes the browser test at four widths. On public Sepolia, three fresh wallets used the hosted page without clicking Settle: two were kept and refunded their exact bonds, and one missed and was forfeited, with the bond donated to LPs. The keeper settled all three, and the LP prepared before every window ([evidence](deployments/live-guest-proof.json)). Arbitrage now runs every 2 minutes.
- **Next (team):** revoke the pre-fleet `oath.plan` roles; video and submission.

## 2026-12-06: Phases 1 to 6 (overnight)

- **Phase 1, live proof run 2:** three new wallets used the public page with every fix live. Two were kept and refunded exactly by the keeper; one was forfeited by the keeper and donated to LPs; the LP prepared before every window ([evidence](deployments/live-guest-proof-2.json)).
- **Phase 2, planner:** GitHub Models was retired on 30 July 2026, so the free planner uses the OpenAI-compatible endpoints of Gemini (`GEMINI_API_KEY`) or Groq (`GROQ_API_KEY`), after Claude if set. Each draft still passes the code checks, and the planner is recorded in the Actions job summary. It needs a key to run live; until then the agents use the labelled rule-based plans.
- **Phase 3, legacy roles:** [scripts/revoke-legacy-roles.mjs](scripts/revoke-legacy-roles.mjs) revokes the Prototype 1 agent's and Prototype 5 publisher's `oath.plan` roles and the v2 score's record roles. Rehearsed on a fork: both legacy writers lose the ability to forge a plan and guests still publish. Live run needs the owner key: `npm run revoke:roles`.
- **Phase 4, keeper scaling:** ticks cache scanned events and decoded plans per deployment, re-reading the last 64 blocks; Actions carries the cache between runs. Cached and uncached ticks see the same state; both rehearsals pass; the live loop ran on it with no failed tick.
- **Phase 5, pitch scenes:** [scripts/bots/live-scenes.mjs](scripts/bots/live-scenes.mjs) plays seven scenes with throwaway wallets (no team key). The fork rehearsal passes all of them. The live run was held back for the team's decision, because pruning two guests locks new names at T0 for 30 days: `npm run scenes:live`.
- **Phase 6, docs:** [How it works now](docs/how-it-works.md), [invariants and their tests](docs/invariants.md), and live limits in the threat model; the README links them.
