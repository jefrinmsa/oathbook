# AI usage

Codex reviewed the supplied Oathbook design archive, adapted its repository guidance, helped refine scope and milestones, and prepared this documentation. The imported design material retains its original attribution where known.

Record the tool, affected files, contribution, and human review as work proceeds. Preserve prompts and planning artifacts relevant to the submission under the applicable event rules.
- Prototype 1: Codex implemented the escrow, hook, router, factory, integration tests, and the Sepolia ENS verification script and documented the local test results. The team signed the live Sepolia setup and trade transactions.
- Prototype 2: Codex implemented the policy checks, transaction runner, Sepolia entry point, and tests. The treasury runner was exercised on a Sepolia fork and in the Prototype 5 public run.
- Prototype 3: Codex implemented the scripted feed, outcome and history tracking, and settlement tests. The test suite ran locally and on a Sepolia fork.
- Prototype 4: Codex implemented the reactive LP, signer runner, equal-fee control, and scenario tests, and documented the measured results.
- Prototype 5: Codex implemented the receipt verifier, interactive walkthrough, local runner launch and recovery, fork orchestration, and browser checks. The team signed the public setup, started both local signers, resumed the treasury runner after a network outage, and authorized hosting. Codex verified the public receipts and tested the deployed dashboard in fresh browser sessions.
- Prototype 6 (Claude Code): Claude Code implemented the v2 check-in rules, partial fills and pool observations in `OathBook`, the four fee lanes and LP payout drip in `OathHook`, `OathScore` (markouts, tiers, `ToxicFlow`, `syncToENS`), slice swaps in `OathRouter`, the `checkInCost` wallet changes, the v2 setup-wallet profile, the fork drill (`scripts/drill-v2.mjs`), the dashboard drill section, and the CheckInRules, FeeLanes and ScoreAndCheaters test suites. It ran the Foundry suite, the fork rehearsal, the fork drill and the dashboard browser check. The team directed the scope from the v2.2 report; live Sepolia deployment of the v2 stack is signed by the team.
