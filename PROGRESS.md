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
