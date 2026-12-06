# Oathbook: Build plan

Part 6 of 9 in the Oathbook documentation. Start at the project's `README.md` if you're new.

## Active build plan (72 hours, including video)

H0 = Thu 3 Dec 22:30 IST. Target submission at H70 (Sun 6 Dec 20:30 IST), leaving two hours before the H72 deadline.

| Hours | Work | Exit check |
|---|---|---|
| H0-H14 | Verify the Uniswap v4 hook and ENS resolution and permissions in parallel, then connect one local bonded swap. | One run publishes, commits, swaps, settles, and returns the bond. |
| H14-H26 | Connect the treasury agent and ENS plan. Start testnet setup and dashboard integration in parallel. | A valid plan executes within owner-set limits; invalid plans and unauthorized edits are rejected. |
| H26-H38 | Implement settlement outcomes and the labelled scripted feed. | Excused skip, unexcused miss, and missing-data refund show the expected balances and status. |
| H38-H56 | Connect the reactive LP, run the paired comparison, and rehearse the public dashboard on testnet. | Measured results are reproducible and judges can trace a completed trade to its transactions. Feature freeze at H56. |
| H56-H68 | Script, rehearse, record, edit, and upload the demo video. Finish README links, FEEDBACK.md, and the Uniswap feedback form in parallel. | Video is uploaded and the public demo and repository links work while logged out. |
| H68-H70 | Run the final submission checks and submit. | Submission is confirmed. |
| H70-H72 | Hold the remaining time for submission fixes. | Final links and uploaded materials are verified. |

### Fallbacks and limits from the broader design

The following reference notes describe the broader v2.2 design. Apply only the items relevant to the focused core in AGENTS.md.


| When | If | Then |
|---|---|---|
| H4 | A contract can't read ENSv2 text records | Drop the ENS prize; keep Uniswap (no decorative mirror, K3) |
| H4 | EAC can't scope a single record | A small resolver-side contract enforces the one-record rule (disclose) |
| H4 | v4 not usable on Sepolia | Another testnet with v4, with the check-in reading a mirrored ENS snapshot (disclose) |
| H4 | `donate` from `afterSwap` too fiddly | Chunked donate at settlement through a keeper (disclose the sniping risk) |
| H4 | Chainlink unusable | ReferenceFeed only, labelled; Chainlink adapter becomes roadmap |
| H24 | One-hour lead time too slow for testing | Lead time is a constructor parameter: short on the local fork, one hour on Sepolia |
| H36 | Liquidity-provider bots too complex | One reactive bot that adds a fixed range ahead of each window |

**Cut list, in order:**

1. ENSIP-31 payroll conversions
2. Passive liquidity-provider bot
3. Volatility-scaled `dMin` (use the fixed floor)
4. Chainlink adapter (keep ReferenceFeed)
5. Fleet roll-up lock
6. Payouts inside the swap (switch to the chunked fallback)

**Never cut:** lead-time check-in, `dMin` and the fee, the R-based excuse, lanes v2 (direction plus per-block), markout-gated tiers, EAC delegations, `oath.plan` in ENS, pruning, the second pool reading the score, measured results, and the honesty section.

## Day-1 task checklist

All done on 4 December (see the first commits and docs/prototype-1.md).

- [x] Create the public GitHub repo `oathbook`; first commit: README skeleton, AI_USAGE.md, docs/
- [x] Every member has a funded Sepolia wallet (faucets) and the shared `.env.example`; no keys in git
- [x] Spike H0-H4: deploy a test v4 hook on Sepolia; read an ENSv2 text record from a contract; confirm EAC single-record delegation
- [x] Register `oathbook-agents.eth` (or the chosen parent) on Sepolia ENSv2
- [x] Decide the reference feed: a Chainlink Sepolia feed for the pair if available, otherwise the labelled ReferenceFeed
- [x] Contracts lead: OathBook skeleton plus the first 10 Foundry tests
- [x] Agents lead: one honest agent writing `oath.plan` and checking in
- [x] Demo lead: dashboard skeleton on Vercel (a live link, required by ENS)
- [x] End of day 1: one full announce, swap, settle and sync loop on Sepolia with explorer links


---

**Next:** [Setup, stack and accounts](07-setup.md)
