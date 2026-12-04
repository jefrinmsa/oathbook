// Oathbook v3 drill: the agent fleet on ENS, signed slices from a consented account, the ENS-priced second pool,
// prune and respawn lock, the four lanes, LP payouts and the ENS score and fleet roll-up.
//   node --env-file=.env scripts/drill-v3.mjs --live deployments/sepolia-v3.json [out]   real Sepolia
//   node scripts/drill-v3.mjs --fork deployments/fork-v3.json [out]                        loopback Anvil fork
// Live mode signs with OATHBOOK_OWNER_PRIVATE_KEY, OATHBOOK_AGENT_PRIVATE_KEY and OATHBOOK_MARKET_PRIVATE_KEY, plus
// the generated fleet wallets in fleet-wallets.local.json.
import { readFile, writeFile } from 'node:fs/promises';
import { formatEther, getAddress, parseAbi } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { draftPlan } from './agents/planner.mjs';
import {
  AGENT, E, MAX_SQRT, MIN_SQRT, OWNER, PARENT, UNIVERSAL_RESOLVER, artifact, confirm, connect, decodeEvents, sendTx,
  serial, signer,
} from './v3-common.mjs';

const mode = process.argv[2] === '--live' ? 'live' : process.argv[2] === '--fork' ? 'fork' : null;
if (!mode || !process.argv[3]) throw Error('Usage: drill-v3.mjs --live|--fork <deployment.json> [out.json]');
const d = JSON.parse(await readFile(process.argv[3]));
const outFile = process.argv[4] || 'dashboard/dist/drill.json';
const ctx = await connect(mode);
const { client, live } = ctx;
const wallets = JSON.parse(await readFile(live ? 'fleet-wallets.local.json' : 'fleet-wallets.fork.local.json'));
const startBlock = await client.getBlockNumber();

const LANES = ['Normal', 'Oath', 'Promise-breaker', 'Front-run'];
const OUTCOMES = ['Pending', 'Kept', 'Excused', 'Forfeited', 'Neutral refund'];
const [bookA, hookA, scoreA, syncA, fleetA, feedA, routerA, swapA, tokenA, lpA] = await Promise.all([
  artifact('OathBook'), artifact('OathHook'), artifact('OathScore'), artifact('OathScoreSync'), artifact('OathFleet'),
  artifact('ScriptedReferenceFeed'), artifact('OathRouter'), artifact('PoolSwapTest'), artifact('PrototypeToken', 'PrototypeOneSetup'),
  artifact('ReactiveLiquidity'),
]);
const swapEvent = parseAbi(['event Swap(bytes32 indexed id,address indexed sender,int128 amount0,int128 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick,uint24 fee)']);
const eventsAbi = [...bookA.abi, ...hookA.abi, ...scoreA.abi, ...syncA.abi, ...fleetA.abi, ...lpA.abi, ...swapEvent]
  .filter(item => item.type === 'event');
const shown = new Set(['Committed', 'CheckedIn', 'Filled', 'Settled', 'PayoutQueued', 'LaneCharged', 'PayoutDonated',
  'OutcomeRecorded', 'MarkoutRecorded', 'TierChanged', 'ToxicFlow', 'SyncedToENS', 'FleetSynced', 'Prepared', 'Swap',
  'Spawned', 'Pruned', 'PlanPublished', 'SliceAccepted', 'Locked', 'WindowCheckpoint']);
const at = (address, a) => ({ address: getAddress(address), abi: a.abi });
const book = at(d.book, bookA), hook = at(d.hook, hookA), score = at(d.score, scoreA), sync = at(d.sync, syncA);
const fleet = at(d.fleet, fleetA), feed = at(d.feed, feedA), router = at(d.router, routerA);
const swapRouter = at(d.swapRouter, swapA), usd = at(d.usd, tokenA), weth = at(d.weth, tokenA), lp = at(d.lp, lpA);
const read = (contract, functionName, args = []) => client.readContract({ ...contract, functionName, args });

// ---------------------------------------------------------------- actors
const ownerW = await signer(ctx, { keyName: 'OATHBOOK_OWNER_PRIVATE_KEY', address: OWNER });
const agentW = await signer(ctx, { keyName: 'OATHBOOK_AGENT_PRIVATE_KEY', address: AGENT });
const marketW = live ? await signer(ctx, { keyName: 'OATHBOOK_MARKET_PRIVATE_KEY' })
  : await signer(ctx, { address: getAddress('0x00000000000000000000000000000000C0FFEE01') });
const fleetW = {};
for (const role of ['payroll', 'dca', 'payroll2', 'consent']) fleetW[role] = await signer(ctx, { key: wallets[role], keyName: role });
const actor = { treasury: agentW, payroll: fleetW.payroll, dca: fleetW.dca, payroll2: fleetW.payroll2 };
const nodes = { ...d.nodes };
console.log(`Mode ${mode}. Market wallet ${marketW.account.address}.`);

// ---------------------------------------------------------------- recording
const steps = [];
async function send(wallet, contract, fn, args, meta) {
  const receipt = await sendTx(ctx, wallet, contract, fn, args, { expectRevert: meta.expectRevert, gas: meta.gas });
  const block = await client.getBlock({ blockNumber: receipt.blockNumber });
  const events = decodeEvents(eventsAbi, receipt, shown);
  const step = { round: meta.round, scenario: meta.scenario, label: meta.label, actor: meta.actor, from: wallet.account.address,
    to: contract.address, call: fn, hash: receipt.transactionHash, status: receipt.status, gasUsed: receipt.gasUsed.toString(),
    block: receipt.blockNumber.toString(), timestamp: Number(block.timestamp), events };
  if (meta.expectRevert) step.revert = meta.expectRevert;
  steps.push(step);
  const lane = events.find(event => event.name === 'LaneCharged');
  console.log(`[${meta.scenario}] ${meta.label}${meta.expectRevert ? ` -> reverted ${meta.expectRevert}` : ''}` +
    `${lane ? ` -> ${LANES[lane.args.lane]}, ${Number(lane.args.fee) / 100} bps` : ''}  ${receipt.transactionHash}`);
  return { receipt, events };
}

// ---------------------------------------------------------------- time and reference prices
const latestTime = async () => (await client.getBlock()).timestamp;
async function waitUntil(timestamp) {
  if (!live) {
    if ((await latestTime()) < timestamp) {
      await client.request({ method: 'evm_setNextBlockTimestamp', params: [Number(timestamp)] });
      await client.request({ method: 'evm_mine', params: [] });
    }
    return;
  }
  while ((await latestTime()) < timestamp) {
    await flushMarkouts(false);
    await new Promise(resolve => setTimeout(resolve, 6_000));
  }
}
const poolRate = pool => read(hook, 'poolRate', [pool, true]);
let referenceLock = Promise.resolve();
/** Publishes R for a pool (both directions) at the latest block time unless a quote under a minute old exists. */
function freshReference(pool, r1, scenario, round, { force = false, label = 'Publish outside reference price' } = {}) {
  const run = async () => {
    let now = await latestTime();
    if (!live) {
      now += 1n;
      await client.request({ method: 'evm_setNextBlockTimestamp', params: [Number(now)] });
      await client.request({ method: 'evm_mine', params: [] });
    }
    const last = await read(feed, 'latestObservedAt', [pool, true]);
    if (!force && last + 60n >= now) return;
    while (live && (await read(feed, 'latestObservedAt', [pool, true])) >= now) {
      await new Promise(resolve => setTimeout(resolve, 4_000));
      now = await latestTime();
    }
    await send(ownerW, feed, 'publish', [pool, true, now, r1], { round, scenario, label, actor: 'Reference feed' });
    await sendTx(ctx, ownerW, feed, 'publish', [pool, false, now, E * E / r1]);
  };
  referenceLock = referenceLock.then(run, run);
  return referenceLock;
}
/** A quote keyed at an exact past time (window close or tObs), for settlement and markouts. */
async function referenceAt(pool, r1, timestamp, meta) {
  const run = async () => {
    if (live) await waitUntil(timestamp);
    else if ((await latestTime()) < timestamp) {
      await client.request({ method: 'evm_setNextBlockTimestamp', params: [Number(timestamp)] });
      await client.request({ method: 'evm_mine', params: [] });
    }
    const [, published] = await read(feed, 'quotes', [pool, true, timestamp]);
    if (published !== 0n) return;
    await send(ownerW, feed, 'publish', [pool, true, timestamp, r1], { ...meta, actor: 'Reference feed' });
    await sendTx(ctx, ownerW, feed, 'publish', [pool, false, timestamp, E * E / r1]);
  };
  referenceLock = referenceLock.then(run, run);
  return referenceLock;
}

// ---------------------------------------------------------------- markouts
const MARKOUT_DELAY = (await read(score, 'params'))[5];
const pendingMarkouts = [];
let flushing = false;
async function flushMarkouts(all) {
  if (flushing) return;
  flushing = true;
  try {
    pendingMarkouts.sort((a, b) => Number(a.observeAt - b.observeAt));
    while (pendingMarkouts.length) {
      const next = pendingMarkouts[0];
      if (!all && (await latestTime()) < next.observeAt) break;
      pendingMarkouts.shift();
      if (live) while ((await latestTime()) < next.observeAt) await new Promise(resolve => setTimeout(resolve, 6_000));
      const pending = await read(score, 'pendingMarkouts', [next.id]);
      const vwap = pending[5];
      await referenceAt(next.pool, vwap * next.factor / 10_000n, next.observeAt,
        { round: next.round, scenario: next.scenario, label: 'Reference price at tObs (fixed markout time)' });
      await send(marketW, score, 'recordMarkout', [next.id], { round: next.round, scenario: next.scenario, label: 'Record markout', actor: 'Anyone' });
    }
  } finally {
    flushing = false;
  }
}

// ---------------------------------------------------------------- plans
const notice = await read(book, 'minimumNotice');
const LEAD = live ? notice + 120n : notice + 60n;
const WINDOW = live ? 180n : 1800n;
const policy = { maxSizeUsd: 5, defaultSizeUsd: 2, minRateFloorBps: 8000, minWindowMinutes: 3, maxWindowMinutes: 30, maxReservedUsd: 8 };
const plannerLog = [];
async function draft(role) {
  const cap = Number(formatEther(await read(score, 'sizeCap', [actor[role].account.address, d.poolA])));
  const market = { referenceRate: Number(formatEther(await poolRate(d.poolA))), dMinBps: 150, sizeCapUsd: cap,
    minimumBondUsd: 1, bondBps: 200, checkInFeeBps: 2 };
  const result = await draftPlan(role === 'payroll2' ? 'payroll' : role, market, policy, { log: message => console.log(`  planner: ${message}`) });
  plannerLog.push({ role, ...result });
  console.log(`  planner (${result.source}${result.model ? `, ${result.model}` : ''}) ${role}: ${result.draft.sizeUsd} USD, ` +
    `limit ${result.draft.minRateBps} bps of R. ${result.draft.rationale}`);
  return result.draft;
}
let nonce = BigInt(Date.now()) * 1000n;
async function announce(role, pool, round, scenario, { minRateBps } = {}) {
  const chosen = await draft(role);
  const r1 = await poolRate(pool);
  await freshReference(pool, r1, scenario, round);
  const start = await latestTime();
  const size = BigInt(Math.round(chosen.sizeUsd * 100)) * E / 100n;
  const plan = { trader: actor[role].account.address, poolId: pool, zeroForOne: getAddress(d.keyA.currency0) === getAddress(d.usd),
    input: size, minOutput: size * r1 / E * BigInt(minRateBps ?? chosen.minRateBps) / 10_000n,
    opensAt: start + LEAD, closesAt: start + LEAD + WINDOW, nonce: ++nonce };
  const record = await read(book, 'publishedPlan', [plan]);
  await send(actor[role], fleet, 'publishPlan', [nodes[role], record], { round, scenario, label: `Publish plan in ENS (${role}.${PARENT})`, actor: role });
  return plan;
}
async function checkIn(role, plan, round, scenario, expectRevert) {
  const [bond, fee] = await read(book, 'checkInCost', [plan]).catch(() => [0n, 0n]);
  if (bond + fee > 0n) await sendTx(ctx, actor[role], usd, 'approve', [book.address, bond + fee]);
  await send(actor[role], book, 'commit', [plan], { round, scenario, actor: role, expectRevert,
    label: expectRevert ? 'Check in with a 0.2% limit' : `Check in: ${formatEther(bond)} USD bond, ${formatEther(fee)} USD fee` });
  return read(book, 'planId', [plan]);
}
const keyOf = pool => (pool === d.poolA ? d.keyA : d.keyB);
const limitFor = zeroForOne => (zeroForOne ? MIN_SQRT : MAX_SQRT);

/** One full kept trade. `inWindow` runs extra activity inside the window before the agent's own fill. */
async function keptTrade(role, pool, round, scenario, { inWindow, markoutFactor = 10_050n, lpReact = false } = {}) {
  const plan = await announce(role, pool, round, scenario);
  const id = await checkIn(role, plan, round, scenario);
  if (lpReact) await send(ownerW, lp, 'react', [plan, 2000n * E], { round, scenario, label: 'LP reads ENS, checks the bond, prepares', actor: 'Reactive LP' });
  await waitUntil(plan.opensAt);
  await freshReference(pool, await poolRate(pool), scenario, round, { force: true });
  await send(marketW, hook, 'checkpoint', [plan], { round, scenario, label: 'Open the window average', actor: 'Keeper' });
  if (inWindow) await inWindow(plan);
  const remaining = await read(book, 'remainingInput', [plan]);
  if (remaining > 0n) {
    await send(actor[role], router, 'swapWithAnnouncement', [keyOf(pool), plan, plan.zeroForOne, remaining, limitFor(plan.zeroForOne)],
      { round, scenario, label: 'Committed swap (Oath lane)', actor: role });
  }
  await waitUntil(plan.closesAt);
  await send(marketW, book, 'settle', [plan], { round, scenario, label: 'Settle', actor: 'Anyone' });
  pendingMarkouts.push({ id, pool, round, scenario, factor: markoutFactor, observeAt: plan.closesAt + MARKOUT_DELAY });
  if (!live) await flushMarkouts(true);
  return id;
}
/** Announce, bond, then skip while the outside price stays put: an unexcused break. */
async function brokenPromise(role, pool, round, scenario) {
  const plan = await announce(role, pool, round, scenario);
  const id = await checkIn(role, plan, round, scenario);
  await waitUntil(plan.closesAt);
  await referenceAt(pool, await poolRate(pool), plan.closesAt, { round, scenario, label: 'Reference price at window close (unchanged)' });
  await send(marketW, book, 'settle', [plan], { round, scenario, label: 'Settle: promise broken, bond forfeited', actor: 'Anyone' });
  if (OUTCOMES[await read(book, 'outcomes', [id])] !== 'Forfeited') throw Error(`${role} was not forfeited.`);
}
async function publicSwap(zeroForOne, amountIn, sqrtLimit, meta) {
  return send(marketW, swapRouter, 'swap', [keyOf(meta.pool ?? d.poolA), { zeroForOne, amountSpecified: -amountIn, sqrtPriceLimitX96: sqrtLimit },
    { takeClaims: false, settleUsingBurn: false }, '0x'], meta);
}
function isqrt(value) {
  if (value < 2n) return value;
  let x = value, y = (x + 1n) / 2n;
  while (y < x) { x = y; y = (x + value / x) / 2n; }
  return x;
}
const sqrtFor = price => isqrt(price * 2n ** 192n / E);
async function slice(signerKey, plan, amount, sliceNonce) {
  const account = privateKeyToAccount(signerKey);
  const signature = await account.signTypedData({
    domain: { name: 'Oathbook', version: '2', chainId: 11155111, verifyingContract: hook.address },
    types: { Slice: [
      { name: 'announcementId', type: 'bytes32' }, { name: 'poolId', type: 'bytes32' }, { name: 'zeroForOne', type: 'bool' },
      { name: 'amountSpecified', type: 'int256' }, { name: 'sliceNonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' },
    ] },
    primaryType: 'Slice',
    message: { announcementId: await read(book, 'planId', [plan]), poolId: plan.poolId, zeroForOne: plan.zeroForOne,
      amountSpecified: -amount, sliceNonce, deadline: plan.closesAt },
  });
  return signature;
}
async function syncEns(round, label) {
  await flushMarkouts(true);
  await send(marketW, sync, 'syncToENS', [AGENT], { round, scenario: 'ENS sync', label: 'syncToENS: treasury oath.score, oath.tier, oath.markout', actor: 'Anyone' });
  await send(marketW, sync, 'syncFleet', [], { round, scenario: 'ENS sync', label: `syncFleet: roll-up on ${PARENT}`, actor: 'Anyone' });
  const text = (name, key) => client.getEnsText({ name, key, universalResolverAddress: UNIVERSAL_RESOLVER });
  const records = {
    'oath.score': await text(`treasury.${PARENT}`, 'oath.score'), 'oath.tier': await text(`treasury.${PARENT}`, 'oath.tier'),
    'oath.markout': await text(`treasury.${PARENT}`, 'oath.markout'), 'parent oath.score': await text(PARENT, 'oath.score'),
    'parent oath.fleet': await text(PARENT, 'oath.fleet'),
  };
  console.log(`[ENS sync] ${label}:`, records);
  ensSnapshots.push({ after: label, records });
}

// ---------------------------------------------------------------- setup: approvals
for (const [role, wallet] of Object.entries({ ...actor, consent: fleetW.consent })) {
  for (const token of [usd, weth]) {
    if ((await read(token, 'allowance', [wallet.account.address, router.address])) < 2n ** 200n) {
      await sendTx(ctx, wallet, token, 'approve', [router.address, 2n ** 255n]);
    }
  }
  console.log(`  approvals ready for ${role}`);
}
for (const token of [usd, weth]) {
  if ((await read(token, 'balanceOf', [marketW.account.address])) < 300n * E) await sendTx(ctx, ownerW, token, 'transfer', [marketW.account.address, 300n * E]);
  if ((await read(token, 'allowance', [marketW.account.address, swapRouter.address])) < 2n ** 200n) {
    await sendTx(ctx, marketW, token, 'approve', [swapRouter.address, 2n ** 255n]);
  }
}

const ensSnapshots = [];
const tiers = [];
const recordTier = async (after, role = 'treasury') => {
  const node = role === 'treasury' ? nodes.treasury : nodes[role];
  tiers.push({ after, agent: `${role}.${PARENT}`, tier: Number(await read(score, 'tierOf', [node])),
    rollingMarkoutBps: Number(await read(score, 'rollingMarkoutOf', [node])), locked: Number(await read(score, 'lockedAnnouncements', [node])) });
};

/** Live rounds run their agents in parallel; on a time-warped fork they run one after another. */
async function together(...tasks) {
  if (live) return Promise.all(tasks.map(task => task()));
  for (const task of tasks) await task();
}

// ---------------------------------------------------------------- round 1
console.log('\nRound 1: treasury keeps its word; payroll and DCA break theirs.');
await together(
  () => keptTrade('treasury', d.poolA, 1, 'Treasury trade 1 (T0)', { lpReact: true }),
  () => brokenPromise('payroll', d.poolA, 1, 'Payroll breaks its promise (1 of 2)'),
  () => brokenPromise('dca', d.poolA, 1, 'DCA breaks its promise (1 of 2)'),
);
await recordTier('Round 1');

// ---------------------------------------------------------------- round 2
console.log('\nRound 2: a consented wallet trades the treasury plan with a signed slice; second breaks; prunes.');
await together(
  () => keptTrade('treasury', d.poolA, 2, 'Treasury trade 2: consented wallet slice', {
    inWindow: async plan => {
      const amount = plan.input / 2n;
      const signature = await slice(wallets.consent, plan, amount, 1n);
      await send(fleetW.consent, router, 'swapWithSlice', [d.keyA, plan, plan.zeroForOne, amount, limitFor(plan.zeroForOne), 1n, plan.closesAt, signature],
        { round: 2, scenario: 'Treasury trade 2: consented wallet slice', label: 'Consented wallet (ENSIP-28) executes a signed slice', actor: 'Consented wallet' });
    },
  }),
  () => brokenPromise('payroll', d.poolA, 2, 'Payroll breaks its promise (2 of 2)'),
  () => brokenPromise('dca', d.poolA, 2, 'DCA breaks its promise (2 of 2)'),
);
for (const role of ['payroll', 'dca']) {
  await send(marketW, fleet, 'prune', [nodes[role]], { round: 2, scenario: 'Prune', label: `Prune ${role}.${PARENT} (2 breaks in 10)`, actor: 'Anyone' });
}
await recordTier('Round 2');

// ---------------------------------------------------------------- round 3
console.log('\nRound 3: respawn under lock, tight-limit ghost, and a busy treasury window.');
await send(ownerW, fleet, 'spawn', ['payroll2', fleetW.payroll2.account.address,
  '# Payroll agent (respawned)\nReplaces the pruned payroll agent; locked at T0 for five announcements.', ''],
{ round: 3, scenario: 'Respawn', label: `Spawn payroll2.${PARENT}: fleet has 2 recent prunes, child locked at T0`, actor: 'Fleet owner' });
{
  const scenario = 'Cheater: tight-limit ghost';
  const plan = await announce('payroll2', d.poolA, 3, scenario, { minRateBps: 9_980 });
  await checkIn('payroll2', plan, 3, scenario, 'LimitTooClose');
}
await keptTrade('treasury', d.poolA, 3, 'Treasury trade 3 and market', {
  inWindow: async plan => {
    const scenario = 'Cheater: split copycat';
    const each = plan.input * 15n / 100n;
    const sliceParams = { zeroForOne: plan.zeroForOne, amountSpecified: -each, sqrtPriceLimitX96: limitFor(plan.zeroForOne) };
    let hashes;
    if (!live) await client.request({ method: 'evm_setAutomine', params: [false] });
    await serial(marketW, async () => {
      const first = await client.getTransactionCount({ address: marketW.account.address, blockTag: 'pending' });
      hashes = [];
      for (let i = 0; i < 2; i++) {
        hashes.push(await marketW.writeContract({ ...swapRouter, functionName: 'swap', gas: 900_000n, nonce: first + i,
          args: [d.keyA, sliceParams, { takeClaims: false, settleUsingBurn: false }, '0x'] }));
      }
    });
    if (!live) {
      await client.request({ method: 'evm_mine', params: [] });
      await client.request({ method: 'evm_setAutomine', params: [true] });
    }
    const blocks = [];
    for (const [i, hash] of hashes.entries()) {
      const receipt = await confirm(ctx, hash);
      const events = decodeEvents(eventsAbi, receipt, shown);
      const lane = events.find(event => event.name === 'LaneCharged');
      steps.push({ round: 3, scenario, actor: 'Copycat', label: `Copy slice ${i + 1} of 2 (15% each, same block)`, from: marketW.account.address,
        to: swapRouter.address, call: 'swap', hash, status: receipt.status, gasUsed: receipt.gasUsed.toString(), block: receipt.blockNumber.toString(),
        timestamp: Number((await client.getBlock({ blockNumber: receipt.blockNumber })).timestamp), events });
      blocks.push(receipt.blockNumber);
      console.log(`[${scenario}] slice ${i + 1} -> ${LANES[lane.args.lane]}, ${Number(lane.args.fee) / 100} bps  ${hash}`);
    }
    if (blocks[0] !== blocks[1]) {
      await publicSwap(plan.zeroForOne, plan.input * 30n / 100n, limitFor(plan.zeroForOne),
        { round: 3, scenario, label: 'Single 30% copy (slices landed in separate blocks)', actor: 'Copycat' });
    }
    const arb = 'Arbitrage toward the reference';
    const pool = await poolRate(d.poolA);
    const target = plan.zeroForOne ? pool * 98n / 100n : pool * 102n / 100n;
    await freshReference(d.poolA, target, arb, 3, { force: true, label: 'Outside price moves 2%' });
    await publicSwap(plan.zeroForOne, plan.input, sqrtFor(target), { round: 3, scenario: arb, label: 'Same-direction swap toward the reference', actor: 'Arbitrageur' });
    await send(agentW, router, 'swapWithAnnouncement', [d.keyA, plan, !plan.zeroForOne, E / 2n, limitFor(!plan.zeroForOne)],
      { round: 3, scenario: 'Promise-breaker', label: 'Treasury swaps against its own plan', actor: 'treasury' });
  },
});
await recordTier('Round 3');
await syncEns(3, 'Three kept treasury trades');

// ---------------------------------------------------------------- round 4
console.log('\nRound 4: pool B prices from ENS; the locked respawn pays T0.');
await together(
  () => keptTrade('treasury', d.poolB, 4, 'Treasury trade 4 on pool B (ENS-priced)'),
  () => keptTrade('payroll2', d.poolA, 4, 'Respawned payroll trades while locked'),
);
await recordTier('Round 4');
await recordTier('Round 4', 'payroll2');

// ---------------------------------------------------------------- round 5
console.log('\nRound 5: informed flow and a pool pusher.');
await together(
  () => keptTrade('treasury', d.poolA, 5, 'Cheater: informed agent (treasury)', { markoutFactor: 9_000n }),
  async () => {
    const scenario = 'Cheater: pool pusher (payroll2 on pool B)';
    const plan = await announce('payroll2', d.poolB, 5, scenario);
    const id = await checkIn('payroll2', plan, 5, scenario);
    await waitUntil(plan.opensAt);
    const fair = await poolRate(d.poolB);
    await freshReference(d.poolB, fair, scenario, 5, { force: true });
    await send(marketW, hook, 'checkpoint', [plan], { round: 5, scenario, label: 'Open the window average', actor: 'Keeper' });
    const pushed = plan.zeroForOne ? fair * 85n / 100n : fair * 100n / 85n;
    await publicSwap(plan.zeroForOne, 100n * E, sqrtFor(pushed), { round: 5, scenario, label: 'Accomplice pushes pool B 15% past the limit', actor: 'Accomplice', pool: d.poolB });
    await waitUntil(plan.closesAt);
    await send(marketW, hook, 'checkpoint', [plan], { round: 5, scenario, label: 'Close the window average', actor: 'Keeper' });
    await referenceAt(d.poolB, fair, plan.closesAt, { round: 5, scenario, label: 'Reference price at window close (unchanged)' });
    await send(marketW, book, 'settle', [plan], { round: 5, scenario, label: 'Settle: bond forfeited despite the pushed pool', actor: 'Anyone' });
    await publicSwap(!plan.zeroForOne, 100n * E, sqrtFor(fair), { round: 5, scenario, label: 'Arbitrage restores pool B; the forfeit is donated to LPs', actor: 'Arbitrageur', pool: d.poolB });
    if (OUTCOMES[await read(book, 'outcomes', [id])] !== 'Forfeited') throw Error('Pool pusher was not forfeited.');
  },
);
await recordTier('Round 5');
await syncEns(5, 'Informed treasury trade');

// ---------------------------------------------------------------- summary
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
const laneTable = Object.entries(byLane).map(([lane, value]) => ({ lane, swaps: value.swaps,
  averageGas: Math.round(value.totalGas / value.swaps), feeBps: [...value.fees].map(fee => fee / 100) }));
const outcomes = steps.flatMap(step => step.events.filter(event => event.name === 'Settled')
  .map(event => ({ scenario: step.scenario, outcome: OUTCOMES[event.args.outcome], bond: formatEther(BigInt(event.args.bond)), hash: step.hash })));
const fleetView = [];
for (const label of ['treasury', 'payroll', 'dca', 'payroll2']) {
  const name = `${label}.${PARENT}`;
  fleetView.push({ name, address: await client.getEnsAddress({ name, universalResolverAddress: UNIVERSAL_RESOLVER }),
    status: await client.getEnsText({ name, key: 'oath.status', universalResolverAddress: UNIVERSAL_RESOLVER }),
    tier: Number(await read(score, 'tierOf', [nodes[label]])), locked: Number(await read(score, 'lockedAnnouncements', [nodes[label]])) });
}
const result = {
  title: live ? 'Oathbook v3 drill on Ethereum Sepolia' : 'Oathbook v3 drill on a Sepolia fork',
  version: 3,
  network: live ? 'sepolia' : 'sepolia-fork',
  disclosure: (live ? 'Live Ethereum Sepolia transactions' : 'Fork transactions (hashes exist only on the local fork)') +
    ' against the official Sepolia PoolManager and the ENSv2 resolver for oathbook-agents.eth, with test tokens. The reference price is a labelled scripted feed published by the team. One market wallet plays the copycat, accomplice and arbitrageur. Payroll and DCA agents use generated testnet wallets.',
  forkBlock: startBlock.toString(),
  startBlock: startBlock.toString(),
  generatedAt: new Date().toISOString(),
  ens: { name: PARENT, resolver: d.resolver, agent: AGENT },
  contracts: { book: d.book, hook: d.hook, score: d.score, sync: d.sync, fleet: d.fleet, feed: d.feed, router: d.router,
    poolManager: d.poolManager, usd: d.usd, weth: d.weth, lp: d.lp, poolA: d.poolA, poolB: d.poolB },
  summary: {
    laneTable, outcomes, tiers, ensSnapshots, fleet: fleetView,
    planner: plannerLog.map(({ role, source, model, draft: plan, rejected }) => ({ role, source, model, sizeUsd: plan.sizeUsd,
      minRateBps: plan.minRateBps, windowMinutes: plan.windowMinutes, rationale: plan.rationale, rejected })),
    payouts: { queuedUsd: formatEther(await read(book, 'totalPayoutsQueued')), donatedUsd: formatEther(await read(hook, 'totalDonated')) },
  },
  steps,
};
await writeFile(outFile, `${JSON.stringify(result, null, 2)}\n`);
console.log('\nLanes:'); console.table(laneTable);
console.log('Outcomes:'); console.table(outcomes.map(({ hash, ...rest }) => rest));
console.log('Fleet:'); console.table(fleetView);
console.log('Tiers:'); console.table(tiers);
console.log(`Wrote ${outFile} (${steps.length} steps)`);
