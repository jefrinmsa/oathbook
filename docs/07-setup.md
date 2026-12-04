# Oathbook: Setup, stack and accounts

Part 7 of 9 in the Oathbook documentation. Start at the project's `README.md` if you're new.

## Setup, stack and accounts

Everything runs on Sepolia and free tiers, so the budget is $0.

**Do first:**

- Get Sepolia test ETH for every key.
- Register `oathbook-agents.eth` on ENSv2 Sepolia.
- Find the official v4 PoolManager and helper addresses on Sepolia, and the Chainlink ETH/USD feed address (believed to be `0x694AA1769357215DE4FAC081bf1f309aDC325306`; confirm).
- Check that `oathbook` is free on GitHub.
- Create the public repo; commit SPEC.md and AI_USAGE.md first.

**Accounts (all free):** one LLM API key for plan drafting (for example Gemini through Google AI Studio), a Sepolia RPC, Vercel.

**Wallets, one key per role:** fleet owner, each announcer and its consented accounts, liquidity-provider bots, cheater bots, arbitrage bot, ReferenceFeed operator, deployer. Keys go in a `.env` listed in `.gitignore`.

| Part | Choice |
|---|---|
| Contracts | Foundry; Uniswap v4-core and v4-periphery (HookMiner); ENS contracts; Chainlink interface |
| Language | TypeScript (Node), pnpm workspaces |
| Chain access | viem (ENS resolution and contract calls) |
| Agents | `apps/agents`: announcers, cheaters, liquidity providers, arbitrage |
| Scheduler | `apps/scheduler`: plans runs an hour ahead; keeper for `poke`, `settle` and `syncToENS` |
| Dashboard | `apps/dashboard`: Next.js on Vercel, live ENS resolution |

**Rules that can disqualify you:**

- All project work starts after kickoff; disclose libraries and starter kits.
- Commit often; a few large commits or a missing history can disqualify.
- Document AI-generated or AI-assisted files in AI_USAGE.md; commit specs and prompts.

---

**Next:** [Demo, showcase and submission](08-demo-and-submission.md)
