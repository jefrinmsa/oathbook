# Oathbook: Changelog and review history

Part 9 of 9 in the Oathbook documentation. Start at the project's `README.md` if you're new.

## What changed in v2.2 (third review)

| # | Issue | Fix |
|---|---|---|
| K1 | **Settlement timing could be gamed.** The markout used `R_at_settle`, and anyone can call `settle` whenever they like, so a keeper could pick a flattering moment. | The markout price is observed at a **fixed time** `tObs = windowEndTime + markoutDelay`. `settle(id, roundId)` must pass the **first oracle round at or after `tObs`**: the contract checks `round.updatedAt >= tObs` and `previousRound.updatedAt < tObs`. The caller can't choose the price. If no round lands within `tObs + heartbeat`, the markout is not counted (the stale-R rule). Section 7. |
| K2 | **A cheaper fee is not a cheaper trade.** At T1 the fee drops 15 bps, but the check-in fee, gas, bond capital and any leak from announcing all eat into it. T0 gets no discount at all. | A break-even rule and chart (section 2.1). The demo shows paired runs on the same order and price path, with and without an announcement: the trader's **total** cost and the LPs' net. We claim "cheaper above size S*", never "always cheaper". |
| K3 | **The ENS fallback weakened the ENS case.** Mirroring a Book-side record into ENS makes ENS decorative. | `oath.plan` in ENS is the **only** source of the plan. The check-in reads it on chain and stores only its hash. Pools and ENS share one chain (Sepolia) so the read is direct. The mirrored fallback is removed; if the day-1 read fails, the ENS prize is dropped rather than faked. Section 8. |
| K4 | **Prior art (Amino Hooks) is close.** | Novelty claim narrowed: Oathbook's new piece is a **dated, bonded, public promise of a specific future trade**, which gives LPs time to reposition, then a reputation another pool can read. Bonded identity and post-swap markouts are not claimed as new. Section 4. |
| K5 | **Announcing can move prices on other venues**, which this hook can't stop. | Stated as an honest limit. Measured as `leakBps` in the paired runs (pre-window drift on a second, unhooked pool) and included in S*. |
| K6 | **Pre-kickoff designs.** The From Scratch rule covers "no prior project code, designs or assets". The Sunshine report predates kickoff. | Commit all pre-kickoff planning documents under `docs/planning/` with their original dates, list them in the README, and ask ETHGlobal in Discord whether planning docs count as designs. Build nothing from them before an answer, beyond what the rule allows. |

## Revision notes

| Version | Change |
|---|---|
| v1 (3 Dec, as Sunshine) | Original design, including fixes from the 3 Dec external review |
| v2 (4 Dec) | Renamed to Oathbook. Fixed H1-H13 (free option, pushing the pool, split front-running, arbitrage surcharge, JIT sniping, score farming, long-term information, endless fresh names, ENS looking optional, stuck settlement, straddles, signature replay, griefing) |
| v2.1 (4 Dec) | After the Gemini review: oracle lag and staleness rules (R1), a gas fast path and published gas table (R2), a fix for `donate` reverting with no liquidity plus the liquidity-inflation fix (R3), and the list of claims not to make |
