# Prototype 1 checkpoint

## Run locally

Install Node.js and run:

```sh
npm ci --ignore-scripts
npm run build
npm test
```

The first build may download Solidity 0.8.26. The npm runner uses the pinned native Foundry binary. Once the compiler is installed, run `npm test -- --offline` without network access.

The local tests deploy Uniswap v4 PoolManager, seed liquidity, and deploy the hook with CREATE2 and the required callback flags. From the same initial pool state, the PoolManager event records 30 basis points for an ordinary swap and 15 for an eligible bonded swap. The test also verifies better output at the lower fee, escrow and refund balances, early settlement rejection and double refund rejection.

The local ENS fixture checks that the agent can write the plan key, cannot write the score key, and cannot commit without a matching text record. It is a test double for the resolver, not evidence of a live ENSv2 deployment.

The local checkpoint uses one exact-input fill, a fixed prototype bond and full successful-fill refund. Missing-price settlement, forfeiture and pricing history are later checkpoints. The local ERC-20 fixtures use 18 decimals for both assets.

## Verify Sepolia ENS

Set `SEPOLIA_RPC_URL`, `ENS_AGENT_NAME` and `ENS_AGENT_ADDRESS` in the local shell and run `npm run verify:ens`. Use a registered Sepolia agent name pointing to a dedicated ENSv2 permissioned resolver. Set the ETH address record to the agent, publish an `oath.plan` record, and grant only that text key to the agent with `grantSetterRoles`.

The script checks Universal Resolver results against the resolver calls used by the book, and simulates an allowed plan write and a rejected score write. No private key is needed for this read-only check. For actual write receipts, the resolver owner and agent must sign using their own wallet. Use a dedicated resolver instance because a grant for a text key applies to the names that resolver serves.

Live Sepolia ENS verification and a Sepolia fee-override transaction remain outstanding. Record the name, resolver address, and transaction links here when verified. Do not mark Prototype 1 complete or begin Prototype 2 until the agreed gate is satisfied.

References: [ENS permissioned resolver](https://docs.ens.domains/ensv2/permissioned-resolver/), [ENS deployments](https://docs.ens.domains/learn/deployments/), [Uniswap v4 dynamic fees](https://developers.uniswap.org/docs/protocols/v4/concepts/dynamic-fees).
