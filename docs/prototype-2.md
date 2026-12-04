# Prototype 2 treasury agent

The agent accepts an exact-input trade request, checks the owner policy, publishes a plan through ENS, approves and posts its bond, waits for the swap window, executes the trade, and settles after the window closes. One invocation handles the six steps without individual wallet confirmations.

## Run

1. Build with `npm run build`. Review `scripts/sepolia-policy.example.json` and copy it for your own settings. The policy pins the signer and pool and caps input, input plus the bond, and gas. It also sets the minimum output ratio. Use only a dedicated, funded Sepolia signer with the scoped ENS permission.
2. Run `npm run agent:sepolia -- scripts/sepolia-policy.example.json 10 9 --check` for a read-only policy and publication check.
3. To send transactions, configure `OATHBOOK_AGENT_PRIVATE_KEY` privately in the local process environment and replace `--check` with `--broadcast`. Keep the process running through settlement. The agent reports each submitted and confirmed hash. If it stops after posting a bond, use those hashes and the existing trade plan to recover before starting another run.

The policy is enforced by the agent process. The signer can bypass it by sending transactions outside that process. The on-chain book, hook, and ENS permission checks still apply. No live unattended transactions were broadcast in this checkpoint.

## Verification

- `node --test test/treasury-agent.test.mjs` covers the six-step order, the window waits, rejection before transaction preparation when the reserve exceeds the budget, and rejection before signing when fees exceed policy.
- The read-only Sepolia check passed for 10 test USD and rejected an 11 test USD request before sending funds.
- On a local Anvil fork created at Sepolia block 12267825, an impersonated agent ran all six steps without prompts. The deployed PoolManager charged 15 bps, the fill returned 9.692721785819946210 test WETH, and settlement refunded 1 test USD. Reads and permission checks used the deployed ENSv2 resolver. It rejected an unrelated account writing `oath.plan` and the delegated agent writing `oath.score`.

To reproduce the fork run, start Anvil on 127.0.0.1:8545 with a current Sepolia fork and chain ID 11155111. Set `SEPOLIA_RPC_URL=http://127.0.0.1:8545` and `OATHBOOK_FORK_TEST=true` in the test process, then run the broadcast command above. Fork mode uses local account impersonation and advances the fork clock. The runner permits this mode only on the loopback Anvil URL.
