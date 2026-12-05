# Invariants and the tests that check them

The [report](reports/Oathbook_Complete_Project_Report.md#12-invariants-foundry-45-tests-fuzz-3-5-8-and-14) lists 16 invariants. Each one below names the Foundry tests that check it. Run them all with `npm test` (90 tests in 12 suites). "Fuzz" marks property tests run with random inputs.

| # | Invariant | Tests | Notes |
|---|---|---|---|
| 1 | No discount without a check-in a minimum time before the window | `CheckInRules.testLeadTooShort`, `PrototypeOne.testRejectsOtherWalletAndEarlyExecution` | Implemented as a minimum notice in seconds, set per deployment. The live market uses 120 seconds so judges can try it. The report's 300 blocks is the production setting |
| 2 | No check-in with a limit closer than `dMin` to R0 | `CheckInRules.testFuzzLimitDistance` (fuzz), `CheckInRules.testTightLimitGhostIsRejected` | `dMin` is 150 bps |
| 3 | Pushing the pool alone never produces an excuse while R is fresh | `Invariants.testFuzzPoolPushNeverExcuses` (fuzz), `ScoreAndCheaters.testPoolPusherForfeitsAndLpsArePaid`, `MissedTrade.testPoolPushAloneNeverExcuses`, `MissedTrade.testReferenceMoveWithoutPoolEvidenceIsNotExcused` | An excuse needs both the outside reference and the pool's window average past the limit |
| 4 | A swap toward R is never charged the front-run fee | `FeeLanes.testFuzzArbitrageTowardReferencePaysNormal` (fuzz), `FeeLanes.testOppositeDirectionIsNeverAFrontRun` | Within a 30 bps band around R, a same-direction swap counts as moving away |
| 5 | Same-direction swaps split within one block pay the same lane as one combined swap | `Invariants.testFuzzSplitCopyIsCountedTogether` (fuzz), `FeeLanes.testSplitCopycatPaysTheFrontRunFee`, `FeeLanes.testLargeSameDirectionSwapPaysTheFrontRunFee` | The threshold is 25% of all open announced flow in that direction |
| 6 | A slice signature can't be reused across pools, hooks or nonces | `Fleet.testConsentedAccountTradesWithSignedSlices` | EIP-712 domain includes the hook; nonces are single-use |
| 7 | Cumulative discounted fill never exceeds the announced size | `CheckInRules.testSlicesKeepThePromiseAtEightyPercent`, `CheckInRules.testSeventyPercentFillIsAMissedPromise` | |
| 8 | Total donated never exceeds forfeits plus check-in fees | `Invariants.testFuzzDonationsNeverExceedWhatWasQueued` (fuzz), `FeeLanes.testForfeitIsDonatedToLps`, `Fleet.testPokePaysOutWithoutASwap` | |
| 9 | Each bond is settled exactly once; `settle` succeeds even if the ENS write would fail | `PrototypeOne.testBondedSwapUsesDiscountAndRefundsExactlyOnce`, `MissedTrade.testUnexcusedMissAtExactMinimumForfeitsBondOnce`, `ScoreAndCheaters.testScoreSyncsToEnsOnlyThroughItsOwnGrant`, `ScoreAndCheaters.testOnlyTheBookRecordsOutcomes` | `settle` never writes ENS; `syncToENS` is a separate call |
| 10 | An agent with a rolling markout over `mMax` never holds T1 or T2 | `ScoreAndCheaters.testInformedAgentLosesItsTier` | `mMax` is 30 bps on the live deployment |
| 11 | No announcement exceeds its tier cap or liquidity cap | `ScoreAndCheaters.testSizeAboveTierCapIsRejected`, `Fleet.testSizeCapFollowsTheLowestRecentLiquidity` | |
| 12 | At most one active plan per agent per base asset | `CheckInRules.testOneActivePlanPerAgentAndPool` | Enforced per agent per pool |
| 13 | A fleet with 2 or more recent prunes can't spawn a child above T0 for 5 announcements | `Fleet.testPruneAndRespawnLock` | Applies to guests who join too |
| 14 | A pending payout never makes a swap revert (including with no liquidity in range) | `Invariants.testFuzzPendingPayoutNeverRevertsASwap` (fuzz), `FeeLanes.testPayoutNeverRevertsWithoutLiquidityInRange` | |
| 15 | With a stale R, no swap is charged the front-run fee | `FeeLanes.testStaleReferenceSwitchesTheFrontRunLaneOff` | The live reference is stale after two hours without a Chainlink round |
| 16 | Fees always stay between the tier floor and 1% | `FeeLanes.testFuzzFeesStayInBounds` (fuzz), `FeeLanes.testPromiseBreakerPaysOnePercent` | |

The same rules were also exercised on public Sepolia by the bots and fresh guest wallets. See [live evidence](how-it-works.md#evidence), and the fork drills for the scenes that cannot be produced on demand.
