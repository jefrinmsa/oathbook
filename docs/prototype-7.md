# Prototype 7: the agent fleet (v3)

Prototype 7 completes the ENS and Uniswap integrations described in the v2.2 report:
- an agent fleet under `oathbook-agents.eth`, with pruning and a respawn lock;
- the ENSIP-25, 26, 28 and 31 records;
- EIP-712 signed slices, including from consented accounts;
- a second pool that prices agents from ENS;
- a liquidity-based size cap and time-weighted window averages;
- `poke()`;
- a planner (one Claude call per plan, checked in code).

## What is new

### ENS

| Feature | How it works | Code |
|---|---|---|
| Agent subnames | `OathFleet.spawn` creates `<label>.oathbook-agents.eth`. It sets the address to the agent's wallet, writes `agent-context` (ENSIP-26) and `agent-registration[<ERC-7930 fleet>][<label>]` (ENSIP-25; the fleet is the registry), and links the wallet in the book. | [`spawn`](../src/OathFleet.sol#L81), [`registrationKey`](../src/OathFleetLogic.sol#L65) |
| Per-name plan scoping | The live ENSv2 permissioned resolver has **no per-name scoping**: a role holder can write a key on every name. The fleet therefore holds the write roles and only writes a subname's `oath.plan` for that subname's own agent. This is the report's documented fallback. | [`publishPlan`](../src/OathFleet.sol#L107) |
| Prune | Anyone may prune a subname with two unexcused breaks among its last ten announcements. Pruning clears its address and plan and sets `oath.status` to `pruned`, so it can no longer check in. | [`prune`](../src/OathFleet.sol#L116) |
| Respawn lock | While the fleet has two or more prunes in 30 days, a new child stays at T0 for five announcements (invariant 13). | [`lock`](../src/OathScore.sol#L121) |
| Owned accounts (ENSIP-28) | The agent lists a second wallet with the wallet's EIP-712 consent, verified on chain, as the data records `accounts[11155111]` and `accounts[11155111][0x…]`. | [`addAccount`](../src/OathFleet.sol#L132) |
| Payment preference (ENSIP-31) | The payroll agent's `payment-preference` data record is an ERC-7930 entry for test WETH on Sepolia. | [`setPaymentPreference`](../src/OathFleet.sol#L148) |
| Scores by name | OathScore keys records by namehash. `OathScoreSync` writes `oath.score`, `oath.tier` and `oath.markout` per agent, and the parent roll-up (`oath.score`, `oath.markout`, `oath.fleet`) on `oathbook-agents.eth`. | [`syncToENS`](../src/OathScoreSync.sol#L29), [`syncFleet`](../src/OathScoreSync.sol#L43) |

### Uniswap v4

| Feature | How it works | Code |
|---|---|---|
| Signed slices | `swapWithSlice` carries an EIP-712 slice: domain `{"Oathbook", "2", chainId, hook}`, message `{announcementId, poolId, zeroForOne, amountSpecified, sliceNonce, deadline}`. The signer must be the agent or a consented account. Each nonce works once (invariant 6). | [`swapWithSlice`](../src/OathRouter.sol#L58), [`_acceptSlice`](../src/OathHook.sol#L227), [`mayTrade`](../src/OathHookLogic.sol#L123) |
| Second pool reads ENS | Pool B (same hook, tick spacing 10) is ENS-priced. The Oath-lane fee comes from the agent's `oath.tier` record, not from OathScore. | [`configureEnsPricing`](../src/OathHook.sol#L85), [`ensTierFee`](../src/OathHookLogic.sol#L132) |
| Liquidity cap | Size is capped at the lower of the tier's base cap and the tier's share (2%, 5% or 10%) of the lowest of the pool's last five per-block liquidity readings. This blocks adding liquidity just before check-in. | [`sizeCap`](../src/OathScore.sol#L256), [`liquidityValue`](../src/OathHookLogic.sol#L166) |
| Window averages | The hook keeps a time-weighted pool price. An excuse needs the outside reference at window close **and** the pool's time-weighted average over the checkpointed window to be past the limit. | [`checkpoint`](../src/OathHook.sol#L181) |
| `poke()` | Pays queued forfeits and fees to in-range LPs, and updates the averages, without a swap. A payout is skipped rather than allowed to starve a swap of gas. | [`poke`](../src/OathHook.sol#L155), [`drip`](../src/OathHook.sol#L168) |

### Agents

[`scripts/agents/planner.mjs`](../scripts/agents/planner.mjs) drafts each plan with one `claude-opus-5-5` call: structured JSON output, low effort, and server-side refusal fallback (`fallbacks: "default"`).

Deterministic code then checks the draft against the owner policy and the book's rules: the `dMin` distance, the size cap, the owner maximum, the window bounds and the budget. Only then can the draft be published. A draft that fails is replaced by the rule-based draft, and the reasons are recorded.

Without credentials (`ANTHROPIC_API_KEY`, or an `ant auth login` profile), or with `OATHBOOK_PLANNER=rules`, the rule-based draft is used and labelled as such on the dashboard.

There are three roles: **treasury**, **payroll** (driven by its ENSIP-31 preference) and **DCA**.

## Contract sizes on Sepolia

Sepolia caps a transaction at 2^24 gas, and code costs about 1,580 gas per byte. Heavy logic therefore lives in three linked libraries: [`OathBookLogic`](../src/OathBookLogic.sol), [`OathHookLogic`](../src/OathHookLogic.sol) and [`OathFleetLogic`](../src/OathFleetLogic.sol). The ENS writer is a separate contract, [`OathScoreSync`](../src/OathScoreSync.sol), and the hook is deployed through the standard CREATE2 deployer `0x4e59…956C`.

Measured deploy gas:

| Contract | Deploy gas |
|---|---|
| OathBook | 16.1M |
| OathHook | 14.2M |
| OathFleet | 13.9M |
| OathScore | 11.4M |
| OathHookLogic | 10.8M |
| OathBookLogic | 8.5M |

## Tests

```sh
npm run build
npm test          # 76 Foundry runs: CheckInRules, FeeLanes, ScoreAndCheaters, Fleet, Invariants, and the earlier suites
npm run test:js   # trade window, treasury policy, planner checks
```

The fleet suite runs against a name-aware resolver fixture that behaves like the live resolver (records per name, roles per key or root, no per-name scoping). It covers:
- spawn records and book linking;
- plan scoping;
- prune and the respawn lock (invariant 13);
- ENSIP-28 consent and ENSIP-31 preference;
- signed slices: reuse, a stranger's signature, an amount mismatch, and the agent's own slice;
- the ENS-priced pool;
- the parent roll-up;
- the liquidity cap;
- `poke`.

`Invariants.t.sol` fuzzes report invariants 3, 5, 8 and 14.

## Deploy and run on Sepolia

The owner and agent keys in `.env` (see [`.env.example`](../.env.example)) are enough to deploy:

```sh
npm run build
npm run deploy:v3   # about 50 owner transactions; resumable; writes deployments/sepolia-v3.json
npm run drill:v3    # about 45 minutes of real time; writes dashboard/dist/drill.json with Etherscan links
```

The deploy script:
- reuses the v2 test tokens;
- generates the payroll, DCA, respawn and consent wallets into `fleet-wallets.local.json` (git-ignored, testnet only) and funds them;
- grants the fleet root text, address and data roles, and grants OathScoreSync the four score keys;
- spawns the treasury, payroll and DCA subnames.

The drill runs five rounds. The agents within each round run in parallel.

| Round | What happens |
|---|---|
| 1 | Treasury kept trade (LP reacts); payroll and DCA break promises |
| 2 | Treasury trade partly executed by its consented wallet with a signed slice; second breaks; payroll and DCA pruned |
| 3 | `payroll2` respawned under lock; tight-limit ghost; treasury window with the split copycat, arbitrage and promise-breaker; ENS sync (T1) |
| 4 | Treasury trades on ENS-priced pool B at 15 bps; the locked respawn pays 30 bps |
| 5 | Informed treasury trade (`ToxicFlow`, T0); pool pusher on pool B forfeits and the forfeit is donated; final ENS sync and roll-up |

## Results from the fork rehearsal

Fork of Sepolia block 12272322, with the official PoolManager and the live ENS resolver, 93 transactions. The planner ran without credentials, so every plan came from the rule-based draft.

| Check | Result |
|---|---|
| Lanes | Oath 30 bps at T0 and 15 bps at T1 or from ENS on pool B; normal 30; front-run 60 (second same-block copy slice and the pool pusher); promise-breaker 100 |
| Fleet | `payroll` and `dca` pruned (no address, status `pruned`); `payroll2` locked with 3 announcements left |
| ENS | `treasury` showed `oath.tier` T1, then T0 with `oath.markout` 160 after the informed trade; parent showed `oath.fleet` `agents=4;active=2;pruned=2` |
| Payouts | 5.0044 USD queued and 5.0044 USD donated to LPs |

## Remaining limits

- The reference price is the team's labelled scripted feed. A Chainlink adapter is not built.
- One market wallet plays the copycat, accomplice and arbitrageur. The payroll and DCA wallets are generated test wallets.
- Permissions granted to earlier prototypes remain on the resolver. The agent's direct `oath.plan` role and the judge publisher's role predate the fleet, and with no per-name scoping they could write any name's plan. Revoke them when the v3 fleet replaces the earlier demos.
- `agent-endpoint[*]` (ENSIP-26) is not written, because the agents have no MCP or A2A server.
- The liquidity value uses the bond token's virtual reserve (`L / sqrtP` or `L * sqrtP`), not the tokens actually in range.
