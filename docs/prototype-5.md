# Prototype 5 judge replay

## Rehearsal and dashboard

Build the contracts with `npm run build`. Start a fresh Sepolia Anvil fork with chain ID 11155111 on 127.0.0.1:8545, then run `npm run rehearse:p5`. The rehearsal deploys fresh contracts, runs both processes, waits for LP preparation before advancing the fork clock, and verifies the receipts. Its temporary replay stays separate from the dashboard's public evidence.

The dashboard is in `dashboard/dist`. Serve it over HTTP, for example with `python -m http.server 4185 --bind 127.0.0.1 --directory dashboard/dist`. Run `npm run test:dashboard` using Edge, or set `OATHBOOK_BROWSER` to a Chromium executable. The dashboard opens on a playable five-step walkthrough of the verified Prototype 5 trade. Judges can advance at their own pace and expand the transaction receipts for evidence. A separate panel reads Chainlink ETH/USD and ENS on Ethereum Sepolia. The LP comparison is labelled as a controlled experiment.

## Public setup and automated capture

1. Use the existing ENS owner and restricted agent, plus a dedicated funded LP signer. Keep signer credentials local.
2. Start `npm run wallet:sepolia`, then open `http://localhost:4179/?profile=p5` in the MetaMask browser. Enter the public LP owner address. Follow the account requested by each step. Download the deployment state on the last step. This profile keeps its own browser state and preserves the Prototype 1 run.
3. Run `node scripts/prepare-p5-operators.mjs <deployment-state.json>`. It checks the deployed contracts, seeded pool, balances and ENS address before generating the two local policies.
4. Start `npm run lp:sepolia -- <lp-policy.json> --broadcast` under the dedicated LP signer. Then start `npm run agent:sepolia -- <agent-policy.json> 10 9 --broadcast` under the delegated agent signer. They use their respective locally configured signer environments. Keep both logs. Allow at least the one-hour notice, plus the trade and settlement windows.
5. Fill a new receipt manifest based on `dashboard/prototype-1-receipts.json` with the upgraded addresses and public hashes. Add `lpContract` and `lp` for the verified preparation transaction. Run `node scripts/export-replay.mjs <manifest.json>` to replace the manual replay only after its evidence validates.
6. Verify the published site logged out, source and receipt links, live source timestamp, stale/RPC failure, and the labelled comparison. Finish sponsor documentation and feedback, and use the verified timeline in the narrated video.

## Checks recorded

The public stack is deployed and seeded. The [LP seed receipt](https://sepolia.etherscan.io/tx/0xd386516bee75488e94f64a082b104c1b6f31bedfa9d63827b2f16d8cfbe505a1) succeeded, and the policy generator verified the deployed contract links, active liquidity, ENS resolution and operator balances. The treasury publication gas simulation passed. The LP check found no eligible bonded plan for the new pool when run before the treasury starts.

On Windows, run `./scripts/start-p5-runner.ps1 -Role lp` in one PowerShell window. Once it prints that it is watching Sepolia, run `./scripts/start-p5-runner.ps1 -Role agent` in another. Each command prompts for its own testnet signer locally.

A fresh fork at block 12268319 ran the treasury and LP processes against the deployed ENS resolver and official PoolManager. The LP prepared before the window, the swap event charged 15 bps, and the receipt verifier matched the filled and refunded commitment. No fork transaction was published. Browser checks passed at 1440, 1024, 768 and 390 pixels for the manual replay, with real ENS/oracle reads and simulated stale/unavailable oracle responses. The public Sepolia trade completed with a pre-window LP reaction, a 15 bps swap and a full 1 test USD bond refund. After a network interruption, the treasury runner resumed the original commitment. The [public judge dashboard](https://oathbook-judge-demo.vercel.app/) passed logged-out browser checks at 1440, 1024, 768 and 390 pixels, including walkthrough controls, receipt links, and live ENS and oracle reads.

## Scope compared with the v2.2 report

The replay verifies one treasury agent, one reactive liquidity position, and one Uniswap v4 Sepolia pool. The trade uses test tokens. The displayed Chainlink ETH/USD observation is live. The settlement feed is a labelled scripted source, and the paired comparison uses controlled runs and modeled gas costs.

The v2.2 report also describes additional fee lanes, rolling markouts, fee tiers, fleet pruning, portable scores across pools, and per-lane gas measurements. Those remain design items outside this release. The public replay shows the completed trade and refund. The local settlement tests cover missed trades and missing reference data.

## Judge-triggered fork runs

Run `npm ci` and `npm run build`, then start `node scripts/judge-server.mjs`. Open http://127.0.0.1:4186/ and select Run demo trade. The server allows two active isolated forks and checks the successful or neutral refund outcome against their receipts. The public Sepolia replay remains the initial view.

For a container host that can run subprocesses, build with `docker build -f Dockerfile.judge -t oathbook-judge .` and run with `docker run --rm -p 4186:4186 oathbook-judge`. The server defaults to PublicNode Sepolia RPC. An operator can set `SEPOLIA_RPC_URL` to a different upstream. The service does not need public-chain signer credentials.
