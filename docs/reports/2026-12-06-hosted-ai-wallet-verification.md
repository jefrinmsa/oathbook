# Hosted AI and judge-wallet verification — 6 December 2026

Verified by Codex against GitHub Actions logs, the local dashboard at `http://127.0.0.1:4300/try.html#join`, and public Sepolia RPC receipts. The user approved MetaMask transactions.

## Judge wallet and real transactions

Wallet: `0x7a7054498711e0E821C7DD8382F558Ea25671f81`.
Commitment: `0x425393aac524569ce4c9842a6a81aa81a7874eedac4ba8024b25d6368e24217c`.
Window: 05:58:48–06:18:48 IST (00:28:48–00:48:48 UTC).

| Check | Evidence | Result |
|---|---|---|
| Bond | [Receipt](https://sepolia.etherscan.io/tx/0xac8547300e83fdacc25bc02470e68a4c17ec110c283f8c3add2573dcfd68292c) | 1 oUSD bond, 30 oUSD promised input |
| First partial fill | [Receipt](https://sepolia.etherscan.io/tx/0x2229d5e3de5a97adbc975bc3929feb0a264ff929c4c969df5002f4902eebbf57) | 15 oUSD, Oath lane, 30 bps |
| Second partial fill | [Receipt](https://sepolia.etherscan.io/tx/0x876365a4be8c7123a91273817397b807c12aebb8f9145cc4d99494cebe565be3) | 15 oUSD, Oath lane, 30 bps; total 100% filled |
| Reverse trade 1 | [Receipt](https://sepolia.etherscan.io/tx/0xa69575396f62bc236bd281e379d95e5f6425be523cad6bd19958a0c38348ee70) | Success, hook LaneCharged lane 2, fee 10000 (100 bps) |
| Reverse trade 2 | [Receipt](https://sepolia.etherscan.io/tx/0x108e9ee5108e6668206ba92fa9899a91d9a6f9bf7561fbcfcb223b7d9c9f8135) | Success, hook LaneCharged lane 2, fee 10000 (100 bps) |
| Automatic refund | [Receipt](https://sepolia.etherscan.io/tx/0x6f8a8b0a712e952a36210c37e78fdd423da455e975c562099c029cb95b66e1dd) | Keeper signed; Filled outcome; token Transfer of exactly 1 oUSD from book to judge |

Refund block 12279155 was mined at 06:20:12 IST, 84 seconds after close. Signer was the configured keeper `0x9dF62163d233adC740b000B8682AA4de4Eb39a18`, not the judge. The reverse trades added no promised fill; because the Oath plan was already fully filled, these reverse trades did not forfeit this bond. This run does not establish the forfeiture outcome for a reverse-only unfilled plan.

## Hosted AI

The repository secret was named `ROQ_API_KEY`, while workflows requested `GROQ_API_KEY`. Both workflows now prefer the correctly spelled secret and accept the existing spelling as a fallback. No secret values were logged or committed.

[Hosted planner check](https://github.com/jefrinmsa/oathbook/actions/runs/47589597581) passed using Groq `openai/gpt-oss-20b`:

- Treasury: 10 USD, 9850 bps minimum rate, 60-minute window.
- Payroll: 10 USD, 9500 bps minimum rate, 60-minute window.
- DCA: 5 USD, 8500 bps minimum rate, 60-minute window.

These are accepted AI drafts against the check script's market fixture; this workflow sends no transactions.

[Restarted live bot run](https://github.com/jefrinmsa/oathbook/actions/runs/47589597595) completed successfully, 0 of 2 ticks failed. It performed the judge refund above and ENS synchronization. Treasury was waiting for its existing window, payroll was already filled, and DCA was resting. Thus this run proves hosted operation and settlement, but not yet a new AI-origin live commitment. DCA becomes eligible to draft again at 07:30:24 IST, subject to the full-tick schedule and current chain conditions.

## Dashboard correction and validation

The trade form retained the prior commitment's `Settled: Forfeited` label while the new commitment panel correctly showed Pending. Resetting the settlement label during refresh fixes this stale message. Verified by reloading and reconnecting the user's wallet; the current pending message then matched the commitment panel.

`node --check dashboard/dist/try.js` passed. All 7 planner unit tests passed. The fix and workflow changes were pushed to GitHub. Public frontend rollout is not established by the local browser check.

## Remaining completion gate

Match a hosted bot's accepted AI planner log to its successful ENS publication and bond receipt. The hosted fixture check alone is insufficient for this gate. Preserve normal agent cadence and do not relabel historical rule-based commitments as AI-generated.

## Completion evidence

The remaining gate was subsequently verified against hosted job `145893646904`, run `47589923030`. At 02:11:00 UTC its DCA log recorded `planner (groq, openai/gpt-oss-20b): 10 USD, limit 9600 bps of R, 60 min window`. The same job then logged:

- ENS publication: `0x77f072ecefd77185f002620fae5af04e5df96d962d2070dc8d7b4ff9af2b39fe`.
- Bond: `0xfa65ff0378c8b91bac5653706b679dee14ecb3b566d7afb15bc130c3d33c93a4`.

Both receipts were independently verified successful on public Sepolia, signed by DCA `0x885A64D31A46344d36FE80a36d5982E96872fE79`. Decoded bond input confirms 10 oUSD input, a 60-minute window and commitment `0xbf9591d9532c4a31bb8756d78c4c80b64ac0e68074146d7b6298ce07b13d171a`. This proves a hosted accepted AI draft progressed through real ENS publication and bonding. It does not claim every historical plan used AI, or that this newly opened DCA trade has already settled.

Codex also added the planner source to the bot workflow push paths so planner changes restart the hosted process. This normal replacement finalized the previous job logs; the previous run is therefore cancelled by deployment, not a trading failure.
