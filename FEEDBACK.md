# Uniswap developer feedback

Oathbook uses a Uniswap v4 hook on Ethereum Sepolia to price swaps against an advance trade commitment and report the resulting fill to the bond book.

- [Fee selection and fill reporting](src/OathHook.sol#L30)
- [Committed swap routing](src/OathRouter.sol)
- [Deployed hook](https://sepolia.etherscan.io/address/0x4326A0a3AfA47e1A94EC179F7dd2C3d31aB340c0)
- [Verified swap](https://sepolia.etherscan.io/tx/0xa160ad6e4bef52aea6725f309b565ed1a2b5f5bf22b8c60d11c57b03ad74cbeb)
- [Public walkthrough](https://oathbook-judge-demo.vercel.app/)

The pool reported a 15 bps fee on a committed swap of 10 test USD for 9.951876836595531206 test WETH. Run the local contract suite with `npm test` or verify the public sequence with `node scripts/export-replay.mjs dashboard/prototype-5-receipts.json`.

The deployment workflow had several separate operations to line up, including hook deployment with permission bits, pool key construction, initialization, and liquidity seeding before the swap. A single worked Sepolia example covering all four steps together, with a network-specific address table and expected receipts, would make it easier to diagnose a misconfigured hook or pool key.

Include this file's public GitHub URL in the [Uniswap Developer Feedback Form](https://developers.uniswap.org/hackathon-feedback).
