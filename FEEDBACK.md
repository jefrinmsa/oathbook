# Uniswap developer feedback

Oathbook uses a Uniswap v4 hook on Ethereum Sepolia to price swaps against an advance trade commitment and report the resulting fill to the bond book.

- [Fee selection and fill reporting](src/OathHook.sol#L91)
- [Committed swap routing](src/OathRouter.sol)
- [Deployed hook](https://sepolia.etherscan.io/address/0xC603a57A47Ef1feE13570Ba2Ae56A706284E00C0)
- [Live guest swap](https://sepolia.etherscan.io/tx/0x2229d5e3de5a97adbc975bc3929feb0a264ff929c4c969df5002f4902eebbf57)
- [Public walkthrough](https://oathbook-judge-demo.vercel.app/)

The current pool charged 30 bps on the linked 15 oUSD Oath fill. The contract suite checks tier fees, and the [live evidence](docs/reports/2026-12-06-hosted-ai-wallet-verification.md) links the partial fills, 100 bps reverse swaps, and keeper refund. Run the suite with `npm test`.

The deployment workflow had several separate operations to line up, including hook deployment with permission bits, pool key construction, initialization, and liquidity seeding before the swap. A single worked Sepolia example covering all four steps together, with a network-specific address table and expected receipts, would make it easier to diagnose a misconfigured hook or pool key.

Include this file's public GitHub URL in the [Uniswap Developer Feedback Form](https://developers.uniswap.org/hackathon-feedback).
