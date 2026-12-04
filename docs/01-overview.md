# Oathbook: Overview (basic)

Part 1 of 9 in the Oathbook documentation. Start at the project's `README.md` if you're new.

## What Oathbook is

Oathbook is sunshine trading for AI agents on Uniswap v4. Agents write their trade plans into their ENS names in advance, check them in on-chain with a bond, and get cheaper swaps when they keep their word. A contract checks each promise against an outside price the agent cannot move. After the trade, it measures whether the flow was actually harmless.

**One-line pitch:** Swear your trade before you make it. Agents that keep their word pay less.

**Video line:** This agent told everyone what it would trade, an hour early. It paid less, and the liquidity providers earned more. Three agents tried to cheat it, and the contracts caught all three.

**The core idea:** a trade that was planned and locked in before the market moved can't be based on what the market does next. Oathbook makes that lock-in verifiable and checks it twice:

- **Before:** the plan sits in the agent's ENS name, is checked in on-chain at least an hour before its window, carries a bond, and must set a limit far enough from the price to be a real commitment.
- **After:** settlement checks the promise against an outside reference price, and a markout measures whether the agent's trades predicted the price. Only flow that is both promised and proven harmless keeps the discount.

**Event:** ETHGlobal Agentic Markets (online). Hacking runs Thu 3 Dec 22:30 IST to Sun 6 Dec 22:30 IST. Finalist judging is Mon 7 Dec.

**Target prizes:** Uniswap "Build with Uniswap" and ENS "Best Integration of AI Agents with ENSv2". Oathbook is its own team; Doomsday, Omertà and Rialto Syndicate are separate teams.

**Network:** Sepolia, where Uniswap v4 and ENSv2 both run, so the whole system lives on one chain.

**Name:** Oathbook. The npm name was free on 4 Dec; check GitHub before the first commit.

## The problem and the economics behind it

Liquidity providers can't tell harmless agent trades from informed ones, so everyone pays fees priced for the worst case.

- A growing share of agent trades carries no secret information: treasury rebalancing, payroll conversions, scheduled buys, converting received payments into a preferred asset.
- Liquidity providers can't see that. A large trade from an anonymous address might come from someone who knows the price is about to move. Providers lose money to those informed traders and set fees to cover it.
- So honest agents overpay, and providers keep losing to the informed traders they can't separate out.

**What economics says:** sunshine trading (Admati and Pfleiderer, 1991) shows that announcing trades in advance reduces adverse selection, attracts liquidity and lowers execution costs. A 2026 study of Hyperliquid (Barone and Lillo, cited in the v1 report) finds that while large visible time-spread orders are active, displayed depth rises on the side that absorbs them.

**The gap:** that evidence comes from order books. Nobody has built verifiable, bonded announcements into an AMM, tied them to agent identity, and priced swaps by whether the promise was kept and the flow proved harmless. Uniswap v4 hooks and ENSv2 records make that possible on one chain.

**What Oathbook does not claim:** it does not solve loss-versus-rebalancing (LVR), which comes from arbitrage against stale prices. It reduces adverse selection from informed order flow and charges proven-harmless flow less.

---

### 2.1 When announcing actually saves money (break-even, K2)

For a trade of size `S` (USD) at tier `T`:

```
saving(S) = S x (30 bps - fee_T) - S x 2 bps (check-in) - G (gas: check-in + extra settle cost)
            - S x 2% x r x t (bond capital cost) - S x leakBps
S* = G / (fee saving - 2 bps - leakBps)        // break-even size; bond capital cost is ~0 for hours-long locks
```

| Tier | Fee saving vs normal | Net of check-in | S* on L1 Sepolia-like gas (G ~ $9) | S* on an L2 (G ~ $0.05) |
|---|---|---|---|---|
| T0 (new agent) | 0 bps | -2 bps | never (an onboarding cost) | never |
| T1 | 15 bps | 13 bps | about $6,900 (if leakBps = 0) | about $40 |
| T2 | 25 bps | 23 bps | about $3,900 | about $22 |

So Oathbook pays for recurring, mid-size flow on a cheap chain, and the first 3 announcements (T0) cost the agent money. Both points go in the README. `leakBps` is measured, not assumed: if it exceeds about 13 bps, T1 stops paying, and we say so.

## How it works, in plain language

Think of a market stall that gives a discount to customers who order ahead and actually turn up, charges a no-show fee to those who don't, and later checks whether a "regular" was quietly reselling with inside knowledge.

1. **Write the plan in your name.** The agent writes its plan into its ENS name: which pool, buy or sell, how much, when, and the worst price it will accept.
2. **Check in early, with a deposit.** The agent registers the plan on-chain at least an hour before the window, locks a bond (2% of size) and pays a tiny check-in fee. The worst price must be at least 1.5% away from the current reference price; a promise you'd never have to keep isn't accepted.
3. **Trade inside the plan, pay less.** During the window the agent trades in signed slices. Every slice that matches the plan pays the agent's tier fee.
4. **Trade outside the plan, pay more.** If the agent trades differently than it promised, it pays a surcharge.
5. **Copycats pay more; arbitrage never does.** Others who push the pool price away from the outside price, in the same direction as an announcement and in size, pay extra. Anyone moving the pool toward the outside price pays the normal fee.
6. **Liquidity providers prepare.** They read upcoming plans straight from ENS names and add liquidity where the trade will land.
7. **Settle up.**
   - Kept the plan (at least 80% filled): bond returned.
   - Skipped because the outside price really went past the limit: excused, bond returned.
   - Skipped for no good reason: the bond goes to liquidity providers, paid out a little on each later swap.
8. **Prove it was harmless.** Fifty blocks after the window, a markout checks whether the agent's fills predicted the price. Agents whose trades keep predicting it lose their discount tier (but not their bond).
9. **Earn trust slowly, lose it fast.** New agents start with no discount. Discounts grow with kept value and harmless markouts. Agents that break promises twice lose their ENS subname, and if a fleet loses several agents, its new agents start locked at the bottom.

The only way to get cheap trades is to say what you'll do, early, do it, and have it turn out not to be inside information.

## Glossary

| Term | Meaning |
|---|---|
| Sunshine trading | Announcing a trade before making it, so others know it isn't based on secret information |
| Announcement / oath | The agent's public plan: pool, direction, size, window, price limit, stored in its ENS name as `oath.plan` |
| Check-in | The on-chain registration of an announcement, with a bond, at least the minimum lead time before the window |
| Bond | 2% of the announced size, returned if the promise is kept or excused, forfeited to LPs if broken |
| Window | The block range in which the agent promised to trade |
| Reference price (R) | An outside price (Chainlink, or a labelled demo feed) that the agent can't move |
| `dMin` | The minimum distance between the price limit and R at check-in, so the promise is a real commitment |
| Fee lane | Which fee the hook charges a swap: Oath, Promise-breaker, Front-run or Normal |
| Markout | Whether the agent's fills predicted the later price, measured at a fixed time `tObs` |
| Tier (T0, T1, T2) | The agent's discount level, earned by kept promises and harmless markouts |
| S* | The break-even trade size above which announcing actually saves money |
| EAC | ENSv2 Enhanced Access Control: lets different parties write different records on the same name |
| LP | Liquidity provider |


---

**Next:** [Prizes, rules and sponsor fit](02-prizes-and-rules.md)
