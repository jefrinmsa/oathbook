// The pitch scenes against the live Chainlink-priced deployment, played by fresh throwaway wallets (no team key):
//   1  limit too close    a guest bonds a plan 1% from Chainlink: check-in reverts on-chain with LimitTooClose
//   2  promise-breaker    guest K trades against its own bonded plan: 1% lane, no fill credit
//   3  split copycat      a copier trades 30% of K's announced size in K's window: front-run lane (60 bps)
//   4  pool B from ENS    K also bonds and fills a plan on pool B, whose Oath fee is read from K's ENS tier
//   5  pool pusher        guest P bonds, an accomplice pushes the pool past P's limit, Chainlink does not move:
//                         the keeper forfeits P's bond and it is donated to LPs; arbitrage (normal fee) restores the pool
//   6  pruning            guests G1 and G2 each miss two bonded plans (pools A and B): the keeper prunes both names
//   7  locked respawn     after two prunes, a new guest's name starts locked at T0 for five announcements
// Live, the always-on bots (GitHub Actions) do every keeper, LP and arbitrage step; nobody else acts. Wallets are new
// testnet keys (scene-wallets.local.json, git-ignored) funded with a little Sepolia ETH from the arbitrage bot.
//   OATHBOOK_DRILL_RPC=http://127.0.0.1:8547 node scripts/bots/live-scenes.mjs --fork    rehearsal (mock Chainlink, bots run inline)
//   node scripts/bots/live-scenes.mjs --live                                             public Sepolia
// Evidence: deployments/live-scenes.json (live) or the console (fork).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createWalletClient, encodeDeployData, formatEther, getAddress, http, maxUint256, parseAbi, parseEther, parseEventLogs } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { connect, sendTx, signer } from '../v3-common.mjs';
import { AGGREGATOR, aggregatorAbi, loadWallets, sqrtFor } from './common.mjs';

const mode = process.argv.includes('--live') ? 'live' : process.argv.includes('--fork') ? 'fork' : null;
if (!mode) throw Error('Usage: live-scenes.mjs --fork | --live');
const live = mode === 'live';
const ctx = await connect(mode);
const { client } = ctx;
const E = 10n ** 18n;
const MIN_SQRT = 4295128740n;
const MAX_SQRT = 1461446703485210103287273052203988822378723970341n;
const LANES = ['Normal', 'Oath', 'Promise-breaker', 'Front-run'];
const OUTCOMES = ['Pending', 'Kept', 'Excused', 'Forfeited', 'Neutral refund'];
const log = (...args) => console.log(new Date().toISOString().slice(11, 19), ...args);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// ---------------------------------------------------------------- deployment (fork: a fresh one with mock Chainlink)
let mock; let answer; let env;
if (!live) {
  const OWNER = '0x571d2B2d3568B9D25c629c0C223a15fEC31b9756';
  await client.request({ method: 'anvil_impersonateAccount', params: [OWNER] });
  await client.request({ method: 'anvil_setBalance', params: [OWNER, '0x56BC75E2D63100000'] });
  const ownerW = createWalletClient({ account: OWNER, chain: sepolia, transport: http(process.env.OATHBOOK_DRILL_RPC || 'http://127.0.0.1:8545') });
  for (const file of ['deployments/fork-live.json', 'bot-wallets.fork.local.json']) rmSync(file, { force: true });
  const mockA = JSON.parse(readFileSync('out/ChainlinkFeed.t.sol/MockAggregator.json'));
  [, answer] = await client.readContract({ address: AGGREGATOR, abi: aggregatorAbi, functionName: 'latestRoundData' });
  mock = (await client.waitForTransactionReceipt({ hash: await ownerW.sendTransaction({ data: encodeDeployData({ abi: mockA.abi, bytecode: mockA.bytecode.object }) }) })).contractAddress;
  mock = { address: mock, ownerW };
  await chainlinkRound();
  env = { ...process.env, OATHBOOK_AGGREGATOR: mock.address, OATHBOOK_TICK_CACHE: `.cache/tick-scenes-${Date.now()}.json`, OATHBOOK_PLANNER: 'rules' };
  execFileSync(process.execPath, ['scripts/deploy-live.mjs', '--fork'], { env, stdio: 'ignore' });
}
async function chainlinkRound() {
  const { timestamp } = await client.getBlock();
  const hash = await mock.ownerW.writeContract({ address: mock.address, abi: parseAbi(['function push(int256,uint256) returns (uint80)']), functionName: 'push', args: [answer, timestamp] });
  await client.request({ method: 'evm_mine', params: [] });
  assert.equal((await client.getTransactionReceipt({ hash })).status, 'success');
}
const d = JSON.parse(readFileSync(live ? 'deployments/sepolia-live.json' : 'deployments/fork-live.json', 'utf8'));
const abi = JSON.parse(readFileSync(live ? 'deployments/abi-live.json' : 'deployments/abi-fork-live.json', 'utf8'));
const c = name => ({ address: getAddress(d[name]), abi: abi[name] });
const book = c('book'); const hook = c('hook'); const fleet = c('fleet'); const router = c('router'); const swapRouter = c('swapRouter');
const score = c('score'); const feed = c('feed');
const token = address => ({ address: getAddress(address), abi: abi.token });
const read = (contract, functionName, args = []) => client.readContract({ ...contract, functionName, args });
const keyOf = poolId => (poolId === d.poolA ? d.keyA : d.keyB);
const usd = getAddress(d.usd);
const sellUsd = getAddress(d.keyA.currency0) === usd; // zeroForOne when selling oUSD
const chainNow = async () => (await client.getBlock()).timestamp;

/** Lets time pass. Fork: warp (optionally publishing a Chainlink round) and run the bots. Live: wait for the clock. */
async function passUntil(time, { chainlink = true } = {}) {
  if (live) { while ((await chainNow()) < time) await sleep(15_000); return; }
  if ((await chainNow()) < time) {
    await client.request({ method: 'evm_setNextBlockTimestamp', params: [`0x${BigInt(time).toString(16)}`] });
    await client.request({ method: 'evm_mine', params: [] });
  }
  if (chainlink) await chainlinkRound();
  bots();
}
function bots() {
  if (!live) execFileSync(process.execPath, ['scripts/bots/tick.mjs', '--fork', 'deployments/fork-live.json', 'keeper', 'arb', 'lp'], { env, stdio: 'ignore' });
}
/** Waits for a condition. Fork: each try runs the bots. Live: the GitHub Actions bots act; we poll. */
async function until(label, check, timeoutMs) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await check().catch(() => undefined);
    if (value) return value;
    if (Date.now() > end) throw Error(`Timed out waiting for ${label}`);
    if (live) await sleep(20_000); else bots();
  }
}

// ---------------------------------------------------------------- wallets
const walletFile = 'scene-wallets.local.json';
// A live run that stopped part-way leaves wallets that already hold guest names (join would revert WalletTaken)
// and may hold bonded plans. Re-running starts clean: the old keys are kept, git-ignored, under a dated name.
if (live && existsSync(walletFile) && !existsSync('deployments/live-scenes.json')) {
  const archived = `scene-wallets.aborted-${new Date().toISOString().replace(/[:.]/g, '-')}.local.json`;
  renameSync(walletFile, archived);
  console.log(`An earlier live run did not finish; its wallets were moved to ${archived} and this run uses fresh ones.`);
}
const keys = live && existsSync(walletFile) ? JSON.parse(readFileSync(walletFile, 'utf8')) : {};
const funder = live ? createWalletClient({ account: privateKeyToAccount(loadWallets('bot-wallets.local.json').arb), chain: sepolia, transport: ctx.transport }) : null;
let forkIndex = 0x5ce0;
async function wallet(label) {
  if (live) {
    keys[label] ??= generatePrivateKey();
    writeFileSync(walletFile, `${JSON.stringify(keys, null, 2)}\n`);
    const w = await signer(ctx, { key: keys[label], keyName: label });
    if ((await client.getBalance({ address: w.account.address })) < parseEther('0.0002')) {
      const hash = await funder.sendTransaction({ to: w.account.address, value: parseEther('0.0003') });
      assert.equal((await client.waitForTransactionReceipt({ hash })).status, 'success');
    }
    return Object.assign(w, { label });
  }
  // Distinct leading hex digits, so each fork guest gets its own short name.
  const address = getAddress(`0x${(forkIndex++).toString(16)}${'0'.repeat(36)}`);
  await client.request({ method: 'anvil_setBalance', params: [address, '0x56BC75E2D63100000'] });
  return Object.assign(await signer(ctx, { address }), { label });
}
const evidence = { mode, deployment: d.book, startedAt: new Date().toISOString(), scenes: {} };
const tx = async (w, contract, fn, args, options) => (await sendTx(ctx, w, contract, fn, args, options));
const lanesIn = receipt => parseEventLogs({ abi: abi.hook, logs: receipt.logs, eventName: 'LaneCharged' })
  .map(event => ({ lane: LANES[Number(event.args.lane)], feeBps: Number(event.args.fee) / 100 }));

async function guest(label) {
  const w = await wallet(label);
  const name = `guest-${w.account.address.slice(2, 10).toLowerCase()}`;
  const joined = await tx(w, fleet, 'join', [name]);
  w.node = parseEventLogs({ abi: abi.fleet, logs: joined.logs, eventName: 'Spawned' })[0].args.node;
  w.spawned = parseEventLogs({ abi: abi.fleet, logs: joined.logs, eventName: 'Spawned' })[0].args;
  w.name = `${name}.oathbook-agents.eth`;
  await tx(w, token(d.usd), 'faucet', [w.account.address]);
  await tx(w, token(d.weth), 'faucet', [w.account.address]);
  await tx(w, token(d.usd), 'approve', [book.address, maxUint256]);
  for (const t of [d.usd, d.weth]) for (const spender of [router.address, swapRouter.address]) await tx(w, token(t), 'approve', [spender, maxUint256]);
  log(`${label}: ${w.name} (${w.account.address})`);
  return w;
}
/** Publishes and bonds a plan selling `sizeUsd` oUSD on `poolId`, worst price `limitBps` below Chainlink. */
async function bond(w, poolId, sizeUsd, limitBps, opensAt, closesAt, { expectRevert } = {}) {
  const [rate] = await read(feed, 'latest', [poolId, sellUsd]);
  const input = BigInt(sizeUsd) * E;
  const plan = { trader: w.account.address, poolId, zeroForOne: sellUsd, input, minOutput: input * rate / E * BigInt(10_000 - limitBps) / 10_000n,
    opensAt, closesAt, nonce: BigInt(Date.now()) + BigInt(Math.floor(Math.random() * 1e6)) };
  await tx(w, fleet, 'publishPlan', [w.node, await read(book, 'publishedPlan', [plan])]);
  for (let attempt = 1; ; attempt++) {
    try {
      const receipt = await tx(w, book, 'commit', [plan], expectRevert ? { expectRevert } : undefined);
      return { plan, id: await read(book, 'planId', [plan]), receipt };
    } catch (error) {
      // A load-balanced RPC can simulate against a head behind the ENS receipt.
      if (attempt >= 4 || !/NotAnnounced/.test(error.message)) throw error;
      await sleep(6000);
    }
  }
}
const limitFor = plan => (plan.zeroForOne ? sqrtFor(plan.minOutput * E / plan.input) : sqrtFor(plan.input * E / plan.minOutput));
async function outcome(id, label, timeoutMs) {
  const event = abi.book.find(item => item.type === 'event' && item.name === 'Settled');
  return until(`${label} settlement`, async () => {
    const [found] = await client.getLogs({ address: book.address, event, args: { id }, fromBlock: BigInt(d.deployBlock) });
    if (!found) return undefined;
    const t = await client.getTransaction({ hash: found.transactionHash });
    return { outcome: OUTCOMES[found.args.outcome], tx: found.transactionHash, settledBy: getAddress(t.from) === getAddress(d.keeperWallet) ? 'keeper bot' : t.from };
  }, timeoutMs);
}

// ---------------------------------------------------------------- set up every guest, then the windows
const [T, K, P, G1, G2] = [await guest('tight'), await guest('keeper-of-word'), await guest('pushed'), await guest('breaker-1'), await guest('breaker-2')];
const copier = await wallet('copier');
await tx(copier, token(d.usd), 'faucet', [copier.account.address]);
await tx(copier, token(d.usd), 'approve', [swapRouter.address, maxUint256]);
const accomplice = await wallet('accomplice');
await tx(accomplice, token(d.usd), 'faucet', [accomplice.account.address]);
for (const i of [1, 2, 3]) { // the faucet's cooldown is per recipient: helpers claim and pass their oUSD on
  const helper = await wallet(`helper-${i}`);
  await tx(helper, token(d.usd), 'faucet', [helper.account.address]);
  await tx(helper, token(d.usd), 'transfer', [accomplice.account.address, await read(token(d.usd), 'balanceOf', [helper.account.address])]);
}
await tx(accomplice, token(d.usd), 'approve', [swapRouter.address, maxUint256]);

const start = await chainNow();
// Nine bonds take two live transactions each; every check-in must land 120 s before the window (the book's lead
// time), so live windows open 15 minutes out. A fork mines instantly, so 5 minutes is enough there.
const opensAt = start + (live ? 900n : 300n); const closesAt = opensAt + 600n;

// Scene 1: a limit 1% from Chainlink (dMin is 1.5%) is refused at check-in, on-chain.
const tight = await bond(T, d.poolA, 10, 100, opensAt, closesAt, { expectRevert: 'LimitTooClose' });
assert.equal(tight.receipt.status, 'reverted');
evidence.scenes.limitTooClose = { guest: T.name, limitBps: 100, dMinBps: 150, revertedTx: tight.receipt.transactionHash, reason: 'LimitTooClose' };
log(`scene 1: check-in with a 1% limit reverted (LimitTooClose): ${tight.receipt.transactionHash}`);

const kA = await bond(K, d.poolA, 20, 300, opensAt, closesAt);
const kB = await bond(K, d.poolB, 10, 300, opensAt, closesAt);
const pA = await bond(P, d.poolA, 10, 160, opensAt, closesAt);
const g1 = [await bond(G1, d.poolA, 10, 300, opensAt, closesAt), await bond(G1, d.poolB, 10, 300, opensAt, closesAt)];
const g2 = [await bond(G2, d.poolA, 10, 300, opensAt, closesAt), await bond(G2, d.poolB, 10, 300, opensAt, closesAt)];
log(`bonded: K on pools A and B, P on pool A (1.6% limit), G1 and G2 on pools A and B; windows ${opensAt} to ${closesAt}`);

// ---------------------------------------------------------------- in the windows
await passUntil(opensAt + 30n);
// Scene 3 first, while the pool sits on Chainlink: a copier trades 30% of K's announced size the same way, inside
// K's window. (A copy that moves the pool back toward Chainlink is arbitrage and pays the normal fee by design.)
// The surcharge applies when a block's same-direction volume tops 25% of all open announced flow that way.
const openFlow = await read(book, 'openFlow', [d.poolA, kA.plan.zeroForOne]);
const copy = await tx(copier, swapRouter, 'swap', [keyOf(d.poolA), { zeroForOne: kA.plan.zeroForOne, amountSpecified: -(openFlow * 3n / 10n), sqrtPriceLimitX96: kA.plan.zeroForOne ? MIN_SQRT + 1n : MAX_SQRT - 1n },
  { takeClaims: false, settleUsingBurn: false }, '0x']);
evidence.scenes.splitCopycat = { copier: copier.account.address, of: K.name, sizeShare: '30% of all open announced flow in that direction', openFlow: formatEther(openFlow), tx: copy.transactionHash, lanes: lanesIn(copy) };
log(`scene 3: copier -> ${JSON.stringify(lanesIn(copy))}`);
assert.equal(lanesIn(copy)[0]?.lane, 'Front-run', 'a same-direction copy that pushes the pool away from Chainlink pays the front-run lane');
// Scene 2: K trades against its own plan.
const against = await tx(K, router, 'swapWithAnnouncement', [keyOf(d.poolA), kA.plan, !kA.plan.zeroForOne, E / 500n, !kA.plan.zeroForOne ? MIN_SQRT + 1n : MAX_SQRT - 1n]);
evidence.scenes.promiseBreaker = { guest: K.name, tx: against.transactionHash, lanes: lanesIn(against), remainingAfter: formatEther(await read(book, 'remainingInput', [kA.plan])) };
assert.equal(lanesIn(against)[0]?.lane, 'Promise-breaker');
log(`scene 2: trade against the plan -> ${JSON.stringify(lanesIn(against))}`);
// K keeps its word on both pools; scene 4 is the pool B fill, priced from K's ENS tier.
const fillA = await tx(K, router, 'swapWithAnnouncement', [keyOf(d.poolA), kA.plan, kA.plan.zeroForOne, await read(book, 'remainingInput', [kA.plan]), limitFor(kA.plan)]);
const fillB = await tx(K, router, 'swapWithAnnouncement', [keyOf(d.poolB), kB.plan, kB.plan.zeroForOne, kB.plan.input, limitFor(kB.plan)]);
evidence.scenes.poolBFromEns = { guest: K.name, tierInScore: Number(await read(score, 'tier', [K.account.address])), fillTx: fillB.transactionHash, lanes: lanesIn(fillB),
  poolAFillTx: fillA.transactionHash, poolALanes: lanesIn(fillA) };
log(`scene 4: K fills pool A ${JSON.stringify(lanesIn(fillA))} and pool B ${JSON.stringify(lanesIn(fillB))}`);
// Scene 5: an accomplice pushes pool A past P's worst price (0.3% beyond it); Chainlink does not move.
const worstUsdPerWeth = Number(pA.plan.input) / Number(pA.plan.minOutput); // P sells oUSD: its worst price is the most oUSD per oWETH
const targetUsdPerWeth = worstUsdPerWeth * 1.003;
const wethIs0 = getAddress(d.keyA.currency0) === getAddress(d.weth);
const target = sqrtFor(BigInt(Math.round((wethIs0 ? targetUsdPerWeth : 1 / targetUsdPerWeth) * 1e18)));
const push = await tx(accomplice, swapRouter, 'swap', [keyOf(d.poolA), { zeroForOne: pA.plan.zeroForOne,
  amountSpecified: -(await read(token(d.usd), 'balanceOf', [accomplice.account.address])), sqrtPriceLimitX96: target }, { takeClaims: false, settleUsingBurn: false }, '0x']);
const poolAfterPush = Number(await read(hook, 'poolRate', [d.poolA, true])) / 1e18;
const pushedUsdPerWeth = wethIs0 ? poolAfterPush : 1 / poolAfterPush;
evidence.scenes.poolPusher = { guest: P.name, accomplice: accomplice.account.address, pushTx: push.transactionHash, lanes: lanesIn(push),
  worstPrice: Math.round(worstUsdPerWeth * 100) / 100, poolAfterPush: Math.round(pushedUsdPerWeth * 100) / 100 };
log(`scene 5: accomplice pushed pool A to ${pushedUsdPerWeth.toFixed(2)} (P's worst price ${worstUsdPerWeth.toFixed(2)}): ${JSON.stringify(lanesIn(push))}`);
// Arbitrage restores the pool at the normal fee (the bots, every 2 minutes).
const arbEvent = abi.hook.find(item => item.type === 'event' && item.name === 'LaneCharged');
const pushBlock = push.blockNumber;
const arb = await until('arbitrage after the push', async () => {
  for (const found of await client.getLogs({ address: hook.address, event: arbEvent, args: { poolId: d.poolA }, fromBlock: pushBlock + 1n })) {
    const t = await client.getTransaction({ hash: found.transactionHash });
    if (getAddress(t.from) === getAddress(d.arbWallet)) return { tx: found.transactionHash, lane: LANES[Number(found.args.lane)], feeBps: Number(found.args.fee) / 100 };
  }
  return undefined;
}, 15 * 60_000);
evidence.scenes.arbitrage = { ...arb, restoredFrom: Math.round(pushedUsdPerWeth * 100) / 100 };
log(`arbitrage restored pool A: ${JSON.stringify(arb)}`);

// ---------------------------------------------------------------- after the windows: keeper outcomes
await passUntil(closesAt + 60n); // fork: Chainlink publishes after the close at the same price
const kept = [await outcome(kA.id, 'K pool A', 30 * 60_000), await outcome(kB.id, 'K pool B', 30 * 60_000)];
assert.ok(kept.every(o => o.outcome === 'Kept' && o.settledBy === 'keeper bot'), `K must be kept by the keeper: ${JSON.stringify(kept)}`);
evidence.scenes.promiseBreaker.settled = kept[0];
evidence.scenes.poolBFromEns.settled = kept[1];
const pushed = await outcome(pA.id, 'P', 3 * 3600_000);
evidence.scenes.poolPusher.settled = pushed;
log(`scene 5: P ${pushed.outcome} by the ${pushed.settledBy}`);
assert.equal(pushed.settledBy, 'keeper bot');
const misses = [];
for (const [w, plans] of [[G1, g1], [G2, g2]]) for (const p of plans) misses.push({ guest: w.name, pool: p.plan.poolId === d.poolA ? 'A' : 'B', ...(await outcome(p.id, w.label, 3 * 3600_000)) });
log(`scene 6: misses ${JSON.stringify(misses.map(m => `${m.guest.slice(0, 14)} ${m.pool} ${m.outcome}`))}`);
// Scene 6: the keeper prunes each name with two unexcused breaks.
const pruneEvent = abi.fleet.find(item => item.type === 'event' && item.name === 'Pruned');
const pruned = [];
for (const w of [G1, G2]) {
  const forfeits = misses.filter(m => m.guest === w.name && m.outcome === 'Forfeited').length;
  if (forfeits < 2) { log(`${w.name} has ${forfeits} forfeits (an excuse or refund happened), so it is not prunable`); continue; }
  const found = await until(`prune of ${w.label}`, async () => (await client.getLogs({ address: fleet.address, event: pruneEvent, args: { node: w.node }, fromBlock: BigInt(d.deployBlock) }))[0], 30 * 60_000);
  const t = await client.getTransaction({ hash: found.transactionHash });
  pruned.push({ guest: w.name, breaks: Number(found.args.breaks), tx: found.transactionHash, by: getAddress(t.from) === getAddress(d.keeperWallet) ? 'keeper bot' : t.from });
}
evidence.scenes.pruning = { misses, pruned, recentPrunes: Number(await read(fleet, 'recentPrunes')) };
log(`scene 6: pruned ${JSON.stringify(pruned)}`);
// Scene 7: with two recent prunes, a new name starts locked.
const R = await guest('respawn');
evidence.scenes.lockedRespawn = { guest: R.name, locked: R.spawned.locked, lockedAnnouncements: Number(await read(score, 'lockedAnnouncements', [R.node])), recentPrunes: evidence.scenes.pruning.recentPrunes };
log(`scene 7: ${R.name} locked=${R.spawned.locked} for ${evidence.scenes.lockedRespawn.lockedAnnouncements} announcements`);
if (evidence.scenes.pruning.recentPrunes >= 2) assert.equal(R.spawned.locked, true);

evidence.finishedAt = new Date().toISOString();
if (live) writeFileSync('deployments/live-scenes.json', `${JSON.stringify(evidence, (k, v) => (typeof v === 'bigint' ? v.toString() : v), 2)}\n`);
console.log(JSON.stringify(evidence, (k, v) => (typeof v === 'bigint' ? v.toString() : v), 2).slice(0, 4000));
log(`Scenes ${live ? 'on public Sepolia' : 'rehearsal'} complete.`);
