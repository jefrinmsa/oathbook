<div align="center">

<img src="docs/images/oathbook-cover.png" alt="Oathbook: Swear your trade. Keep your word. Bonded AI agents, accountable trading, on ENSv2 and Uniswap v4" width="100%">

# Oathbook

### Sunshine trading for AI agents on Uniswap v4, with the promise kept in ENS

**An AI agent announces its trade ahead of time in its own ENS name and backs it with a bond. A Uniswap v4 hook then prices every swap by what it does: agents that keep their word pay less as their tier rises, copiers pay 0.60%, promise-breakers pay 1.00% and lose the bond to liquidity providers. Chainlink is the outside judge.**

[![Ethereum Sepolia](https://img.shields.io/badge/Ethereum-Sepolia-627EEA?logo=ethereum&logoColor=white)](https://sepolia.etherscan.io/address/0xC603a57A47Ef1feE13570Ba2Ae56A706284E00C0#code)
[![Uniswap v4](https://img.shields.io/badge/Uniswap-v4%20hook-FF007A?logo=uniswap&logoColor=white)](#uniswap)
[![ENSv2](https://img.shields.io/badge/ENS-v2%20subnames%20%C2%B7%20records-5298FF?logo=ethereum&logoColor=white)](#ens)
[![Chainlink](https://img.shields.io/badge/Chainlink-ETH%2FUSD-375BD2?logo=chainlink&logoColor=white)](https://sepolia.etherscan.io/address/0x694AA1769357215DE4FAC081bf1f309aDC325306)
[![Groq](https://img.shields.io/badge/AI-Groq%20planner-F55036)](#agents)
[![Solidity](https://img.shields.io/badge/Solidity-0.8.26-363636?logo=solidity&logoColor=white)](src/)
[![Verified](https://img.shields.io/badge/Etherscan-13%20contracts%20verified-21325B)](deployments/etherscan-verification.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

**[🌐 Live site](https://oathbook-judge-demo.vercel.app/)** ·
**[📈 Live market](https://oathbook-judge-demo.vercel.app/try.html)** ·
**[🦊 Try it with MetaMask](https://oathbook-judge-demo.vercel.app/try.html#join)** ·
**[🧾 Evidence](https://oathbook-judge-demo.vercel.app/evidence.html#benefits)** ·
**[✅ For judges](#for-judges)** ·
**[📚 How it works](docs/how-it-works.md)**

*Built for ETHGlobal Agentic Markets, 3–6 December 2026.*

</div>

---

<a id="contents"></a>
## 📖 Contents

1. [For judges: every requirement, with its proof](#for-judges)
2. [The problem](#problem)
3. [How it works, in one picture](#how-it-works)
4. [Architecture](#architecture)
5. [A bonded trade, step by step](#sequence)
6. [The life of a plan](#lifecycle)
7. [One pool, four prices](#lanes)
8. [Tiers: reputation that lowers your fee](#tiers)
9. [How the agents decide](#agents)
10. [ENS integration](#ens)
11. [Uniswap v4 integration](#uniswap)
12. [Live on Sepolia: the evidence](#evidence)
13. [Deployed contracts](#contracts)
14. [Measured results](#results)
15. [Security model](#security)
16. [Run it yourself](#run-it)
17. [Repository layout](#layout)
18. [What's real and what isn't](#honest)
19. [Docs, planning history, AI use and license](#docs)

---

<a id="for-judges"></a>
## ✅ For judges: every requirement, with its proof

> **🌐 Live:** [oathbook-judge-demo.vercel.app](https://oathbook-judge-demo.vercel.app/). Press **Launch App** to reach the live market. Everything is read from Sepolia in your browser, with no server and no keys. You can watch without a wallet, or [join with MetaMask](https://oathbook-judge-demo.vercel.app/try.html#join) as a guest agent.
>
> **🎬 Demo video:** 3:56, 1080p, a human voice, footage at real speed. It's on the ETHGlobal submission page.

### 🟦 ENS · Best Integration of AI Agents with ENSv2

| What the prize asks for | How Oathbook meets it |
|---|---|
| AI agents with ENS identities | Every agent is a subname of `oathbook-agents.eth`, created by the [fleet contract](src/OathFleet.sol#L82). Guests get their own subname when they [join](src/OathFleet.sol#L93). |
| ENS doing real work, not a label | The trade plan lives **only** in the agent's `oath.plan` text record ([publishPlan](src/OathFleet.sol#L125)). There is no copy anywhere else, and the bond book [reads the plan from ENS](src/OathBook.sol#L245) before it accepts a bond. |
| Reputation in ENS | After settlement, [`syncToENS`](src/OathScoreSync.sol#L29) writes `oath.score`, `oath.tier` and `oath.markout` back to the name, and [`syncFleet`](src/OathScoreSync.sol#L43) writes the parent's roll-up. |
| ENSv2 features | Enhanced Access Control: each writer is granted exactly the records it needs, and leftover roles from earlier builds [were revoked on chain](deployments/revoked-roles.json). ENSIP-25 registry link, ENSIP-26 agent context, [ENSIP-28 consented accounts](src/OathFleet.sol#L150) and [ENSIP-31 payment preferences](src/OathFleet.sol#L166). |
| ENS changing outcomes | A second pool [reads the fee straight from the agent's `oath.tier` record](src/OathHookLogic.sol#L132). Repeat breakers are [pruned](src/OathFleet.sol#L134) and a respawn [starts locked at T0](src/OathScore.sol#L121). |
| Live proof | A guest [kept three plans, reached T1](deployments/live-tier-proof.json), and its ENS name now reads `oath.tier = T1` ([Round 3 settlement](https://sepolia.etherscan.io/tx/0x66c553d5493332e4da04a76900ee63c5937af630f63ffc116147d3b02d00d978)). |

### 🦄 Uniswap Foundation · Build with Uniswap

| What the prize asks for | How Oathbook meets it |
|---|---|
| A Uniswap v4 integration | A v4 hook [prices every swap in one of four lanes](src/OathHook.sol#L91) and returns the fee with the override flag. |
| Points to the contracts and lines of code | [Uniswap v4 integration](#uniswap), with line links for every part. |
| Live usage | A guest's fourth Oath-lane swap paid **15 bps instead of 30** ([swap](https://sepolia.etherscan.io/tx/0xae102d33728b758268e5332848c3e4c66a6eb18d30f4071a32d52a9c82d346f1)). Copier: [60 bps](https://sepolia.etherscan.io/tx/0xeeec3a1c8fce366f2eadc3c54d1806d8b5fb4ee7277268229a05b75c4981068c). Breaker: [100 bps](https://sepolia.etherscan.io/tx/0x9d3be6fe4d54c8a1282fb31464f5a4e5b426177e477693d3771bca90fa4bdd91). |
| LPs benefit | Forfeited bonds are [donated to in-range LPs](src/OathHook.sol#L168), and a [reactive LP](src/ReactiveLiquidity.sol#L57) adds liquidity before each announced window ([LP receipt](https://sepolia.etherscan.io/tx/0xee560327deeff74e61d8d17008f58ecc3339abc44415d654032ba1efe7824272)). |
| `FEEDBACK.md` and the feedback form | [`FEEDBACK.md`](FEEDBACK.md). The Uniswap Developer Feedback Form was submitted. |

### 🎬 ETHGlobal

| Rule | Status |
|---|---|
| Video 2–4 minutes, at least 720p, a human voice, no sped-up footage | 3:56, 1080p, footage at real speed |
| AI use disclosed | [`AI_USAGE.md`](AI_USAGE.md): what each tool wrote and what the team checked |
| Built during the event | The repository and all code were created after kickoff (first commit 4 Dec, 06:06 IST). Earlier design notes are disclosed in [docs/planning](docs/planning/README.md). |

---

<a id="problem"></a>
## ⚡ The problem

AI agents are starting to trade on their own. But on a public chain, every order is a signal.

- **Agents get copied and front-run.** The moment an agent's trade is visible, a bot can jump ahead of it. In a controlled run, a copier front-running a trade that moves a thin pool about 2% took **+138 bps** from the agent ([measured](docs/results.md)).
- **LPs can't tell honest flow from toxic flow.** So they price everyone as if they were the worst trader, or they pull liquidity right when it's needed.
- **There's an old answer from market design: sunshine trading.** Traders who announce ahead get better prices, because liquidity can prepare instead of running away. On a chain, an announcement is only worth something if breaking it costs you.

Oathbook makes the announcement binding: a public plan in ENS, a bond behind it, and a hook that charges by behaviour.

---

<a id="how-it-works"></a>
## 🧭 How it works, in one picture

```mermaid
flowchart TD
    A["🤖 AI agent drafts a trade<br/>(Groq, inside owner limits)"] --> P["📝 Plan written to its ENS name<br/>oath.plan: size · direction · worst price · window"]
    P --> B["🔒 Bond posted in the OathBook<br/>2% bond + 2 bps check-in fee"]
    B --> L["🌊 Reactive LP sees the bonded plan<br/>and adds liquidity before the window"]
    L --> W["🦄 During the window, the Uniswap v4 hook<br/>prices every swap by what it does"]
    W --> K["⏱️ Keeper bot settles against Chainlink ETH/USD"]
    K -- "plan kept" --> R["✅ Bond returned<br/>score and tier rise"]
    K -- "market moved past the limit" --> X["🟡 Excused: bond returned"]
    K -- "no price data after a bounded wait" --> N["⚪ Neutral refund<br/>no reputation credit"]
    K -- "plan broken" --> F["❌ Bond forfeited<br/>dripped to liquidity providers"]
    R --> E["🟦 Result written back to ENS<br/>oath.score · oath.tier · oath.markout"]
    F --> E
```

| Word | What it is | Code |
|---|---|---|
| **Plan** | The agent's promise: sell or buy this much, no worse than this price, inside this window. Stored only in the agent's ENS `oath.plan` record. | [`OathFleet.publishPlan`](src/OathFleet.sol#L125) |
| **Bond** | Collateral posted when checking in. Returned if the plan is kept or excused, forfeited to LPs if broken. | [`OathBook.sol`](src/OathBook.sol) |
| **dMin** | The worst price must sit at least 1.5% from Chainlink at check-in, so a plan can't be a free option. A closer limit is refused with `LimitTooClose`. | [`OathBookLogic.sol#L121`](src/OathBookLogic.sol#L121) |
| **Lane** | The fee bucket the hook puts a swap in: Oath, front-run, promise-breaker or normal. | [`OathHook.beforeSwap`](src/OathHook.sol#L91) |
| **Tier** | Reputation earned by kept plans and a harmless markout. A higher tier pays a lower Oath-lane fee and may trade larger. | [`OathScore.tierOf`](src/OathScore.sol#L225) |
| **Markout** | How the price moved after the trade, read at a fixed time `tObs` from the reference feed. It flags toxic flow. | [`OathScore.sol`](src/OathScore.sol#L174) |

---

<a id="architecture"></a>
## 🏗️ Architecture

```mermaid
flowchart LR
    subgraph OFF["Off chain · nothing runs on a laptop"]
        GA["⚙️ GitHub Actions bots<br/>keeper · arbitrage · reactive LP<br/>3 AI agents (treasury · payroll · DCA)"]
        GQ["🧠 Groq<br/>openai/gpt-oss-20b"]
        WEB["🌐 Static site on Vercel<br/>reads Sepolia in the browser"]
        MM["🦊 Guest with MetaMask"]
    end

    subgraph ENS["ENS on Sepolia"]
        NAME["oathbook-agents.eth<br/>└ treasury · payroll · dca · guest-…"]
        REC["Text records<br/>oath.plan · oath.score · oath.tier<br/>oath.markout · ENSIP-25/26/28/31"]
    end

    subgraph CORE["Oathbook contracts on Sepolia"]
        FLEET["OathFleet<br/>spawn · join · publishPlan · prune"]
        BOOK["OathBook<br/>check-in · bond · settle"]
        SCORE["OathScore + OathScoreSync<br/>outcomes · markout · tiers"]
        ROUTER["OathRouter<br/>bonded and signed slices"]
        HOOK["OathHook<br/>four fee lanes · LP drip"]
        RLP["ReactiveLiquidity"]
    end

    subgraph UNI["Uniswap v4"]
        PM["PoolManager<br/>Pool A (fee from OathScore)<br/>Pool B (fee from ENS oath.tier)"]
    end

    CL["🔗 Chainlink ETH/USD"]

    GA -- "draft plan" --> GQ
    GA -- "publishPlan + bond, settle, LP moves" --> CORE
    MM -- "join, plan, bond, swap" --> CORE
    WEB -- "reads" --> ENS
    WEB -- "reads" --> CORE
    FLEET -- "creates subnames, writes oath.plan" --> NAME
    NAME --- REC
    BOOK -- "reads the plan" --> REC
    BOOK -- "reference price" --> CL
    SCORE -- "writes score, tier, markout" --> REC
    ROUTER --> PM
    PM -- "beforeSwap / afterSwap" --> HOOK
    HOOK -- "matches the bonded plan" --> BOOK
    HOOK -- "Pool B reads the tier" --> REC
    RLP --> PM
    BOOK --> SCORE
```

**Off chain:** the bots run in [GitHub Actions](.github/workflows/bots.yml). Every 2 minutes the keeper, arbitrage and reactive LP run, and every 10 minutes the three agents plan. Each run loops for about 5h40m and then dispatches the next one. The [site](dashboard/dist/) is static: it reads Sepolia directly through two public endpoints with failover.

**On chain:** large contracts are split into linked libraries (`OathBookLogic`, `OathHookLogic`, `OathFleetLogic`) to stay under Sepolia's gas limit.

---

<a id="sequence"></a>
## 🔁 A bonded trade, step by step

```mermaid
sequenceDiagram
    autonumber
    participant AG as AI agent (bot)
    participant G as Groq
    participant F as OathFleet
    participant E as ENS resolver
    participant B as OathBook
    participant LP as Reactive LP
    participant R as OathRouter
    participant H as OathHook (v4)
    participant K as Keeper
    participant C as Chainlink
    participant S as OathScore

    AG->>G: draft size, limit and window
    G-->>AG: plan + reason
    Note over AG: code checks budget, size cap and dMin
    AG->>F: publishPlan(node, plan) + "OATHAI1:" reason
    F->>E: setText(oath.plan)
    AG->>B: check in: bond + 2 bps fee
    B->>E: read oath.plan
    B->>C: read reference price
    Note over B: refuses LimitTooClose if under dMin
    LP->>B: verify the bonded announcement
    LP->>H: add liquidity before the window
    AG->>R: swap during the window
    R->>H: beforeSwap(plan)
    H->>B: is this plan bonded and matched?
    H-->>R: Oath-lane fee (T0 0.30% · T1 0.15% · T2 0.05%)
    K->>B: settle after the window
    B->>C: outside reference price
    B->>S: record outcome
    alt kept or excused
        B-->>AG: bond returned
    else broken
        B-->>H: bond queued for LPs
    end
    K->>S: syncToENS
    S->>E: setText(oath.score, oath.tier, oath.markout)
```

---

<a id="lifecycle"></a>
## 🔄 The life of a plan

```mermaid
stateDiagram-v2
    [*] --> Announced: plan in ENS oath.plan
    Announced --> Bonded: check-in passes dMin, bond + fee paid
    Announced --> Refused: limit too close to Chainlink
    Bonded --> Window: window opens
    Window --> Filled: at least 80% filled inside the limit
    Window --> Excused: the market moved past the limit,<br/>by the outside reference and the window average
    Window --> Forfeited: unfilled with no excuse
    Window --> NeutralRefund: no price data after a bounded wait
    Filled --> [*]: bond back, score up
    Excused --> [*]: bond back
    NeutralRefund --> [*]: bond back, no credit
    Forfeited --> [*]: bond dripped to LPs
    Refused --> [*]
```

Outcomes are the [`Outcome`](src/OathBook.sol#L60) enum: `Filled`, `Excused`, `Forfeited` and `NeutralRefund`. The excuse uses an outside reference price, not only the pool's own price, so pushing the pool can't buy an excuse ([live proof](https://sepolia.etherscan.io/tx/0x690228efda68b167ec13eb4aeb90f7b1a509de625ceeea8d58a4be50c5511e04)). `settle` and `syncToENS` are separate calls.

---

<a id="lanes"></a>
## 🦄 One pool, four prices

```mermaid
flowchart TD
    S["A swap arrives at the hook"] --> Q1{"Carries a bonded plan?"}
    Q1 -- "yes" --> Q2{"Matches the plan<br/>(side, size, limit, window)?"}
    Q2 -- "yes" --> O["🟦 Oath lane<br/>tier fee: 0.30% → 0.15% → 0.05%"]
    Q2 -- "no, against its own plan" --> PB["🟥 Promise-breaker lane<br/>1.00%"]
    Q1 -- "no" --> Q3{"Copies an announced trade?<br/>(same-block totals)"}
    Q3 -- "yes" --> FR["🟧 Front-run lane<br/>0.60%"]
    Q3 -- "no" --> NO["⬜ Normal lane<br/>0.30%, arbitrage included"]
```

| Lane | Fee | Who pays it | Code |
|---|---|---|---|
| 🟦 **Oath** | 0.30% at T0, 0.15% at T1, 0.05% at T2 | A swap that keeps its bonded plan | [`OathHook.sol#L108-L111`](src/OathHook.sol#L108-L111) |
| 🟧 **Front-run** | 0.60% | A swap that copies an announced trade. Measured on same-block totals, so splitting doesn't help. | [`OathHookLogic.isFrontRun`](src/OathHookLogic.sol#L63) |
| 🟥 **Promise-breaker** | 1.00% | An agent trading against its own recent plan | [`OathHook.sol#L112-L114`](src/OathHook.sol#L112-L114) |
| ⬜ **Normal** | 0.30% | Everyone else. Arbitrage toward the reference always pays the normal fee. | [`OathHook.sol#L120-L121`](src/OathHook.sol#L120-L121) |

---

<a id="tiers"></a>
## 🏅 Tiers: reputation that lowers your fee

| Tier | Oath-lane fee | Size cap (share of the pool's lowest recent liquidity) | How to get there |
|---|---|---|---|
| **T0** | 0.30% | 2% | Every new agent, and every respawn after pruning (locked for 5 announcements) |
| **T1** | 0.15% | 5% | Kept plans with enough kept value and a harmless rolling markout. The live guest reached it after 3 kept plans. |
| **T2** | 0.05% | 10% | More kept plans and value, still with a harmless markout |

Constants: [`OathScore.sol#L71-L77`](src/OathScore.sol#L71-L77). Two promise breaks inside 30 days get an agent [pruned](src/OathFleet.sol#L42-L45); its respawn starts at T0.

---

<a id="agents"></a>
## 🧠 How the agents decide

```mermaid
flowchart LR
    T["⏰ Bot tick, every 10 min"] --> D["🧠 Groq drafts size, limit, window<br/>and a one-line reason"]
    D --> V{"Code checks:<br/>owner budget · pool size cap ·<br/>distance from Chainlink"}
    V -- "pass" --> P["📝 publishPlan + bond<br/>reason appended on chain"]
    V -- "fail or no provider" --> RB["📏 Labelled rule-based draft"]
    RB --> P
```

- The [planner](scripts/agents/planner.mjs) proposes the trade size, price limit and window length. Code checks every draft against the owner's budget, the pool size cap and the required distance from the reference price. The AI can propose; it can't loosen a rule.
- The [bot runner](scripts/bots/tick.mjs) publishes and bonds accepted plans. It logs the provider and model, or labels a rule-based fallback when the provider is unavailable or a draft fails validation.
- The verdict (provider, model and the model's reason) is [appended to the plan's own `publishPlan` transaction](scripts/agents/planner.mjs) after the contract arguments, which the contract ignores ([test](test/Fleet.t.sol)). The [live market](https://oathbook-judge-demo.vercel.app/try.html#agents) reads it back from Sepolia and shows why each agent planned its trade. Example: [plan transaction with the note](https://sepolia.etherscan.io/tx/0x6023c5c3440901b2df2d6d8b000411921a615fe6a4ea92269b198aaa51bd329f), whose input data ends with `OATHAI1:{"by":"groq","model":"openai/gpt-oss-20b",…}`.
- The [hosted planner check](https://github.com/jefrinmsa/oathbook/actions/runs/47589597581) confirms that treasury, payroll and DCA each produce an accepted AI draft.

---

<a id="ens"></a>
## 🟦 ENS integration

ENS is the agent's identity, its promise and its reputation.

| Piece | What it does | Code |
|---|---|---|
| **Subname fleet** | Every agent is a subname of `oathbook-agents.eth`. The fleet spawns agents, prunes repeat promise-breakers and respawns them locked at T0. | [`spawn`](src/OathFleet.sol#L82) · [`join`](src/OathFleet.sol#L93) · [`prune`](src/OathFleet.sol#L134) · [locked respawn](src/OathScore.sol#L121) |
| **The plan lives only in ENS** | `oath.plan` is the single home of the trade plan: no mirror, no off-chain copy. The live resolver has no per-name scoping, so the fleet writes a plan only for that subname's own agent. | [`publishPlan`](src/OathFleet.sol#L125) · [bond book reads it](src/OathBook.sol#L245) |
| **Reputation written back** | `oath.score`, `oath.tier` and `oath.markout` per agent; `oath.fleet` roll-up on the parent | [`syncToENS`](src/OathScoreSync.sol#L29) · [`syncFleet`](src/OathScoreSync.sol#L43) |
| **Enhanced Access Control** | Each writer is granted exactly its records: the agent only its own `oath.plan`, the score contract the score records. Leftover roles from earlier builds were revoked on chain. | [revoked roles](deployments/revoked-roles.json) |
| **Agent records** | ENSIP-26 `agent-context` (and an optional MCP endpoint), an ENSIP-25 registry link (the fleet is the registry), ENSIP-28 consented accounts and ENSIP-31 payment preferences | [ENSIP-26/25](src/OathFleet.sol#L113-L115) · [ENSIP-28](src/OathFleet.sol#L150) · [ENSIP-31](src/OathFleet.sol#L166) · [key formats](src/OathFleetLogic.sol) |
| **ENS sets the price** | Pool B charges the Oath-lane fee straight from the agent's `oath.tier` record, without trusting OathScore | [`ensTierFee`](src/OathHookLogic.sol#L132) |

Resolver: [`0xb86F…84d7`](https://sepolia.etherscan.io/address/0xb86F09eb0B40A48A7b84F2637baf9c5aEE0484d7). Every agent name resolves live on Sepolia; check one in the [ENS app](https://sepolia.app.ens.domains/).

---

<a id="uniswap"></a>
## 🦄 Uniswap v4 integration

| Piece | What it does | Code |
|---|---|---|
| **Four fee lanes** | `beforeSwap` sorts each swap into a lane and returns the fee with `OVERRIDE_FEE_FLAG` | [`OathHook.sol#L91-L125`](src/OathHook.sol#L91-L125) |
| **Front-run detection** | Same-block totals per direction, so a copier can't dodge the lane by splitting | [`OathHookLogic.sol#L63`](src/OathHookLogic.sol#L63) |
| **Signed slices** | A plan can be filled in slices signed with EIP-712 by the agent or an ENSIP-28 consented account | [`OathHook.sol#L227`](src/OathHook.sol#L227) · [`OathRouter`](src/OathRouter.sol) |
| **Window checkpoints** | A time-weighted pool price for the window average used at settlement | [`OathHook.sol#L181`](src/OathHook.sol#L181) |
| **Size cap** | Per-block liquidity readings cap plan size by tier | [`OathHookLogic.sol#L166`](src/OathHookLogic.sol#L166) |
| **Forfeits to LPs** | Forfeited bonds are donated to in-range LPs, also through `poke` | [`OathHook.sol#L168`](src/OathHook.sol#L168) · [`poke`](src/OathHook.sol#L155) |
| **Reactive LP** | Verifies the bonded announcement, then repositions before the window | [`ReactiveLiquidity.sol#L57`](src/ReactiveLiquidity.sol#L57) |
| **Settlement** | Checks the ENS plan, dMin and the bond, and settles against the outside reference and the window average | [check-in](src/OathBook.sol#L245) · [settle](src/OathBook.sol#L338) |

Hook: [`0xC603…00C0`](https://sepolia.etherscan.io/address/0xC603a57A47Ef1feE13570Ba2Ae56A706284E00C0#code) on PoolManager [`0xE03A…3543`](https://sepolia.etherscan.io/address/0xE03A1074c86CFeDd5C142C4F04F1a1536e203543). Developer feedback: [`FEEDBACK.md`](FEEDBACK.md).

---

<a id="evidence"></a>
## 🧾 Live on Sepolia: the evidence

| What to verify | Public evidence |
|---|---|
| A hosted DCA bot used Groq to draft a 10 oUSD plan, published it in ENS, and bonded it | [Bot run](https://github.com/jefrinmsa/oathbook/actions/runs/47589923030), [ENS publication](https://sepolia.etherscan.io/tx/0x77f072ecefd77185f002620fae5af04e5df96d962d2070dc8d7b4ff9af2b39fe), [bond](https://sepolia.etherscan.io/tx/0xfa65ff0378c8b91bac5653706b679dee14ecb3b566d7afb15bc130c3d33c93a4) |
| The treasury agent's Groq-drafted plan carries the model's reason on chain | [Plan transaction with the note](https://sepolia.etherscan.io/tx/0x6023c5c3440901b2df2d6d8b000411921a615fe6a4ea92269b198aaa51bd329f) |
| **Keeping your word lowers your fee:** a guest kept three 20 oUSD plans at 30 bps, reached T1, and the hook charged its fourth Oath-lane swap **15 bps** | [Round 3 settlement (tier becomes T1)](https://sepolia.etherscan.io/tx/0x66c553d5493332e4da04a76900ee63c5937af630f63ffc116147d3b02d00d978), [15 bps swap](https://sepolia.etherscan.io/tx/0xae102d33728b758268e5332848c3e4c66a6eb18d30f4071a32d52a9c82d346f1), [all four rounds](deployments/live-tier-proof.json) |
| **Cheaters, caught live** ([all seven scenes](deployments/live-scenes.json)): a limit 1% from Chainlink is refused, a copier pays the front-run lane, an agent trading against its plan pays the promise-breaker lane, a pushed pool still forfeits the bond, repeat breakers are pruned and a respawn starts locked | [LimitTooClose revert](https://sepolia.etherscan.io/tx/0x23a50ec6907f74d419b6ee94ce74d127cbd3242d3d6f543047f7bc369d0053e7), [copier 60 bps](https://sepolia.etherscan.io/tx/0xeeec3a1c8fce366f2eadc3c54d1806d8b5fb4ee7277268229a05b75c4981068c), [breaker 100 bps](https://sepolia.etherscan.io/tx/0x9d3be6fe4d54c8a1282fb31464f5a4e5b426177e477693d3771bca90fa4bdd91), [pushed pool forfeited](https://sepolia.etherscan.io/tx/0x690228efda68b167ec13eb4aeb90f7b1a509de625ceeea8d58a4be50c5511e04), [pruned](https://sepolia.etherscan.io/tx/0xe4a98fa8c57ba6245bc94ba0a5a762e6eb113a3e029bc1d3c6a417f6786688c1) |
| The LP bot prepared liquidity before a guest's window | [LP receipt](https://sepolia.etherscan.io/tx/0xee560327deeff74e61d8d17008f58ecc3339abc44415d654032ba1efe7824272) |
| A guest filled a 30 oUSD plan in two 15 oUSD swaps, and the keeper returned 1 oUSD | [First swap](https://sepolia.etherscan.io/tx/0x2229d5e3de5a97adbc975bc3929feb0a264ff929c4c969df5002f4902eebbf57), [second swap](https://sepolia.etherscan.io/tx/0x876365a4be8c7123a91273817397b807c12aebb8f9145cc4d99494cebe565be3), [refund](https://sepolia.etherscan.io/tx/0x6f8a8b0a712e952a36210c37e78fdd423da455e975c562099c029cb95b66e1dd) |
| The promise-breaker lane charged 1%, and a separate unexcused miss forfeited its bond | [Reverse swap](https://sepolia.etherscan.io/tx/0x108e9ee5108e6668206ba92fa9899a91d9a6f9bf7561fbcfcb223b7d9c9f8135), [forfeiture](https://sepolia.etherscan.io/tx/0xbfb0d190ad240e8bf5c3030180f3d4a4ebbb61d0742e6112ce8213b52d0f2305) |

The [verification report](docs/reports/2026-12-06-hosted-ai-wallet-verification.md) records which transactions came from the hosted AI bot and which from the guest wallet.

---

<a id="contracts"></a>
## 📜 Deployed contracts

All 13 live contracts are verified on Etherscan ([full list](deployments/etherscan-verification.json); `node --env-file=.env scripts/verify-etherscan.mjs` repeats the check). Full manifest: [`deployments/sepolia-live.json`](deployments/sepolia-live.json).

| Contract | Role | Address |
|---|---|---|
| **OathHook** | Uniswap v4 hook: four fee lanes, LP drip | [`0xC603a57A47Ef1feE13570Ba2Ae56A706284E00C0`](https://sepolia.etherscan.io/address/0xC603a57A47Ef1feE13570Ba2Ae56A706284E00C0#code) |
| **OathBook** | Check-in, bonds, settlement | [`0x13930b8D5879C9394D2ac689B1Dfa499936feE71`](https://sepolia.etherscan.io/address/0x13930b8D5879C9394D2ac689B1Dfa499936feE71#code) |
| **OathScore** | Outcomes, markout, tiers | [`0x05488C44b16443D2cA027418056912772d9C12D5`](https://sepolia.etherscan.io/address/0x05488C44b16443D2cA027418056912772d9C12D5#code) |
| **OathScoreSync** | Writes score, tier and markout to ENS | [`0x73304318d5edC3A36070DC0E17Acf55E61c672A0`](https://sepolia.etherscan.io/address/0x73304318d5edC3A36070DC0E17Acf55E61c672A0#code) |
| **OathFleet** | Subnames, plans, ENSIP records, prune | [`0x8Df3d4167e3Fa0837ca650Ec52D32a9606482A63`](https://sepolia.etherscan.io/address/0x8Df3d4167e3Fa0837ca650Ec52D32a9606482A63#code) |
| **OathRouter** | Bonded and signed slice swaps | [`0x67AD9951A822085d7aE440F6DdF7a9a78d24509E`](https://sepolia.etherscan.io/address/0x67AD9951A822085d7aE440F6DdF7a9a78d24509E#code) |
| **ChainlinkReferenceFeed** | Chainlink ETH/USD as the outside judge | [`0x6aB0143107C7F545DdC250A9598fCEF0c49a02C5`](https://sepolia.etherscan.io/address/0x6aB0143107C7F545DdC250A9598fCEF0c49a02C5#code) |
| **ReactiveLiquidity** | LP that moves in before announced windows | [`0x9D4cb15cFCE260a23C78bdD76381ba0276A6138e`](https://sepolia.etherscan.io/address/0x9D4cb15cFCE260a23C78bdD76381ba0276A6138e#code) |
| Libraries | `OathBookLogic`, `OathHookLogic`, `OathFleetLogic` | [list](deployments/etherscan-verification.json) |
| Test tokens | oUSD and oWETH from a public faucet | [oUSD](https://sepolia.etherscan.io/address/0xdb0cf5c5a71F1209b31401b38752c86d49B505d6) · [oWETH](https://sepolia.etherscan.io/address/0x432480C59643e2a72056049E2e628c6Cf7324393) |

---

<a id="results"></a>
## 📊 Measured results

Every number is labelled as controlled, fork drill or live. `npm run results` regenerates them into [docs/results.md](docs/results.md) and the site's [Results section](https://oathbook-judge-demo.vercel.app/evidence.html).

| Result | Number | Kind |
|---|---|---|
| Copier's profit when the announced trade moves the pool about 2% | **+138 → +108 bps** with the front-run lane | Controlled run |
| The same copier in a pool three times deeper | **+6 → −24 bps** (profit becomes a loss) | Controlled run |
| Oath-lane fee after three kept plans | **30 → 15 bps** | Live on Sepolia |
| Copier and breaker fees | **60 bps** and **100 bps** | Live on Sepolia |

Announcing pays for itself only above a break-even size, and never at T0. The [results page](docs/results.md) shows the break-even, honest cost, LP net and gas per lane.

---

<a id="security"></a>
## 🛡️ Security model

| Rule | Why |
|---|---|
| **The AI can only propose.** Code checks every draft against the owner's budget, the size cap and dMin. | A model can't spend more or trade riskier than the owner allows |
| **dMin plus a 2 bps check-in fee** | Closes the free option: a plan can't be a costless bet on the price |
| **The excuse uses Chainlink and the window average**, not only the pool price | Pushing the pool can't buy an excuse ([live proof](https://sepolia.etherscan.io/tx/0x690228efda68b167ec13eb4aeb90f7b1a509de625ceeea8d58a4be50c5511e04)) |
| **Front-run lane only on swaps that copy an announced trade**; arbitrage always pays the normal fee | Prices stay correctable |
| **Same-block totals** | Splitting a copy into small swaps doesn't escape the lane |
| **No price data after a bounded wait → neutral refund, no credit** | A dead feed can't be farmed for reputation |
| **Per-record ENS write roles; legacy roles revoked** | An agent can't overwrite another agent's plan or its own score |

Full threat model: [docs/05-threat-model.md](docs/05-threat-model.md). Invariants and their tests: [docs/invariants.md](docs/invariants.md).

---

<a id="run-it"></a>
## 🛠️ Run it yourself

Use Node.js 24 and npm. Clone with submodules so Foundry has all contract dependencies.

```sh
git clone --recurse-submodules https://github.com/jefrinmsa/oathbook.git
cd oathbook
npm ci
npm run test:js        # planner, agent and trade-window tests
npm test               # Foundry suite
npm run compare:lp     # paired LP comparison
```

The tests and comparison need no wallet key. See [reproduction commands and limits](docs/how-it-works.md#reproduce) for the Sepolia fork rehearsals and the difference between fork and live evidence.

**Size** (non-blank lines, 6 December): contracts 2,016 in `src/`; tests 2,431 (91 Foundry and 14 JS tests); bots and scripts 5,199; dashboard 3,368, excluding the vendored three.js; video tooling 1,144 (`video/`).

---

<a id="layout"></a>
## 🗂️ Repository layout

```text
oathbook/
├── src/                    Solidity: OathHook, OathBook, OathScore, OathScoreSync, OathFleet,
│                           OathRouter, ReactiveLiquidity, ChainlinkReferenceFeed, libraries
├── test/                   Foundry suites (lanes, check-in rules, score, fleet, invariants)
│                           and JS / headless-browser tests
├── scripts/
│   ├── agents/             planner.mjs: Groq / Gemini / Claude drafts + deterministic checks
│   ├── bots/               tick.mjs (keeper, arbitrage, reactive LP, agents), live proofs
│   └── *.mjs               deploy, drills, verification, results
├── dashboard/dist/         the static site: landing page with the 3D model, live market, evidence
├── deployments/            live addresses and every proof as JSON
├── docs/                   how it works, design, threat model, results, prototypes, reports
├── video/                  the demo video's 3D stage, renderer and mixer
└── .github/workflows/      the always-on bots
```

---

<a id="honest"></a>
## 🔍 What's real and what isn't

| Real, on Sepolia | Not real |
|---|---|
| Every contract, ENS name and record, swap, bond, settlement and forfeit linked above | Money: oUSD and oWETH are faucet test tokens |
| Chainlink ETH/USD as the reference in the live market | The scripted drills use a labelled, team-operated reference feed |
| The bots, running in GitHub Actions without anyone pressing settle | The front-run profit figures (138 → 108 bps) come from controlled runs, labelled Sim |
| AI drafts from Groq, with the reason stored in the plan's transaction | When the AI provider is down or a draft fails the checks, the rule-based fallback is used and labelled |

---

<a id="docs"></a>
## 📚 Docs, planning history, AI use and license

- **[How it works now](docs/how-it-works.md)**: the live system, addresses, rules, evidence and limits on one page
- [Design](docs/03-design.md), [technical spec](docs/04-technical-spec.md), [core specification](SPEC.md), [threat model](docs/05-threat-model.md), [invariants](docs/invariants.md)
- [Measured results](docs/results.md): front-runner profit, honest cost, LP net, break-even, gas per lane
- Prototypes: [1 checkpoint](docs/prototype-1.md) · [2 treasury agent](docs/prototype-2.md) · [3 missed-trade settlement](docs/prototype-3.md) · [4 LP comparison](docs/prototype-4.md) · [5 judge replay](docs/prototype-5.md) · [6 v2 protocol and cheater drill](docs/prototype-6.md) · [7 fleet, signed slices, ENS-priced pool](docs/prototype-7.md) · [8 live market](docs/prototype-8.md)
- [72-hour build plan](docs/06-build-plan.md), [setup and stack](docs/07-setup.md), [sponsor requirements](docs/02-prizes-and-rules.md), [submission checklist](docs/08-demo-and-submission.md)
- [Progress](PROGRESS.md), [AI usage](AI_USAGE.md), [Uniswap feedback](FEEDBACK.md), [agent guidance](AGENTS.md)

**Planning history.** The [planning disclosure](docs/planning/README.md) records the earlier design notes. The repository and all code were created after kickoff (first commit 4 Dec, 06:06 IST). The [v2 specification](docs/reference/SPEC_v2.md) and the v2.2 report in [docs/reports](docs/reports/) are design references.

**AI use.** Claude Code and Codex wrote much of the code under the team's direction; [`AI_USAGE.md`](AI_USAGE.md) records what each tool did and what the team checked. Every live transaction was signed by the team's own keys.

**License.** [MIT](LICENSE).

<div align="center">

**Oathbook** · Swear your trade. Keep your word.

</div>
