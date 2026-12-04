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
