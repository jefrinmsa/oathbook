// Deploys Oathbook v3 (fleet, signed slices, ENS-priced second pool) and spawns the agent subnames.
//   node --env-file=.env scripts/deploy-v3.mjs --live [deployments/sepolia-v3.json]   real Sepolia (owner + agent keys)
//   node scripts/deploy-v3.mjs --fork [out.json]                                       loopback Anvil fork (impersonated)
// Progress is saved after every step; rerunning resumes. Generated fleet wallets go to fleet-wallets.local.json
// (git-ignored, testnet only).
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
  AGENT, CREATE2_DEPLOYER, E, MANAGER, OWNER, PARENT, UNIVERSAL_RESOLVER, artifact, confirm, connect, sendTx, serial,
  signer,
} from './v3-common.mjs';

const mode = process.argv[2] === '--live' ? 'live' : process.argv[2] === '--fork' ? 'fork' : null;
if (!mode) throw Error('Usage: deploy-v3.mjs --live|--fork [out.json]');
const outFile = process.argv[3] || (mode === 'live' ? 'deployments/sepolia-v3.json' : 'deployments/fork-v3.json');
const walletsFile = mode === 'live' ? 'fleet-wallets.local.json' : 'fleet-wallets.fork.local.json';
const ctx = await connect(mode);
const { client } = ctx;
const v2 = JSON.parse(await readFile('deployments/sepolia-v2.json'));
const state = existsSync(outFile) ? JSON.parse(await readFile(outFile)) : { network: mode === 'live' ? 'sepolia' : 'sepolia-fork' };
const save = () => writeFile(outFile, `${JSON.stringify(state, null, 2)}\n`);
const ownerW = await signer(ctx, { keyName: 'OATHBOOK_OWNER_PRIVATE_KEY', address: OWNER });
const agentW = await signer(ctx, { keyName: 'OATHBOOK_AGENT_PRIVATE_KEY', address: AGENT });

// Fleet wallets: generated once, testnet only, kept out of git.
const wallets = existsSync(walletsFile) ? JSON.parse(await readFile(walletsFile)) : {};
for (const role of ['payroll', 'dca', 'payroll2', 'consent']) wallets[role] ??= generatePrivateKey();
await writeFile(walletsFile, `${JSON.stringify(wallets, null, 2)}\n`);
const fleetAddress = role => privateKeyToAccount(wallets[role]).address;

const [bookA, hookA, scoreA, syncA, fleetA, feedA, routerA, swapA, liquidityA, tokenA, lpA] = await Promise.all([
  artifact('OathBook'), artifact('OathHook'), artifact('OathScore'), artifact('OathScoreSync'), artifact('OathFleet'),
  artifact('ScriptedReferenceFeed'), artifact('OathRouter'), artifact('PoolSwapTest'), artifact('PoolModifyLiquidityTest'),
  artifact('PrototypeToken', 'PrototypeOneSetup'), artifact('ReactiveLiquidity'),
]);
const resolverAbi = parseAbi([
  'function setText(bytes name,string key,string value)',
  'function grantSetterRoles(bytes setter,address account)',
  'function grantRootRoles(uint256 roleBitmap,address account)',
]);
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
async function deploy(name, a, args, libraries = {}) {
  return step(name, () => serial(ownerW, async () => {
    const hash = await ownerW.sendTransaction({ data: encodeDeployData({ abi: a.abi, bytecode: linkedBytecode(a, libraries), args }) });
    const receipt = await confirm(ctx, hash);
    if (receipt.status !== 'success' || !receipt.contractAddress) throw Error(`Deploy ${name} failed: ${hash}`);
    return getAddress(receipt.contractAddress);
  }));
}
const tx = (name, wallet, contract, fn, args) => step(name, async () => (await sendTx(ctx, wallet, contract, fn, args)).transactionHash);
const at = (address, a) => ({ address, abi: a.abi });

const resolverAddress = await client.getEnsResolver({ name: PARENT, universalResolverAddress: UNIVERSAL_RESOLVER });
const parentDns = toHex(packetToBytes(PARENT));
state.resolver = resolverAddress;
state.usd = getAddress(v2.usd);
state.weth = getAddress(v2.weth);
state.owner = OWNER;
state.agent = AGENT;
state.poolManager = MANAGER;
await save();

// ---------------------------------------------------------------- contracts
const bookLogic = await deploy('bookLogic', await artifact('OathBookLogic'), []);
const hookLogic = await deploy('hookLogic', await artifact('OathHookLogic'), []);
const fleetLogic = await deploy('fleetLogic', await artifact('OathFleetLogic'), []);
const book = await deploy('book', bookA, [state.usd, E, 120n, resolverAddress, namehash(PARENT), parentDns], { OathBookLogic: bookLogic });
const router = await deploy('router', routerA, [MANAGER]);
const feed = await deploy('feed', feedA, [OWNER]);
const score = await deploy('score', scoreA, [book, {
  t1Kept: 3, t2Kept: 10, t1Value: 5n * E, t2Value: 50n * E, maxMarkoutBps: 30,
  markoutDelay: 600n, markoutGrace: 900n, baseCap: 50n * E,
}]);
const sync = await deploy('sync', syncA, [score]);
const fleet = await deploy('fleet', fleetA, [resolverAddress, book, score, parentDns, namehash(PARENT)], { OathFleetLogic: fleetLogic });
const swapRouter = await deploy('swapRouter', swapA, [MANAGER]);
const liquidityRouter = await deploy('liquidityRouter', liquidityA, [MANAGER]);

// Hook through the standard CREATE2 deployer, at an address carrying the beforeSwap and afterSwap flags.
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

const [currency0, currency1] = [state.usd, state.weth].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
const keyA = { currency0, currency1, fee: 0x800000, tickSpacing: 60, hooks: hook };
const keyB = { ...keyA, tickSpacing: 10 };
const poolIdOf = key => keccak256(encodeAbiParameters(parseAbiParameters('address,address,uint24,int24,address'),
  [key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks]));
state.poolA = poolIdOf(keyA);
state.poolB = poolIdOf(keyB);
state.keyA = keyA;
state.keyB = keyB;
await save();

const bookC = at(book, bookA);
await tx('configureHook', ownerW, bookC, 'configureHook', [hook]);
await tx('configureSettlement', ownerW, bookC, 'configureSettlement', [feed, OWNER, 900n]);
await tx('configureScore', ownerW, bookC, 'configureScore', [score]);
await tx('configureRegistrar', ownerW, bookC, 'configureRegistrar', [fleet]);
await tx('configureFleet', ownerW, at(score, scoreA), 'configureFleet', [fleet]);

// ---------------------------------------------------------------- pools and liquidity
const managerC = { address: MANAGER, abi: parseAbi(['function initialize((address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks) key,uint160 sqrtPriceX96) returns(int24)']) };
const usdIs0 = getAddress(currency0) === state.usd;
for (const [label, key, poolId] of [['A', keyA, state.poolA], ['B', keyB, state.poolB]]) {
  await tx(`initializePool${label}`, ownerW, managerC, 'initialize', [key, 1n << 96n]);
  await tx(`registerPool${label}`, ownerW, bookC, 'configurePool', [poolId, usdIs0]);
}
await tx('ensPricingPoolB', ownerW, at(hook, hookA), 'configureEnsPricing', [state.poolB]);
for (const token of ['usd', 'weth']) {
  await tx(`approveLiquidity_${token}`, ownerW, at(state[token], tokenA), 'approve', [liquidityRouter, 2n ** 255n]);
}
for (const [label, key] of [['A', keyA], ['B', keyB]]) {
  await tx(`liquidity${label}`, ownerW, at(liquidityRouter, liquidityA), 'modifyLiquidity',
    [key, { tickLower: -600, tickUpper: 600, liquidityDelta: 1000n * E, salt: toHex(0, { size: 32 }) }, '0x']);
}

// ---------------------------------------------------------------- ENS permissions
// The resolver has no per-name scoping: the fleet gets text, address and data roles and enforces per-name rules
// itself; OathScoreSync gets only the four score records.
const resolverC = { address: resolverAddress, abi: resolverAbi };
await tx('ensFleetRoles', ownerW, resolverC, 'grantRootRoles', [ROLE_SET_ADDRESS | ROLE_SET_TEXT | ROLE_SET_DATA, fleet]);
for (const record of ['oath.score', 'oath.tier', 'oath.markout', 'oath.fleet']) {
  const setter = encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: [parentDns, record, ''] });
  await tx(`ensSync_${record}`, ownerW, resolverC, 'grantSetterRoles', [setter, sync]);
}

// ---------------------------------------------------------------- fleet wallets and subnames
for (const role of ['payroll', 'dca', 'payroll2', 'consent']) {
  const address = fleetAddress(role);
  state[`${role}Wallet`] = address;
  await step(`fund_${role}_eth`, () => serial(ownerW, async () => {
    const hash = await ownerW.sendTransaction({ to: address, value: 10n ** 16n });
    await confirm(ctx, hash);
    return hash;
  }));
  for (const token of ['usd', 'weth']) {
    await tx(`fund_${role}_${token}`, ownerW, at(state[token], tokenA), 'transfer', [address, 100n * E]);
  }
}
const fleetC = at(fleet, fleetA);
const spawn = (label, wallet, context) => tx(`spawn_${label}`, ownerW, fleetC, 'spawn', [label, wallet, context, '']);
await spawn('treasury', AGENT, '# Treasury agent\nRebalances the Oathbook test treasury. Announces every trade in oath.plan before it trades.');
await spawn('payroll', fleetAddress('payroll'), '# Payroll agent\nConverts incoming payroll into its preferred asset (ENSIP-31 payment-preference).');
await spawn('dca', fleetAddress('dca'), '# DCA agent\nBuys test WETH in small, regular, pre-announced amounts.');
state.nodes = Object.fromEntries(['treasury', 'payroll', 'dca', 'payroll2'].map(label => [label, namehash(`${label}.${PARENT}`)]));

// ENSIP-31: the payroll agent prefers test WETH on Sepolia (ERC-7930 token entry).
const payrollW = await signer(ctx, { key: wallets.payroll, keyName: 'payroll wallet' });
const preference = concatHex(['0x0001000003aa36a714', state.weth]);
await tx('paymentPreference', payrollW, fleetC, 'setPaymentPreference', [state.nodes.payroll, preference]);

// ENSIP-28: a second wallet the treasury agent trades from, with its EIP-712 consent.
const consentAccount = privateKeyToAccount(wallets.consent);
await step('consent', async () => {
  const { timestamp } = await client.getBlock();
  const expiresAt = timestamp + 180n * 86_400n;
  const signature = await consentAccount.signTypedData({
    domain: { name: 'ENS Name Owned Accounts', version: '1', chainId: 11155111 },
    types: { Consent: [
      { name: 'node', type: 'bytes32' }, { name: 'accountChainId', type: 'uint256' },
      { name: 'account', type: 'address' }, { name: 'expiresAt', type: 'uint256' },
    ] },
    primaryType: 'Consent',
    message: { node: state.nodes.treasury, accountChainId: 11155111n, account: consentAccount.address, expiresAt },
  });
  return (await sendTx(ctx, agentW, fleetC, 'addAccount', [state.nodes.treasury, consentAccount.address, expiresAt, signature])).transactionHash;
});

// Reactive LP for pool A, owned by the owner (the Prototype 5 LP wallet keeps its own v2 position).
const lp = await deploy('lp', lpA, [MANAGER, book, keyA]);
for (const token of ['usd', 'weth']) await tx(`fundLp_${token}`, ownerW, at(state[token], tokenA), 'transfer', [lp, 50n * E]);
await tx('seedLp', ownerW, at(lp, lpA), 'seed', [1000n * E]);

state.complete = true;
await save();
console.log(`Deployment complete: ${outFile}`);
