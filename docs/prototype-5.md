# Prototype 5 judge replay

## Rehearsal and dashboard

Build the contracts with `npm run build`. Start a fresh Sepolia Anvil fork with chain ID 11155111 on 127.0.0.1:8545, then run `npm run rehearse:p5`. The rehearsal deploys fresh contracts, runs both processes, waits for LP preparation before advancing the fork clock, and verifies the receipts. Its temporary replay stays separate from the dashboard's public evidence.

The dashboard is in `dashboard/dist`. Serve it over HTTP, for example with `python -m http.server 4185 --bind 127.0.0.1 --directory dashboard/dist`. Run `npm run test:dashboard` using Edge, or set `OATHBOOK_BROWSER` to a Chromium executable. The dashboard initially shows the verified Prototype 1 trade, explicitly marked as manual. A separate panel reads Chainlink ETH/USD and ENS on Ethereum Sepolia. The LP comparison is labelled as a controlled experiment.

## Public setup and automated capture

1. Use the existing ENS owner and restricted agent, plus a dedicated funded LP signer. Keep signer credentials local.
2. Start `npm run wallet:sepolia`, then open `http://localhost:4179/?profile=p5` in the MetaMask browser. Enter the public LP owner address. Follow the account requested by each step. Capture the deployment addresses shown on the page. This profile keeps its own browser state and preserves the Prototype 1 run.
3. Use `npm run prepare:hook` with the new public deployment addresses to obtain or confirm the pool ID, or calculate it from the sorted tokens, fee flag 0x800000, tick spacing 60 and hook. Use that pool ID and the new addresses in both operator policies.
4. Start `npm run lp:sepolia -- <lp-policy.json> --broadcast` under the dedicated LP signer. Then start `npm run agent:sepolia -- <agent-policy.json> 10 9 --broadcast` under the delegated agent signer. They use their respective locally configured signer environments. Keep both logs. Allow at least the one-hour notice, plus the trade and settlement windows.
5. Fill a new receipt manifest based on `dashboard/prototype-1-receipts.json` with the upgraded addresses and public hashes. Add `lpContract` and `lp` for the verified preparation transaction. Run `node scripts/export-replay.mjs <manifest.json>` to replace the manual replay only after its evidence validates.
6. Verify the published site logged out, source and receipt links, live source timestamp, stale/RPC failure, and the labelled comparison. Finish sponsor documentation and feedback, and use the verified timeline in the narrated video.

## Checks recorded

A fresh fork at block 12268319 ran the treasury and LP processes against the deployed ENS resolver and official PoolManager. The LP prepared before the window, the swap event charged 15 bps, and the receipt verifier matched the filled and refunded commitment. No fork transaction was published. Browser checks passed at 1440, 1024, 768 and 390 pixels for the manual replay, with real ENS/oracle reads and simulated stale/unavailable oracle responses. The public automated trade and hosted judge release are pending.
