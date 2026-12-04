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

The live checkpoint is verified below.

References: [ENS permissioned resolver](https://docs.ens.domains/ensv2/permissioned-resolver/), [ENS deployments](https://docs.ens.domains/learn/deployments/), [Uniswap v4 dynamic fees](https://developers.uniswap.org/docs/protocols/v4/concepts/dynamic-fees).

## Verify the Sepolia swap receipt

For the dynamic-fee pool with tick spacing 60, set the public deployment addresses in `OATH_BOOK`, `OATH_HOOK`, `OATH_ROUTER`, `OATH_TOKEN0`, and `OATH_TOKEN1` (currencies in pool order). Set `OATH_SWAP_TX` to the committed swap transaction hash and run `npm run verify:swap`. It verifies Sepolia chain ID, deployment wiring, the official PoolManager fee event, and the corresponding OathBook fill amounts. The official PoolManager address is listed in the [Uniswap v4 deployments](https://developers.uniswap.org/docs/protocols/v4/deployments).

## Prepare the hook and pool

1. Deploy the book with the test bond token, bond amount, notice period, dedicated ENS resolver, agent namehash, and DNS-encoded agent name. Deploy the router with the official Sepolia PoolManager and deploy the hook factory.
2. Set `OATH_FACTORY`, `OATH_BOOK`, `OATH_ROUTER`, `OATH_TOKEN0`, and `OATH_TOKEN1`; run `npm run prepare:hook` against the artifacts used for deployment. Keep the printed salt, expected hook address, pool key, and pool ID.
3. Call `factory.deploy(salt, manager, book, router)`. Confirm the deployed address matches the output, then have the book owner call `configureHook`. Initialize the dynamic-fee pool with the printed key and add liquidity before attempting a swap.
4. Use the pool ID in the plan and publish the exact string returned by `book.publishedPlan(plan)` to the agent's `oath.plan` record. Approve and post the bond before the trade window. During the window approve the input token to the router and call `swapCommitted`. After it closes call `settle` and check the refund balance.

## Replay against the official PoolManager on a fork

Set `OATHBOOK_SEPOLIA_FORK=true` and run `npm test -- --fork-url <Sepolia RPC> --fork-block-number 12266378`. All three tests passed against the official PoolManager on a fork at block 12266378. The fixture tokens, ENS resolver, and Oathbook contracts are created inside the fork. This verifies compatibility with the deployed PoolManager bytecode without broadcasting a swap.

## MetaMask deployment and trade

After the Solidity build, run `npm run wallet:sepolia` and open [the local signing page](http://localhost:4179) in the MetaMask browser. The current handoff targets the registered `oathbook-agents.eth` name and the project wallets on Ethereum Sepolia. The owner signs pool setup. The delegated agent signs publication, exact approvals, commitment, swap, and settlement. Check the displayed open and close times. Keep the transaction hashes for the checkpoint. A split deployment keeps individual transactions below the preflight gas ceiling.

The book uses the ENSv2 extended resolver interface with the DNS-encoded name because the live permissioned resolver rejects direct legacy calls. Set both `OATHBOOK_SEPOLIA_FORK=true` and `OATHBOOK_LIVE_ENS_FORK=true` to exercise the actual resolver and PoolManager together in a current Sepolia fork. No transactions are broadcast by the fork tests.


## Verified Sepolia checkpoint

- ENS name: oathbook-agents.eth. Resolver: 0xb86F09eb0B40A48A7b84F2637baf9c5aEE0484d7. The live agent simulation allowed the plan key and rejected the score key.
- [ENS plan publication](https://sepolia.etherscan.io/tx/0x3e5f12a42f8186c2b7d0a75543f62377041fca7f6322594780bb732565fae290) and [bond commitment](https://sepolia.etherscan.io/tx/0xe23e5105b76e42304af2ac5308015b9821746fd3b85096003ddb3a99ecc0f535).
- [Committed swap](https://sepolia.etherscan.io/tx/0x32f6c117737f8b01d664b1bc671796c6b47d528a7483ffb63fdea6a03c2705bd): PoolManager recorded a 15 bps fee. OathBook recorded 10 test USD in and 9.886285439882770536 test WETH out.
- [Settlement](https://sepolia.etherscan.io/tx/0x4ceb814ce395d0a322e0ba1c45c36da2bcac757a015d4885e8a3d33c2f72345b): the refund event and token transfer match the same commitment. The book reports filled and refunded, with 1 test USD returned to the agent.
