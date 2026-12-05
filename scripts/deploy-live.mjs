// Deploys the always-on Oathbook (no scripted parts) and its bot wallets.
//   node --env-file=.env scripts/deploy-live.mjs --live [deployments/sepolia-live.json]   real Sepolia (owner key only)
//   node scripts/deploy-live.mjs --fork [out.json]                                       loopback Anvil fork (impersonated)
// Differences from deploy-v3 (the scripted drill deployment):
// - the reference price R is Chainlink ETH/USD on Sepolia, read by ChainlinkReferenceFeed;
// - fresh faucet tokens (oUSD, oWETH) anyone can claim, and pools that start at the Chainlink price;
// - every actor has its own generated wallet (treasury, payroll, dca, consent, keeper, arb, lp), kept in
//   bot-wallets.local.json (git-ignored, testnet only) and run by .github/workflows/bots.yml;
// - anyone can join as guest-*.oathbook-agents.eth (OathFleet.join) and claim faucet tokens: the sandbox page
//   needs no server or key.
// Progress is saved after every step; rerunning resumes.
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import {
  concatHex, encodeAbiParameters, encodeDeployData, encodeFunctionData, getAddress, keccak256, parseAbi,
  parseAbiParameters, toHex,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { namehash, packetToBytes } from 'viem/ens';
import { linkedBytecode } from './link.mjs';
import {
  CREATE2_DEPLOYER, E, MANAGER, OWNER, PARENT, UNIVERSAL_RESOLVER, artifact, confirm, connect, sendTx, serial, signer,
} from './v3-common.mjs';
import { ROLES } from './agents/planner.mjs';
import { AGGREGATOR, BOT_ROLES, isqrt, tickAt } from './bots/common.mjs';

const mode = process.argv[2] === '--live' ? 'live' : process.argv[2] === '--fork' ? 'fork' : null;
if (!mode) throw Error('Usage: deploy-live.mjs --live|--fork [out.json]');
const outFile = process.argv[3] || (mode === 'live' ? 'deployments/sepolia-live.json' : 'deployments/fork-live.json');
const walletsFile = mode === 'live' ? 'bot-wallets.local.json' : 'bot-wallets.fork.local.json';
const ctx = await connect(mode);
const { client } = ctx;
const aggregator = getAddress(process.env.OATHBOOK_AGGREGATOR || AGGREGATOR);
const state = existsSync(outFile) ? JSON.parse(await readFile(outFile)) : { network: mode === 'live' ? 'sepolia' : 'sepolia-fork' };
const save = () => writeFile(outFile, `${JSON.stringify(state, null, 2)}\n`);
const ownerW = await signer(ctx, { keyName: 'OATHBOOK_OWNER_PRIVATE_KEY', address: OWNER });

const wallets = existsSync(walletsFile) ? JSON.parse(await readFile(walletsFile)) : {};
for (const role of BOT_ROLES) wallets[role] ??= generatePrivateKey();
await writeFile(walletsFile, `${JSON.stringify(wallets, null, 2)}\n`);
const addressOf = role => privateKeyToAccount(wallets[role]).address;
const botSigner = role => signer(ctx, { key: wallets[role], keyName: `${role} wallet` });

const [bookA, hookA, scoreA, syncA, fleetA, feedA, routerA, liquidityA, swapA, tokenA, lpA] = await Promise.all([
  artifact('OathBook'), artifact('OathHook'), artifact('OathScore'), artifact('OathScoreSync'), artifact('OathFleet'),
  artifact('ChainlinkReferenceFeed'), artifact('OathRouter'), artifact('PoolModifyLiquidityTest'), artifact('PoolSwapTest'),
  artifact('FaucetToken'), artifact('ReactiveLiquidity'),
]);
const resolverAbi = parseAbi([
  'function grantSetterRoles(bytes setter,address account)',
  'function grantRootRoles(uint256 roleBitmap,address account)',
  'function setText(bytes name,string key,string value)',
]);
const aggregatorAbi = parseAbi(['function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)']);
const ROLE_SET_ADDRESS = 1n;
const ROLE_SET_TEXT = 1n << 4n;
const ROLE_SET_DATA = 1n << 24n;

async function step(name, run) {
  if (state[name] !== undefined) return state[name];
  const value = await run();
  state[name] = value;
  await save();
  console.log(`${name}: ${value}`);
  return value;
}
async function deployFrom(wallet, name, a, args, libraries = {}) {
  return step(name, () => serial(wallet, async () => {
    const hash = await wallet.sendTransaction({ data: encodeDeployData({ abi: a.abi, bytecode: linkedBytecode(a, libraries), args }) });
    const receipt = await confirm(ctx, hash);
    if (receipt.status !== 'success' || !receipt.contractAddress) throw Error(`Deploy ${name} failed: ${hash}`);
    return getAddress(receipt.contractAddress);
  }));
}
const deploy = (name, a, args, libraries) => deployFrom(ownerW, name, a, args, libraries);
const tx = (name, wallet, contract, fn, args) => step(name, async () => (await sendTx(ctx, wallet, contract, fn, args)).transactionHash);
const at = (address, a) => ({ address, abi: a.abi });

const resolverAddress = await client.getEnsResolver({ name: PARENT, universalResolverAddress: UNIVERSAL_RESOLVER });
const parentDns = toHex(packetToBytes(PARENT));
Object.assign(state, { resolver: resolverAddress, owner: OWNER, poolManager: MANAGER, aggregator });
for (const role of BOT_ROLES) state[`${role}Wallet`] = addressOf(role);
state.deployBlock ??= Number(await client.getBlockNumber());
await save();

// ---------------------------------------------------------------- contracts
const usd = await deploy('usd', tokenA, ['Oath Test USD', 'oUSD', 2000n * E]);
const weth = await deploy('weth', tokenA, ['Oath Test WETH', 'oWETH', E]);
const bookLogic = await deploy('bookLogic', await artifact('OathBookLogic'), []);
const hookLogic = await deploy('hookLogic', await artifact('OathHookLogic'), []);
const fleetLogic = await deploy('fleetLogic', await artifact('OathFleetLogic'), []);
const book = await deploy('book', bookA, [usd, E, 120n, resolverAddress, namehash(PARENT), parentDns], { OathBookLogic: bookLogic });
const router = await deploy('router', routerA, [MANAGER]);
const feed = await deploy('feed', feedA, [OWNER]);
// Chainlink ETH/USD on Sepolia updates about hourly, so the window-close and markout prices can arrive up to an
// hour after the time they describe: both graces are two hours.
const score = await deploy('score', scoreA, [book, {
  t1Kept: 3, t2Kept: 10, t1Value: 50n * E, t2Value: 500n * E, maxMarkoutBps: 30,
  markoutDelay: 600n, markoutGrace: 7200n, baseCap: 100n * E,
}]);
const sync = await deploy('sync', syncA, [score]);
const fleet = await deploy('fleet', fleetA, [resolverAddress, book, score, parentDns, namehash(PARENT)], { OathFleetLogic: fleetLogic });
const liquidityRouter = await deploy('liquidityRouter', liquidityA, [MANAGER]);
const swapRouter = await deploy('swapRouter', swapA, [MANAGER]); // ordinary (unbonded) swaps: arbitrage, judges

const hook = await step('hook', async () => {
  const initCode = concatHex([linkedBytecode(hookA, { OathHookLogic: hookLogic }),
    encodeAbiParameters(parseAbiParameters('address,address,address'), [MANAGER, book, router])]);
  const initHash = keccak256(initCode);
  for (let i = 0; i < 1_000_000; i++) {
    const salt = toHex(i, { size: 32 });
    const candidate = getAddress(`0x${keccak256(concatHex(['0xff', CREATE2_DEPLOYER, salt, initHash])).slice(-40)}`);
    if ((BigInt(candidate) & 0x3fffn) !== 0xc0n) continue;
    await serial(ownerW, async () => {
      const hash = await ownerW.sendTransaction({ to: CREATE2_DEPLOYER, data: concatHex([salt, initCode]) });
      const receipt = await confirm(ctx, hash);
      if (receipt.status !== 'success') throw Error(`Hook deploy failed: ${hash}`);
    });
    if (!(await client.getCode({ address: candidate }))) throw Error('Hook code missing after CREATE2 deploy.');
    return candidate;
  }
  throw Error('No hook salt found.');
});

const [currency0, currency1] = [usd, weth].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
const wethIs0 = getAddress(currency0) === getAddress(weth);
const keyA = { currency0, currency1, fee: 0x800000, tickSpacing: 60, hooks: hook };
const keyB = { ...keyA, tickSpacing: 10 };
const poolIdOf = key => keccak256(encodeAbiParameters(parseAbiParameters('address,address,uint24,int24,address'),
  [key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks]));
Object.assign(state, { usd, weth, poolA: poolIdOf(keyA), poolB: poolIdOf(keyB), keyA, keyB, wethIs0 });
await save();

const bookC = at(book, bookA);
await tx('configureHook', ownerW, bookC, 'configureHook', [hook]);
await tx('configureSettlement', ownerW, bookC, 'configureSettlement', [feed, OWNER, 7200n]);
await tx('configureScore', ownerW, bookC, 'configureScore', [score]);
await tx('configureRegistrar', ownerW, bookC, 'configureRegistrar', [fleet]);
await tx('configureFleet', ownerW, at(score, scoreA), 'configureFleet', [fleet]);

// ---------------------------------------------------------------- pools at the Chainlink price
const [, answer] = await client.readContract({ address: aggregator, abi: aggregatorAbi, functionName: 'latestRoundData' });
// Both tokens have 18 decimals; Chainlink ETH/USD has 8. price1Per0 = USD per WETH when WETH is token0.
const sqrtPriceX96 = wethIs0 ? isqrt(answer * 2n ** 192n / 10n ** 8n) : isqrt(10n ** 8n * 2n ** 192n / answer);
state.initialPrice = { ethUsd: Number(answer) / 1e8, sqrtPriceX96: sqrtPriceX96.toString() };
const managerC = { address: MANAGER, abi: parseAbi(['function initialize((address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks) key,uint160 sqrtPriceX96) returns(int24)']) };
const usdIs0 = !wethIs0;
for (const [label, key, poolId] of [['A', keyA, state.poolA], ['B', keyB, state.poolB]]) {
  await tx(`initializePool${label}`, ownerW, managerC, 'initialize', [key, sqrtPriceX96]);
  await tx(`registerPool${label}`, ownerW, bookC, 'configurePool', [poolId, usdIs0]);
  await tx(`feedPool${label}`, ownerW, at(feed, feedA), 'configurePool', [poolId, aggregator, wethIs0, 18, 18]);
}
await tx('ensPricingPoolB', ownerW, at(hook, hookA), 'configureEnsPricing', [state.poolB]);

// Liquidity from half to double the starting price (about +-6,930 ticks), so real ETH moves stay in range.
await tx('mintLiquidity_usd', ownerW, at(usd, tokenA), 'mint', [OWNER, 5_000_000n * E]);
await tx('mintLiquidity_weth', ownerW, at(weth, tokenA), 'mint', [OWNER, 5_000n * E]);
for (const token of ['usd', 'weth']) {
  await tx(`approveLiquidity_${token}`, ownerW, at(state[token], tokenA), 'approve', [liquidityRouter, 2n ** 255n]);
}
const tick = tickAt(sqrtPriceX96);
for (const [label, key] of [['A', keyA], ['B', keyB]]) {
  const spacing = key.tickSpacing;
  const centre = Math.floor(tick / spacing) * spacing;
  const span = Math.floor(6930 / spacing) * spacing;
  await tx(`liquidity${label}`, ownerW, at(liquidityRouter, liquidityA), 'modifyLiquidity',
    [key, { tickLower: centre - span, tickUpper: centre + span, liquidityDelta: 20_000n * E, salt: toHex(0, { size: 32 }) }, '0x']);
}

// ---------------------------------------------------------------- ENS permissions
const resolverC = { address: resolverAddress, abi: resolverAbi };
await tx('ensFleetRoles', ownerW, resolverC, 'grantRootRoles', [ROLE_SET_ADDRESS | ROLE_SET_TEXT | ROLE_SET_DATA, fleet]);
for (const record of ['oath.score', 'oath.tier', 'oath.markout', 'oath.fleet']) {
  const setter = encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: [parentDns, record, ''] });
  await tx(`ensSync_${record}`, ownerW, resolverC, 'grantSetterRoles', [setter, sync]);
}

// ---------------------------------------------------------------- bot wallets: gas and tokens
for (const role of BOT_ROLES) {
  await step(`fund_${role}_eth`, () => serial(ownerW, async () => {
    const hash = await ownerW.sendTransaction({ to: addressOf(role), value: 2n * 10n ** 16n });
    await confirm(ctx, hash);
    return hash;
  }));
}
for (const role of ['treasury', 'payroll', 'dca', 'consent', 'arb', 'lp']) {
  await tx(`fund_${role}_usd`, ownerW, at(usd, tokenA), 'mint', [addressOf(role), 50_000n * E]);
  await tx(`fund_${role}_weth`, ownerW, at(weth, tokenA), 'mint', [addressOf(role), 30n * E]);
}

// ---------------------------------------------------------------- fleet
const fleetC = at(fleet, fleetA);
state.nodes = {};
for (const role of ['treasury', 'payroll', 'dca']) {
  await tx(`spawn_${role}`, ownerW, fleetC, 'spawn', [role, addressOf(role), ROLES[role].context, '']);
  state.nodes[role] = namehash(`${role}.${PARENT}`);
}
await save();

// ENSIP-31: the payroll agent prefers oWETH on Sepolia (ERC-7930 token entry).
await tx('paymentPreference', await botSigner('payroll'), fleetC, 'setPaymentPreference',
  [state.nodes.payroll, concatHex(['0x0001000003aa36a714', weth])]);

// ENSIP-28: a second wallet the treasury agent trades from with signed slices, with its EIP-712 consent.
const consentAccount = privateKeyToAccount(wallets.consent);
await step('consent', async () => {
  const { timestamp } = await client.getBlock();
  const expiresAt = timestamp + 365n * 86_400n;
  const signature = await consentAccount.signTypedData({
    domain: { name: 'ENS Name Owned Accounts', version: '1', chainId: 11155111 },
    types: { Consent: [
      { name: 'node', type: 'bytes32' }, { name: 'accountChainId', type: 'uint256' },
      { name: 'account', type: 'address' }, { name: 'expiresAt', type: 'uint256' },
    ] },
    primaryType: 'Consent',
    message: { node: state.nodes.treasury, accountChainId: 11155111n, account: consentAccount.address, expiresAt },
  });
  return (await sendTx(ctx, await botSigner('treasury'), fleetC, 'addAccount',
    [state.nodes.treasury, consentAccount.address, expiresAt, signature])).transactionHash;
});

// Reactive LP on pool A, owned and run by the LP bot's own wallet.
const lpW = await botSigner('lp');
const lp = await deployFrom(lpW, 'lp', lpA, [MANAGER, book, keyA]);
for (const token of ['usd', 'weth']) await tx(`fundLp_${token}`, lpW, at(state[token], tokenA), 'transfer', [lp, token === 'usd' ? 40_000n * E : 25n * E]);
await tx('seedLp', lpW, at(lp, lpA), 'seed', [100n * E]);

// The ABIs the bots and the sandbox use, pinned to what was deployed.
const abiOnly = a => a.abi;
await writeFile(mode === 'live' ? 'deployments/abi-live.json' : 'deployments/abi-fork-live.json', `${JSON.stringify({
  book: abiOnly(bookA), hook: abiOnly(hookA), score: abiOnly(scoreA), sync: abiOnly(syncA), fleet: abiOnly(fleetA),
  feed: abiOnly(feedA), router: abiOnly(routerA), swapRouter: abiOnly(swapA), lp: abiOnly(lpA), token: abiOnly(tokenA),
})}
`);

// Public addresses for the dashboard's live page (dashboard/dist/try.html).
const dashboardFile = mode === 'live' ? 'dashboard/dist/live.json' : process.env.OATHBOOK_WRITE_DASHBOARD;
if (dashboardFile) {
  const agents = Object.fromEntries(['treasury', 'payroll', 'dca'].map(role => [role, {
    name: `${role}.${PARENT}`, node: state.nodes[role], dns: toHex(packetToBytes(`${role}.${PARENT}`)), wallet: addressOf(role) }]));
  await writeFile(dashboardFile, `${JSON.stringify({
    network: state.network, book, hook, score, sync, fleet, feed, router, usd, weth, aggregator, poolA: state.poolA,
    poolB: state.poolB, keyA, keyB, wethIs0, parent: PARENT, parentNode: namehash(PARENT), parentDns, resolver: resolverAddress,
    deployBlock: state.deployBlock, notice: 120, agents, lp,
    bots: Object.fromEntries(['keeper', 'arb', 'lp', 'consent'].map(role => [role, addressOf(role)])),
  }, null, 2)}
`);
}

state.complete = true;
await save();
console.log(`Deployment complete: ${outFile}. Bot wallets: ${walletsFile} (git-ignored).`);
