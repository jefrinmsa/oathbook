// Full Oathbook v2 drill: the honest agent and the four cheaters, an arbitrageur, LP payouts and the
// ENS score sync, against the official Sepolia PoolManager and the live ENSv2 resolver.
//
// Modes:
//   node scripts/drill-v2.mjs [out.json]                                  fresh deployment on a local fork
//   node scripts/drill-v2.mjs --live-fork deployments/sepolia-v2.json [out]  deployed contracts, local fork
//   node scripts/drill-v2.mjs --live deployments/sepolia-v2.json [out]       deployed contracts, real Sepolia
// Live mode signs with local testnet keys: OATHBOOK_OWNER_PRIVATE_KEY (feed publisher and token holder),
// OATHBOOK_AGENT_PRIVATE_KEY (ENS agent), OATHBOOK_MARKET_PRIVATE_KEY (copycat, accomplice and arbitrageur)
// and, optionally, OATHBOOK_LP_PRIVATE_KEY (reactive LP owner). Fork modes impersonate instead.
import { readFile, writeFile } from 'node:fs/promises';
import {
  concatHex, ContractFunctionRevertedError, createPublicClient, createWalletClient, encodeAbiParameters,
  encodeFunctionData, formatEther, getAddress, http, keccak256, parseAbi, parseAbiParameters, parseEventLogs, toHex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { namehash, packetToBytes } from 'viem/ens';
import { sepolia } from 'viem/chains';
import { linkedBytecode } from './link.mjs';

const args = process.argv.slice(2);
const mode = args[0] === '--live' ? 'live' : args[0] === '--live-fork' ? 'live-fork' : 'fork';
const deployment = mode === 'fork' ? null : JSON.parse(await readFile(args[1] ?? ''));
const outFile = (mode === 'fork' ? args[0] : args[2]) || 'dashboard/dist/drill.json';
const live = mode === 'live';
const rpc = live ? process.env.SEPOLIA_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com'
  : process.env.OATHBOOK_DRILL_RPC || 'http://127.0.0.1:8545';
if (!live && !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(rpc)) throw Error('Fork modes only run against a loopback Anvil fork.');
const transport = http(rpc, { timeout: 60_000, retryCount: 3 });
const client = createPublicClient({ chain: sepolia, transport, pollingInterval: live ? 4_000 : 200 });
if (!live) await client.request({ method: 'anvil_nodeInfo' });
if (await client.getChainId() !== sepolia.id) throw Error('Expected Ethereum Sepolia (chain ID 11155111).');

const E = 10n ** 18n;
const name = 'oathbook-agents.eth';
const dns = toHex(packetToBytes(name));
const agent = getAddress('0x598Cf78919B91D8A9A67E67206AC430769190EE9');
const owner = getAddress('0x571d2B2d3568B9D25c629c0C223a15fEC31b9756');
const manager = getAddress('0xE03A1074c86CFeDd5C142C4F04F1a1536e203543');
const universalResolverAddress = '0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe';
const MIN_SQRT = 4295128740n;
const MAX_SQRT = 1461446703485210103287273052203988822378723970341n;
const LANES = ['Normal', 'Oath', 'Promise-breaker', 'Front-run'];
const OUTCOMES = ['Pending', 'Kept', 'Excused', 'Forfeited', 'Neutral refund'];

const forkBlock = await client.getBlockNumber();
const resolverAddress = await client.getEnsResolver({ name, universalResolverAddress });
const ensAgent = await client.getEnsAddress({ name, universalResolverAddress });
if (getAddress(ensAgent) !== agent) throw Error(`${name} no longer resolves to the drill agent.`);

function signer(envName, impersonated) {
  if (!live) return createWalletClient({ account: impersonated, chain: sepolia, transport });
  const key = process.env[envName];
  if (!key) throw Error(`Set ${envName} in .env (see .env.example) to a testnet-only key.`);
  // MetaMask exports keys without 0x; accept that, and ignore stray spaces or quotes.
  const hex = key.trim().replace(/^['"]|['"]$/g, '').replace(/^0x/i, '');
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw Error(`${envName} in .env is not a private key: expected 64 hex characters, found ${hex.length} characters.`);
  }
  return createWalletClient({ account: privateKeyToAccount(`0x${hex}`), chain: sepolia, transport });
}
const lpOwner = deployment ? getAddress(deployment.lpOwner) : owner;
const market = live ? undefined : getAddress('0x00000000000000000000000000000000C0FFEE01');
if (!live) {
  for (const account of [owner, agent, market, lpOwner]) {
    await client.request({ method: 'anvil_impersonateAccount', params: [account] });
    await client.request({ method: 'anvil_setBalance', params: [account, '0x56BC75E2D63100000'] });
  }
}
const ownerW = signer('OATHBOOK_OWNER_PRIVATE_KEY', owner);
const agentW = signer('OATHBOOK_AGENT_PRIVATE_KEY', agent);
const copycatW = signer('OATHBOOK_MARKET_PRIVATE_KEY', market);
const arbW = copycatW;
const lpW = live ? (process.env.OATHBOOK_LP_PRIVATE_KEY ? signer('OATHBOOK_LP_PRIVATE_KEY') : null) : signer('', lpOwner);
if (getAddress(ownerW.account.address) !== owner) throw Error('OATHBOOK_OWNER_PRIVATE_KEY is not the owner wallet.');
if (getAddress(agentW.account.address) !== agent) throw Error('OATHBOOK_AGENT_PRIVATE_KEY is not the ENS agent wallet.');
if (lpW && getAddress(lpW.account.address) !== lpOwner) throw Error('OATHBOOK_LP_PRIVATE_KEY is not the LP owner wallet.');
const copycat = copycatW.account.address;
console.log(`Mode: ${mode}. Owner ${owner}, agent ${agent}, market ${copycat}${lpW ? `, LP ${lpOwner}` : ''}.`);

// The v2 contracts are pinned (deployments/artifacts-v2, built from src at 6c7ed40, matching the Sepolia
// bytecode), so later source changes in out/ cannot break this drill. Uniswap test routers come from out/.
const artifact = async (contract, file = contract) => JSON.parse(await readFile(new URL(`../deployments/artifacts-v2/${contract}.json`,
  import.meta.url)).catch(() => readFile(new URL(`../out/${file}.sol/${contract}.json`, import.meta.url))));
const [bookA, hookA, scoreA, feedA, routerA, factoryA, tokenA, lpA, swapA, liquidityA] = await Promise.all([
  artifact('OathBook'), artifact('OathHook'), artifact('OathScore'), artifact('ScriptedReferenceFeed'),
  artifact('OathRouter'), artifact('OathHookFactory'), artifact('PrototypeToken', 'PrototypeOneSetup'),
  artifact('ReactiveLiquidity'), artifact('PoolSwapTest'), artifact('PoolModifyLiquidityTest'),
]);
const resolverAbi = parseAbi([
  'function setText(bytes name,string key,string value)',
  'function grantSetterRoles(bytes setter,address account)',
]);
const swapEventAbi = parseAbi([
  'event Swap(bytes32 indexed id,address indexed sender,int128 amount0,int128 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick,uint24 fee)',
]);
const eventsAbi = [...bookA.abi, ...hookA.abi, ...scoreA.abi, ...feedA.abi, ...lpA.abi, ...swapEventAbi]
  .filter(item => item.type === 'event');
const shownEvents = new Set(['Committed', 'CheckedIn', 'Filled', 'Settled', 'Refunded', 'PayoutQueued', 'PoolObserved',
  'LaneCharged', 'PayoutDonated', 'OutcomeRecorded', 'MarkoutRecorded', 'TierChanged', 'ToxicFlow', 'SyncedToENS',
  'Prepared', 'Swap', 'QuotePublished']);

const jsonable = value => typeof value === 'bigint' ? value.toString() : Array.isArray(value) ? value.map(jsonable)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, jsonable(v)])) : value;

const steps = [];
/** Polls for a receipt directly; more dependable than block watching on a time-warped fork. */
async function confirm(hash) {
  const deadline = Date.now() + (live ? 15 * 60_000 : 120_000);
  for (;;) {
    const receipt = await client.getTransactionReceipt({ hash }).catch(() => null);
    if (receipt) return receipt;
    if (Date.now() > deadline) throw Error(`No receipt for ${hash}`);
    await new Promise(resolve => setTimeout(resolve, live ? 4_000 : 100));
  }
}
async function send(w, contract, functionName, args, meta = {}) {
  const hash = await w.writeContract({ address: contract.address, abi: contract.abi, functionName, args, gas: meta.gas });
  const receipt = await confirm(hash);
  const expected = meta.expectRevert ? 'reverted' : 'success';
  if (receipt.status !== expected) throw Error(`${meta.label || functionName}: expected ${expected}, got ${receipt.status} (${hash})`);
  const block = await client.getBlock({ blockNumber: receipt.blockNumber });
  const events = parseEventLogs({ abi: eventsAbi, logs: receipt.logs, strict: false })
    .filter(event => shownEvents.has(event.eventName))
    .map(event => ({ name: event.eventName, args: jsonable(event.args) }));
  const step = { scenario: meta.scenario, label: meta.label || functionName, actor: meta.actor, from: w.account.address,
    to: contract.address, call: functionName, hash, status: receipt.status, gasUsed: receipt.gasUsed.toString(),
    block: receipt.blockNumber.toString(), timestamp: Number(block.timestamp), events };
  if (meta.expectRevert) step.revert = meta.expectRevert;
  if (meta.record !== false) {
    steps.push(step);
    const lane = events.find(event => event.name === 'LaneCharged');
    console.log(`[${meta.scenario}] ${step.label}${meta.expectRevert ? ` -> reverted ${meta.expectRevert}` : ''}` +
      `${lane ? ` -> ${LANES[lane.args.lane]} lane, fee ${lane.args.fee}` : ''}  ${hash}`);
  }
  return { receipt, step };
}

/** Simulates to read the custom error, then mines the reverting transaction as on-chain evidence. */
async function sendExpectingRevert(w, contract, functionName, args, errorName, meta) {
  let reason;
  try {
    await client.simulateContract({ address: contract.address, abi: contract.abi, functionName, args, account: w.account.address });
  } catch (error) {
    reason = error.walk?.(cause => cause instanceof ContractFunctionRevertedError)?.data?.errorName;
  }
  if (reason !== errorName) throw Error(`${meta.label}: expected ${errorName}, simulation gave ${reason ?? 'success'}`);
  return send(w, contract, functionName, args, { ...meta, gas: 1_000_000n, expectRevert: errorName });
}

async function deploy(a, args, label, libraries = {}) {
  const hash = await ownerW.deployContract({ abi: a.abi, bytecode: linkedBytecode(a, libraries), args });
  const receipt = await confirm(hash);
  if (receipt.status !== 'success') throw Error(`Deploy failed: ${label}`);
  console.log(`deployed ${label} ${receipt.contractAddress}`);
  return { address: receipt.contractAddress, abi: a.abi };
}

const read = (contract, functionName, args = []) => client.readContract({ ...contract, functionName, args });
const latestTime = async () => (await client.getBlock()).timestamp;
async function setNextTime(timestamp) {
  await client.request({ method: 'evm_setNextBlockTimestamp', params: [Number(timestamp)] });
}
async function warpTo(timestamp) {
  await setNextTime(timestamp);
  await client.request({ method: 'evm_mine', params: [] });
}
/** Fork: jump to the time. Live: wait for a block at or after it, recording due markouts meanwhile. */
async function waitUntil(timestamp) {
  if (!live) {
    if ((await latestTime()) < timestamp) await warpTo(timestamp);
    return;
  }
  let announced = false;
  while ((await latestTime()) < timestamp) {
    if (!announced) console.log(`  waiting until ${new Date(Number(timestamp) * 1000).toISOString()}`);
    announced = true;
    await flushMarkouts(false);
    await new Promise(resolve => setTimeout(resolve, 6_000));
  }
}
function isqrt(value) {
  if (value < 2n) return value;
  let x = value, y = (x + 1n) / 2n;
  while (y < x) { x = y; y = (x + value / x) / 2n; }
  return x;
}
const sqrtFor = price1Per0 => isqrt(price1Per0 * 2n ** 192n / E);

// ------------------------------------------------------------------ deployment
let usd, weth, book, router, feed, score, hook, lp, swapRouter, key, poolId;
if (mode === 'fork') {
  usd = await deploy(tokenA, ['OathTestUSD', agent], 'OathTestUSD');
  weth = await deploy(tokenA, ['OathTestWETH', agent], 'OathTestWETH');
  const bookLogic = await deploy(await artifact('OathBookLogic'), [], 'OathBookLogic');
  book = await deploy(bookA, [usd.address, E, 3600n, resolverAddress, namehash(name), dns], 'OathBook',
    { OathBookLogic: bookLogic.address });
  router = await deploy(routerA, [manager], 'OathRouter');
  const factory = await deploy(factoryA, [], 'OathHookFactory');
  feed = await deploy(feedA, [owner], 'ScriptedReferenceFeed');
  score = await deploy(scoreA, [book.address, {
    t1Kept: 3, t2Kept: 10, t1Value: 5n * E, t2Value: 50n * E, maxMarkoutBps: 30,
    markoutDelay: 600n, markoutGrace: 900n, baseCap: 50n * E,
  }], 'OathScore');
  swapRouter = await deploy(swapA, [manager], 'PoolSwapTest');
  const liquidityRouter = await deploy(liquidityA, [manager], 'PoolModifyLiquidityTest');
  const setupMeta = { scenario: 'Setup', actor: 'Owner' };
  await send(ownerW, book, 'configureSettlement', [feed.address, owner, 900n], { ...setupMeta, label: 'Connect reference feed' });
  await send(ownerW, book, 'configureScore', [score.address], { ...setupMeta, label: 'Connect OathScore' });

  const initHash = keccak256(concatHex([hookA.bytecode.object,
    encodeAbiParameters(parseAbiParameters('address,address,address'), [manager, book.address, router.address])]));
  let hookAddress;
  for (let i = 0; i < 300_000 && !hookAddress; i++) {
    const salt = toHex(i, { size: 32 });
    const candidate = getAddress(`0x${keccak256(concatHex(['0xff', factory.address, salt, initHash])).slice(-40)}`);
    if ((BigInt(candidate) & 0x3fffn) !== 0xc0n) continue;
    await send(ownerW, factory, 'deploy', [salt, manager, book.address, router.address], { ...setupMeta, label: 'Deploy OathHook (CREATE2)' });
    hookAddress = candidate;
  }
  if (!hookAddress) throw Error('No hook salt found.');
  hook = { address: hookAddress, abi: hookA.abi };
  await send(ownerW, book, 'configureHook', [hook.address], { ...setupMeta, label: 'Connect hook' });

  const [currency0, currency1] = [usd.address, weth.address].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
  key = { currency0, currency1, fee: 0x800000, tickSpacing: 60, hooks: hook.address };
  poolId = keccak256(encodeAbiParameters(parseAbiParameters('address,address,uint24,int24,address'),
    [currency0, currency1, key.fee, key.tickSpacing, hook.address]));
  const managerC = { address: manager, abi: parseAbi(['function initialize((address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks) key,uint160 sqrtPriceX96) returns(int24)']) };
  await send(ownerW, managerC, 'initialize', [key, 1n << 96n], { ...setupMeta, label: 'Initialize dynamic-fee pool' });
  await send(ownerW, book, 'configurePool', [poolId, getAddress(currency0) === getAddress(usd.address)], { ...setupMeta, label: 'Register pool and bond side' });
  for (const token of [usd, weth]) {
    await send(ownerW, token, 'approve', [liquidityRouter.address, 2n ** 255n], { record: false });
  }
  await send(ownerW, liquidityRouter, 'modifyLiquidity', [key, { tickLower: -600, tickUpper: 600, liquidityDelta: 1000n * E, salt: toHex(0, { size: 32 }) }, '0x'],
    { ...setupMeta, label: 'Seed pool liquidity' });
  lp = await deploy(lpA, [manager, book.address, key], 'ReactiveLiquidity');
  for (const token of [usd, weth]) await send(ownerW, token, 'transfer', [lp.address, 50n * E], { record: false });
  await send(ownerW, lp, 'seed', [1000n * E], { ...setupMeta, label: 'Seed reactive LP' });
  for (const record of ['oath.score', 'oath.tier', 'oath.markout']) {
    const setter = encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: [dns, record, ''] });
    await send(ownerW, { address: resolverAddress, abi: resolverAbi }, 'grantSetterRoles', [setter, score.address],
      { ...setupMeta, label: `ENS: grant OathScore the ${record} record only` });
  }
} else {
  const at = (address, a) => ({ address: getAddress(address), abi: a.abi });
  usd = at(deployment.usd, tokenA);
  weth = at(deployment.weth, tokenA);
  book = at(deployment.book, bookA);
  router = at(deployment.router, routerA);
  feed = at(deployment.feed, feedA);
  score = at(deployment.score, scoreA);
  hook = at(deployment.hook, hookA);
  lp = at(deployment.lp, lpA);
  const [currency0, currency1] = [usd.address, weth.address].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
  key = { currency0, currency1, fee: 0x800000, tickSpacing: 60, hooks: hook.address };
  poolId = keccak256(encodeAbiParameters(parseAbiParameters('address,address,uint24,int24,address'),
    [currency0, currency1, key.fee, key.tickSpacing, hook.address]));
  for (const [contract, label] of [[book, 'book'], [hook, 'hook'], [score, 'score'], [feed, 'feed']]) {
    if (!(await client.getCode({ address: contract.address }))) throw Error(`No ${label} code at ${contract.address}.`);
  }
  if (getAddress(await read(book, 'hook')) !== hook.address || getAddress(await read(book, 'score')) !== score.address) {
    throw Error('The deployment file does not match the book on chain.');
  }
  swapRouter = await deploy(swapA, [manager], 'PoolSwapTest (market router for this run)');
}
const usdIs0 = getAddress(key.currency0) === getAddress(usd.address);
const planDir = usdIs0; // the treasury agent sells test USD for test WETH
const notice = await read(book, 'minimumNotice');
const MARKOUT_DELAY = (await read(score, 'params'))[5];
// Fork runs jump in time; live runs wait, so they use the book's notice with a margin and a short window.
const LEAD = live || mode === 'live-fork' ? notice + 150n : notice + 60n;
const WINDOW = live || mode === 'live-fork' ? 300n : 1800n;
// Market wallet: test tokens from the owner, and approvals. The agent approves the Oath router.
for (const token of [usd, weth]) {
  if (await read(token, 'balanceOf', [copycat]) < 300n * E) {
    await send(ownerW, token, 'transfer', [copycat, 300n * E], { record: false });
  }
  if (await read(token, 'allowance', [copycat, swapRouter.address]) < 2n ** 200n) {
    await send(copycatW, token, 'approve', [swapRouter.address, 2n ** 255n], { record: false });
  }
  if (await read(token, 'allowance', [agent, router.address]) < 2n ** 200n) {
    await send(agentW, token, 'approve', [router.address, 2n ** 255n], { record: false });
  }
}

// ------------------------------------------------------------------ helpers
const resolver = { address: resolverAddress, abi: resolverAbi };
let nonce = 1000n;
const pool1Per0 = () => read(hook, 'poolRate', [poolId, true]);
const planRate = r1 => (planDir ? r1 : E * E / r1);
const fromPlanRate = rate => (planDir ? rate : E * E / rate);

async function publishReference(r1, scenario, label = 'Publish outside reference price') {
  // Each quote needs its own time: on a fork move on a second; live, wait for a newer block if needed.
  let observedAt = (await latestTime()) + (live ? 0n : 1n);
  if (!live) await warpTo(observedAt);
  while (live && (await read(feed, 'latestObservedAt', [poolId, true])) >= observedAt) {
    await new Promise(resolve => setTimeout(resolve, 4_000));
    observedAt = await latestTime();
  }
  await send(ownerW, feed, 'publish', [poolId, true, observedAt, r1], { scenario, actor: 'Reference feed', label });
  await send(ownerW, feed, 'publish', [poolId, false, observedAt, E * E / r1], { record: false });
}
async function publishReferenceAt(r1, timestamp, scenario, label) {
  if (live) await waitUntil(timestamp);
  else if ((await latestTime()) < timestamp) await setNextTime(timestamp);
  await send(ownerW, feed, 'publish', [poolId, true, timestamp, r1], { scenario, actor: 'Reference feed', label });
  await send(ownerW, feed, 'publish', [poolId, false, timestamp, E * E / r1], { record: false });
}
async function publicSwap(w, actor, zeroForOne, amountIn, sqrtLimit, scenario, label) {
  return send(w, swapRouter, 'swap', [key, { zeroForOne, amountSpecified: -amountIn, sqrtPriceLimitX96: sqrtLimit },
    { takeClaims: false, settleUsingBurn: false }, '0x'], { scenario, actor, label });
}
async function announce(scenario, size, minRateBps = 9000n) {
  const r1 = await pool1Per0();
  await publishReference(r1, scenario);
  const start = await latestTime();
  const plan = { trader: agent, poolId, zeroForOne: planDir, input: size,
    minOutput: size * planRate(r1) / E * minRateBps / 10_000n,
    opensAt: start + LEAD, closesAt: start + LEAD + WINDOW, nonce: BigInt(Date.now()) * 1000n + ++nonce };
  const record = await read(book, 'publishedPlan', [plan]);
  await send(agentW, resolver, 'setText', [dns, 'oath.plan', record], { scenario, actor: 'Agent', label: 'Publish plan in ENS (oath.plan)' });
  return plan;
}
async function checkIn(plan, scenario) {
  const [bond, fee] = await read(book, 'checkInCost', [plan]);
  await send(agentW, usd, 'approve', [book.address, bond + fee], { record: false });
  await send(agentW, book, 'commit', [plan], { scenario, actor: 'Agent', label: `Check in: ${formatEther(bond)} USD bond, ${formatEther(fee)} USD fee` });
  return read(book, 'planId', [plan]);
}
// Markouts are measured at the fixed time tObs = window close + delay. Live runs record them while
// waiting for later windows; the reference quote must be published within the score's grace period.
const pendingMarkouts = [];
let flushing = false;
async function flushMarkouts(waitForAll) {
  if (flushing) return;
  flushing = true;
  try {
    pendingMarkouts.sort((a, b) => Number(a.observeAt - b.observeAt));
    while (pendingMarkouts.length) {
      const next = pendingMarkouts[0];
      if (!waitForAll && (await latestTime()) < next.observeAt) break;
      pendingMarkouts.shift();
      if (live) while ((await latestTime()) < next.observeAt) await new Promise(resolve => setTimeout(resolve, 6_000));
      const pending = await read(score, 'pendingMarkouts', [next.id]);
      const later = pending[5] * next.markoutVsFillBps / 10_000n;
      await publishReferenceAt(fromPlanRate(later), next.observeAt, next.scenario, 'Reference price at tObs (fixed markout time)');
      await send(arbW, score, 'recordMarkout', [next.id], { scenario: next.scenario, actor: 'Anyone', label: 'Record markout' });
    }
  } finally {
    flushing = false;
  }
}
async function settleAndMarkout(plan, id, scenario, markoutVsFillBps) {
  await waitUntil(plan.closesAt);
  await send(arbW, book, 'settle', [plan], { scenario, actor: 'Anyone', label: 'Settle' });
  pendingMarkouts.push({ id, scenario, markoutVsFillBps, observeAt: plan.closesAt + MARKOUT_DELAY });
  // A fork run measures each markout straight away; a live run records it while later windows run.
  await flushMarkouts(!live);
}
async function keptTrade(scenario, size, { markoutVsFillBps = 10_050n, lpReact = false, inWindow } = {}) {
  const plan = await announce(scenario, size);
  const id = await checkIn(plan, scenario);
  if (lpReact && lpW) await send(lpW, lp, 'react', [plan, 2000n * E], { scenario, actor: 'Reactive LP', label: 'LP reads ENS, checks the bond, prepares' });
  await waitUntil(plan.opensAt);
  await publishReference(await pool1Per0(), scenario);
  if (inWindow) await inWindow(plan);
  await send(agentW, router, 'swapCommitted', [key, plan, planDir ? MIN_SQRT : MAX_SQRT],
    { scenario, actor: 'Agent', label: 'Committed swap (Oath lane)' });
  await settleAndMarkout(plan, id, scenario, markoutVsFillBps);
  return id;
}
async function syncEns(scenario) {
  await flushMarkouts(true);
  await send(arbW, score, 'syncToENS', [agent], { scenario, actor: 'Anyone', label: 'syncToENS: write oath.score, oath.tier, oath.markout' });
  const records = {};
  for (const record of ['oath.score', 'oath.tier', 'oath.markout']) {
    records[record] = await client.getEnsText({ name, key: record, universalResolverAddress });
  }
  console.log(`[${scenario}] ENS now reads`, records);
  return records;
}

// ------------------------------------------------------------------ scenarios
const ensSnapshots = [];
const tiers = [];
const recordTier = async label => tiers.push({ after: label, tier: Number(await read(score, 'tier', [agent])),
  rollingMarkoutBps: Number(await read(score, 'rollingMarkout', [agent])) });

// 1. Honest agent: three kept trades (T0 on a fresh deployment), with the LP reacting to the first.
for (let i = 1; i <= 3; i++) {
  await keptTrade(`Honest trade ${i} (T${await read(score, 'tier', [agent])})`, 2n * E, { lpReact: i === 1 });
  await recordTier(`Honest trade ${i}`);
}
ensSnapshots.push({ after: 'Three kept trades', records: await syncEns('ENS score sync') });

// 2. Cheater 1, tight-limit ghost: a limit 0.2% from the reference is a free option.
{
  const scenario = 'Cheater 1: tight-limit ghost';
  const plan = await announce(scenario, 2n * E, 9_980n);
  const [bond, fee] = await read(book, 'checkInCost', [plan]);
  await send(agentW, usd, 'approve', [book.address, bond + fee], { record: false });
  await sendExpectingRevert(agentW, book, 'commit', [plan], 'LimitTooClose', { scenario, actor: 'Agent', label: 'Check in with a 0.2% limit' });
}

// 3. T1 honest trade, with a split copycat, a same-direction arbitrageur and a promise-breaking slice in its window.
await keptTrade(`Honest trade 4 (T${await read(score, 'tier', [agent])}) and market`, 4n * E, {
  inWindow: async plan => {
    const scenario = 'Cheater 4: split copycat';
    const slice = { zeroForOne: planDir, amountSpecified: -(6n * E / 10n), sqrtPriceLimitX96: planDir ? MIN_SQRT : MAX_SQRT };
    const hashes = [];
    if (!live) await client.request({ method: 'evm_setAutomine', params: [false] });
    // Live: both slices go out back to back with consecutive nonces so they normally share a block.
    const firstNonce = await client.getTransactionCount({ address: copycat, blockTag: 'pending' });
    for (let i = 0; i < 2; i++) {
      hashes.push(await copycatW.writeContract({ ...swapRouter, functionName: 'swap', gas: 600_000n,
        nonce: firstNonce + i, args: [key, slice, { takeClaims: false, settleUsingBurn: false }, '0x'] }));
    }
    if (!live) {
      await client.request({ method: 'evm_mine', params: [] });
      await client.request({ method: 'evm_setAutomine', params: [true] });
    }
    const blocks = [];
    for (const [i, hash] of hashes.entries()) {
      const receipt = await confirm(hash);
      const events = parseEventLogs({ abi: eventsAbi, logs: receipt.logs, strict: false })
        .filter(event => shownEvents.has(event.eventName)).map(event => ({ name: event.eventName, args: jsonable(event.args) }));
      const lane = events.find(event => event.name === 'LaneCharged');
      steps.push({ scenario, actor: 'Copycat', label: `Copy slice ${i + 1} of 2 (0.6 USD, same block)`, from: copycat,
        to: swapRouter.address, call: 'swap', hash, status: receipt.status, gasUsed: receipt.gasUsed.toString(),
        block: receipt.blockNumber.toString(), timestamp: Number((await client.getBlock({ blockNumber: receipt.blockNumber })).timestamp), events });
      console.log(`[${scenario}] slice ${i + 1} -> ${LANES[lane.args.lane]} lane, fee ${lane.args.fee}  ${hash}`);
      blocks.push(receipt.blockNumber);
    }
    if (blocks[0] !== blocks[1]) {
      // The slices landed in different blocks, so each was judged alone. Show the lane with one larger copy.
      console.log(`[${scenario}] slices landed in blocks ${blocks.join(' and ')}; sending one larger copy`);
      await publicSwap(copycatW, 'Copycat', planDir, 12n * E / 10n, planDir ? MIN_SQRT : MAX_SQRT, scenario,
        'Single 1.2 USD copy (over 25% of the remaining size)');
    }

    const arbScenario = 'Arbitrage toward the reference';
    const pool = await pool1Per0();
    // The outside price moves 2% in the plan's direction: selling USD now pushes the pool toward it.
    const target = planDir ? pool * 98n / 100n : pool * 102n / 100n;
    await publishReference(target, arbScenario, 'Outside price moves 2%');
    await publicSwap(arbW, 'Arbitrageur', planDir, 3n * E, sqrtFor(target), arbScenario,
      'Same-direction swap toward the reference (75% of remaining size)');

    await send(agentW, router, 'swapWithAnnouncement', [key, plan, !planDir, E / 2n, planDir ? MAX_SQRT : MIN_SQRT],
      { scenario: 'Promise-breaker', actor: 'Agent', label: 'Agent swaps against its own plan' });
  },
});
await recordTier('Honest trade 4');

// 4. Cheater 2, pool pusher: pushes the pool past its limit to fake an excuse. R does not move.
{
  const scenario = 'Cheater 2: pool pusher';
  const plan = await announce(scenario, 2n * E);
  const id = await checkIn(plan, scenario);
  await waitUntil(plan.opensAt);
  const fair = await pool1Per0();
  await publishReference(fair, scenario);
  const pushed = planDir ? fair * 85n / 100n : fair * 100n / 85n;
  await publicSwap(copycatW, 'Accomplice', planDir, 100n * E, sqrtFor(pushed), scenario, 'Accomplice pushes the pool 15% past the limit');
  await send(agentW, hook, 'observe', [plan], { scenario, actor: 'Agent', label: 'Agent records the pushed pool price' });
  await publishReferenceAt(fair, plan.closesAt, scenario, 'Reference price at window close (unchanged)');
  await send(arbW, book, 'settle', [plan], { scenario, actor: 'Anyone', label: 'Settle: bond forfeited' });
  await publicSwap(arbW, 'Arbitrageur', !planDir, 100n * E, sqrtFor(fair), scenario,
    'Arbitrage restores the pool; the forfeited bond is donated to in-range LPs');
  if (OUTCOMES[await read(book, 'outcomes', [id])] !== 'Forfeited') throw Error('Pool pusher was not forfeited.');
}
await recordTier('Pool pusher');

// 5. Cheater 3, informed agent: keeps its promise, but its fills beat the later price by 10%.
await keptTrade('Cheater 3: informed agent', 2n * E, { markoutVsFillBps: 9_000n });
await recordTier('Informed agent');
ensSnapshots.push({ after: 'Informed agent', records: await syncEns('ENS score sync') });

await flushMarkouts(true);

// ------------------------------------------------------------------ summary
const swaps = steps.filter(step => step.events.some(event => event.name === 'LaneCharged'));
const byLane = {};
for (const step of swaps) {
  const lane = LANES[step.events.find(event => event.name === 'LaneCharged').args.lane];
  const fee = Number(step.events.find(event => event.name === 'Swap')?.args.fee);
  byLane[lane] ??= { swaps: 0, totalGas: 0, fees: new Set() };
  byLane[lane].swaps += 1;
  byLane[lane].totalGas += Number(step.gasUsed);
  byLane[lane].fees.add(fee);
}
const laneTable = Object.entries(byLane).map(([lane, value]) => ({
  lane, swaps: value.swaps, averageGas: Math.round(value.totalGas / value.swaps),
  feeBps: [...value.fees].map(fee => fee / 100),
}));
const outcomes = steps.flatMap(step => step.events.filter(event => event.name === 'Settled')
  .map(event => ({ scenario: step.scenario, outcome: OUTCOMES[event.args.outcome], bond: formatEther(BigInt(event.args.bond)), hash: step.hash })));
const record = await read(score, 'records', [agent]);
const summary = {
  laneTable,
  outcomes,
  tiers,
  ensSnapshots,
  agentRecord: { kept: Number(record[0]), excused: Number(record[1]), forfeited: Number(record[2]), score: Number(record[4]),
    keptValueUsd: formatEther(record[5]) },
  payouts: { queuedUsd: formatEther(await read(book, 'totalPayoutsQueued')), donatedUsd: formatEther(await read(hook, 'totalDonated')) },
  finalPlanRecordMatches: (await client.getEnsText({ name, key: 'oath.plan', universalResolverAddress })) !== null,
};
const result = {
  title: live ? 'Oathbook v2 drill on Ethereum Sepolia' : 'Oathbook v2 drill on a Sepolia fork',
  network: live ? 'sepolia' : 'sepolia-fork', // 'sepolia' makes the dashboard link each step to Etherscan
  disclosure: live
    ? 'Live Ethereum Sepolia transactions against the official PoolManager and the ENSv2 resolver for oathbook-agents.eth, using test tokens. The reference price is a labelled scripted feed published by the team. One ENS identity plays each scripted role in turn, and one market wallet plays the copycat, accomplice and arbitrageur.'
    : 'Fork transactions against the official Sepolia PoolManager and the live ENSv2 resolver. Hashes exist only on the local fork, not on Etherscan. The reference price is a labelled scripted feed. One ENS identity plays each scripted role in turn.',
  forkBlock: forkBlock.toString(),
  startBlock: forkBlock.toString(),
  generatedAt: new Date().toISOString(),
  ens: { name, resolver: resolverAddress, agent },
  contracts: { book: book.address, hook: hook.address, score: score.address, feed: feed.address, router: router.address,
    poolManager: manager, usd: usd.address, weth: weth.address, lp: lp.address, poolId },
  summary,
  steps,
};
await writeFile(outFile, `${JSON.stringify(result, null, 2)}\n`);
console.log('\nLanes:'); console.table(laneTable);
console.log('Outcomes:'); console.table(outcomes.map(({ hash, ...rest }) => rest));
console.log('Tiers:'); console.table(tiers);
console.log('Agent record:', summary.agentRecord, 'Payouts:', summary.payouts);
console.log(`Wrote ${outFile} (${steps.length} steps)`);
