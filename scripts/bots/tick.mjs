// One tick of Oathbook's always-on actors. GitHub Actions runs it every 10 minutes (.github/workflows/bots.yml).
//   node scripts/bots/tick.mjs --live deployments/sepolia-live.json [keeper arb lp agents]
//   node scripts/bots/tick.mjs --fork deployments/fork-live.json
// Every actor uses its own wallet and only public functions. Nothing here sets a price: R is Chainlink ETH/USD.
// - keeper: checkpoints windows, records the Chainlink round for window close and markout times, settles,
//           records markouts, syncs scores to ENS, prunes agents with two unexcused breaks, pokes LP payouts.
//           Every keeper call is permissionless; anyone could run this.
// - arb:    trades the pools toward the Chainlink price when they drift more than the 0.3% fee (normal lane).
// - lp:     the reactive LP reads new bonded plans on pool A and moves its range before the window opens.
// - agents: treasury, payroll and dca each draft a plan (Claude, checked in code), publish it in their ENS name,
//           bond it and trade it in the window. Treasury sometimes trades from its consented wallet (ENSIP-28).
// The tick is stateless: it rebuilds everything from chain logs and the plan calldata.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { decodeFunctionData, encodeAbiParameters, formatEther, getAddress, keccak256, maxUint256, parseEventLogs, toFunctionSelector } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { connect, sendTx, signer } from '../v3-common.mjs';
import { draftPlan, plannerNote } from '../agents/planner.mjs';
import { AGENT_ROLES, BOT_ROLES, firstRoundAtOrAfter, getLogsChunked, loadDeployment, loadWallets, sqrtFor } from './common.mjs';

const E = 10n ** 18n;
const mode = process.argv[2] === '--live' ? 'live' : process.argv[2] === '--fork' ? 'fork' : null;
if (!mode) throw Error('Usage: tick.mjs --live|--fork deployment.json [keeper arb lp agents]');
const d = loadDeployment(process.argv[3]);
const only = new Set(process.argv.slice(4));
const enabled = role => only.size === 0 || only.has(role);
const ctx = await connect(mode);
const { client } = ctx;
const abis = JSON.parse(readFileSync(new URL(`../../deployments/${mode === 'live' ? 'abi-live' : 'abi-fork-live'}.json`, import.meta.url)));
const wallets = loadWallets(mode === 'live' ? 'bot-wallets.local.json' : 'bot-wallets.fork.local.json');
const w = Object.fromEntries(await Promise.all(BOT_ROLES.map(async role => [role, await signer(ctx, { key: wallets[role], keyName: role })])));
const c = name => ({ address: d[name], abi: abis[name] });
const book = c('book'); const hook = c('hook'); const score = c('score'); const sync = c('sync'); const fleet = c('fleet');
const feed = c('feed'); const router = c('router'); const swapRouter = c('swapRouter'); const lp = c('lp');
const token = address => ({ address, abi: abis.token });
const read = (contract, functionName, args = []) => client.readContract({ ...contract, functionName, args });
const keyOf = poolId => (poolId === d.poolA ? d.keyA : d.keyB);
const report = [];
const note = (actor, message, extra = {}) => { report.push({ actor, message, ...extra }); console.log(`[${actor}] ${message}`); };
async function attempt(actor, label, run) {
  try { return await run(); } catch (error) { note(actor, `${label} skipped: ${(error.shortMessage || error.message).split('\n')[0]}`); return undefined; }
}
async function send(actor, contract, fn, args, options) {
  const receipt = await sendTx(ctx, w[actor], contract, fn, args, options);
  note(actor, `${fn} ${receipt.transactionHash}`, { hash: receipt.transactionHash });
  return receipt;
}

// ---------------------------------------------------------------- chain state
const head = await client.getBlockNumber();
const now = (await client.getBlock({ blockNumber: head })).timestamp;
// Event cache: logs already scanned (and plans already decoded) are kept in a file, so each tick fetches only new
// blocks instead of rescanning every commitment since deployment. The last REORG_DEPTH blocks are always re-read and
// replace what the cache held for them, so a reorg cannot leave a stale or missing event behind.
const REORG_DEPTH = 64n;
const cacheFile = process.env.OATHBOOK_TICK_CACHE || `.cache/tick-${mode}-${d.book.toLowerCase()}.json`;
const fresh = { book: d.book, deployBlock: String(d.deployBlock), scannedTo: String(BigInt(d.deployBlock) - 1n), committed: [], settled: [], checkpoints: [], plans: {} };
let cache = fresh;
try {
  const saved = JSON.parse(readFileSync(cacheFile, 'utf8'));
  if (saved.book === fresh.book && saved.deployBlock === fresh.deployBlock) cache = saved;
} catch { /* no cache yet */ }
const scanFrom = BigInt(cache.scannedTo) - REORG_DEPTH + 1n > BigInt(d.deployBlock) ? BigInt(cache.scannedTo) - REORG_DEPTH + 1n : BigInt(d.deployBlock);
const [newCommitted, newSettled, newCheckpoints] = await Promise.all([
  getLogsChunked(client, { address: d.book, event: abis.book.find(x => x.name === 'Committed') }, scanFrom, head),
  getLogsChunked(client, { address: d.book, event: abis.book.find(x => x.name === 'Settled') }, scanFrom, head),
  getLogsChunked(client, { address: d.hook, event: abis.hook.find(x => x.name === 'WindowCheckpoint') }, scanFrom, head),
]);
const keep = list => list.filter(entry => BigInt(entry.block) < scanFrom);
cache.committed = [...keep(cache.committed), ...newCommitted.map(log => ({ id: log.args.id, tx: log.transactionHash, block: String(log.blockNumber) }))];
cache.settled = [...keep(cache.settled), ...newSettled.map(log => ({ id: log.args.id, block: String(log.blockNumber) }))];
cache.checkpoints = [...keep(cache.checkpoints), ...newCheckpoints.map(log => ({ id: log.args.id, closing: log.args.closing, block: String(log.blockNumber) }))];
cache.scannedTo = String(head);
const settled = new Set(cache.settled.map(entry => entry.id));
// The keeper runs every 2 minutes, so skip plans settled more than 8 hours ago: their markout (due within six
// hours of close) is done and no agent cadence (at most six hours) depends on them.
const settledBlock = new Map(cache.settled.map(entry => [entry.id, BigInt(entry.block)]));
const STALE_BLOCKS = 2400n; // about 8 hours of 12-second blocks
const opened = new Set(); const closed = new Set();
for (const entry of cache.checkpoints) (entry.closing ? closed : opened).add(entry.id);
const plans = [];
const commitAbi = abis.book.find(item => item.name === 'commit');
const selector = toFunctionSelector(commitAbi).slice(2);
const toStored = plan => Object.fromEntries(Object.entries(plan).map(([k, v]) => [k, typeof v === 'bigint' ? `${v}n` : v]));
const fromStored = plan => Object.fromEntries(Object.entries(plan).map(([k, v]) => [k, typeof v === 'string' && /^\d+n$/.test(v) ? BigInt(v.slice(0, -1)) : v]));
for (const entry of cache.committed) {
  if (settledBlock.has(entry.id) && settledBlock.get(entry.id) + STALE_BLOCKS < head) continue;
  let recovered = cache.plans[entry.id] ? fromStored(cache.plans[entry.id]) : undefined;
  if (!recovered) {
    const tx = await client.getTransaction({ hash: entry.tx });
    // Smart wallets can embed multiple calls. Bind the recovered arguments to
    // the book's emitted ID before letting any bot act on them.
    for (let offset = tx.input.indexOf(selector, 2); offset >= 0; offset = tx.input.indexOf(selector, offset + 1)) {
      if (offset % 2) continue;
      try {
        const { args: [plan] } = decodeFunctionData({ abi: [commitAbi], data: `0x${tx.input.slice(offset)}` });
        const id = keccak256(encodeAbiParameters([{type:'uint256'}, {type:'address'}, ...commitAbi.inputs],
          [BigInt(client.chain.id), d.book, plan]));
        if (id === entry.id) { recovered = plan; break; }
      } catch { /* Unrelated bytes can also contain the selector. */ }
    }
    if (recovered) cache.plans[entry.id] = toStored(recovered);
  }
  if (!recovered) { note('keeper', `Cannot recover plan for ${entry.id}`); continue; }
  plans.push({ id: entry.id, plan: recovered, settled: settled.has(entry.id) });
}
mkdirSync(dirname(cacheFile), { recursive: true });
writeFileSync(cacheFile, JSON.stringify(cache));
const committedLogs = cache.committed;
note('tick', `block ${head}, ${plans.length} recent of ${committedLogs.length} commitments, ${plans.filter(p => !p.settled).length} open`);

async function recordReference(actor, poolId, time) {
  const [, publishedAt] = await read(feed, 'quotes', [poolId, true, time]);
  if (publishedAt !== 0n) return true;
  const round = await firstRoundAtOrAfter(client, d.aggregator, time);
  if (round === null) return false;
  await send(actor, feed, 'record', [poolId, time, round]);
  return true;
}

// ---------------------------------------------------------------- keeper
const touched = new Set();
if (enabled('keeper')) {
  for (const entry of plans.filter(p => !p.settled)) {
    const { id, plan } = entry;
    if (now < plan.opensAt) continue;
    if (!opened.has(id) || (now >= plan.closesAt && !closed.has(id))) {
      await attempt('keeper', `checkpoint ${id.slice(0, 10)}`, () => send('keeper', hook, 'checkpoint', [plan]));
    }
    if (now < plan.closesAt) continue;
    const remaining = await read(book, 'remainingInput', [plan]);
    if (remaining * 5n > plan.input) await attempt('keeper', 'record close price', () => recordReference('keeper', plan.poolId, plan.closesAt));
    const ok = await attempt('keeper', `settle ${id.slice(0, 10)}`, () => send('keeper', book, 'settle', [plan]));
    if (ok) { entry.settled = true; touched.add(plan.trader); }
  }
  // Markouts are due within the markout delay plus the grace after the window closes: look back six hours.
  for (const { id, plan, settled: done } of plans) {
    if (!done || plan.closesAt + 6n * 3600n < now) continue;
    const pending = await read(score, 'pendingMarkouts', [id]);
    const [trader, poolId, , finished, observeAt] = pending;
    if (trader === '0x0000000000000000000000000000000000000000' || finished || now < observeAt) continue;
    const ready = await attempt('keeper', 'record markout price', () => recordReference('keeper', poolId, observeAt));
    if (ready === false) continue;
    const ok = await attempt('keeper', `recordMarkout ${id.slice(0, 10)}`, () => send('keeper', score, 'recordMarkout', [id]));
    if (ok) touched.add(trader);
  }
  for (const trader of touched) await attempt('keeper', `syncToENS ${trader}`, () => send('keeper', sync, 'syncToENS', [trader]));
  if (touched.size) await attempt('keeper', 'syncFleet', () => send('keeper', sync, 'syncFleet', []));
  for (const node of await read(fleet, 'childNodes')) {
    const [, , active] = await read(fleet, 'agents', [node]);
    if (active && await read(score, 'recentForfeits', [node]) >= 2n) await attempt('keeper', `prune ${node.slice(0, 10)}`, () => send('keeper', fleet, 'prune', [node]));
  }
  for (const poolId of [d.poolA, d.poolB]) {
    if (await read(book, 'pendingPayout', [poolId]) === 0n) continue;
    // The hook pays out inside try/catch, so a gas estimate can succeed while the payout itself runs out of gas
    // and is skipped. A fixed limit covers the donation; then confirm it happened.
    await attempt('keeper', 'poke', async () => {
      const receipt = await send('keeper', hook, 'poke', [keyOf(poolId)], { gas: 800_000n });
      const donated = parseEventLogs({ abi: abis.hook, logs: receipt.logs, eventName: 'PayoutDonated' })[0];
      note('keeper', donated ? `donated ${formatEther(donated.args.amount)} oUSD to pool ${poolId.slice(0, 10)} LPs`
        : `poke paid nothing out on pool ${poolId.slice(0, 10)} (no liquidity in range, or already paid this block)`);
    });
  }
}

// ---------------------------------------------------------------- arbitrage toward Chainlink
async function approveOnce(actor, tokenAddress, spender) {
  if (await read(token(tokenAddress), 'allowance', [w[actor].account.address, spender]) < E ** 3n) {
    await send(actor, token(tokenAddress), 'approve', [spender, maxUint256]);
  }
}
/**
 * Following a trending Chainlink price drains the arbitrage bot of one token (all day down: it sells oWETH until it
 * has none, and the pools stay above Chainlink). The team's bots share one test-token inventory, so before trading the
 * arbitrage bot tops up to `cap` from the bot wallets holding the most, never taking a donor below `floor`.
 */
const DONORS = ['consent', 'payroll', 'dca', 'treasury'];
async function restock(tokenAddress, cap, floor) {
  let have = await read(token(tokenAddress), 'balanceOf', [w.arb.account.address]);
  if (have >= cap) return;
  const balances = await Promise.all(DONORS.map(async role => [role, await read(token(tokenAddress), 'balanceOf', [w[role].account.address])]));
  for (const [role, balance] of balances.sort((a, b) => (b[1] > a[1] ? 1 : b[1] < a[1] ? -1 : 0))) {
    if (have >= cap) break;
    const spare = balance - floor;
    if (spare <= 0n) continue;
    const amount = spare < cap - have ? spare : cap - have;
    await send(role, token(tokenAddress), 'transfer', [w.arb.account.address, amount]);
    note('arb', `inventory: ${role} sent ${formatEther(amount)} ${getAddress(tokenAddress) === getAddress(d.weth) ? 'oWETH' : 'oUSD'} to the arbitrage bot`);
    have += amount;
  }
}

if (enabled('arb')) {
  for (const poolId of [d.poolA, d.poolB]) {
    await attempt('arb', `pool ${poolId.slice(0, 10)}`, async () => {
      const [reference, observedAt] = await read(feed, 'latest', [poolId, true]);
      if (reference === 0n || observedAt + 7200n < now) return note('arb', 'Chainlink price is stale; not trading');
      const pool = await read(hook, 'poolRate', [poolId, true]);
      const driftBps = Number((pool - reference) * 10_000n / reference);
      if (Math.abs(driftBps) <= 40) return note('arb', `pool ${poolId.slice(0, 10)} within ${driftBps} bps of Chainlink`);
      const zeroForOne = pool > reference; // token0 is too expensive: sell it
      const input = zeroForOne ? d.keyA.currency0 : d.keyA.currency1;
      await approveOnce('arb', input, d.swapRouter);
      // Exact input, capped by size and by the bot's balance; the price limit stops the swap at the Chainlink price,
      // so a large cap never overshoots. About 2.7 oWETH moves these pools 1%, so the cap follows a ~3.5% move per tick.
      const isWeth = getAddress(input) === getAddress(d.weth);
      const cap = isWeth ? 10n * E : 15_000n * E;
      await restock(input, cap, isWeth ? 10n * E : 10_000n * E);
      const balance = await read(token(input), 'balanceOf', [w.arb.account.address]);
      const amount = balance < cap ? balance : cap;
      if (amount === 0n) return note('arb', `no ${getAddress(input) === getAddress(d.weth) ? 'oWETH' : 'oUSD'} left to trade`);
      await send('arb', swapRouter, 'swap', [keyOf(poolId), { zeroForOne, amountSpecified: -amount, sqrtPriceLimitX96: sqrtFor(reference) },
        { takeClaims: false, settleUsingBurn: false }, '0x']);
      note('arb', `moved pool ${poolId.slice(0, 10)} from ${driftBps} bps toward Chainlink`);
    });
  }
}

// ---------------------------------------------------------------- agents
const CADENCE = { treasury: 3n * 3600n, payroll: 6n * 3600n, dca: 2n * 3600n };
const POOL = { treasury: d.poolA, payroll: d.poolA, dca: d.poolB };
const POLICY = { maxSizeUsd: 50, defaultSizeUsd: 10, minRateFloorBps: 8000, minWindowMinutes: 60, maxWindowMinutes: 120, maxReservedUsd: 100 };
const limitFor = plan => (plan.zeroForOne ? sqrtFor(plan.minOutput * E / plan.input) : sqrtFor(plan.input * E / plan.minOutput));

async function sliceSignature(key, plan, amount, sliceNonce) {
  return privateKeyToAccount(key).signTypedData({
    domain: { name: 'Oathbook', version: '2', chainId: 11155111, verifyingContract: d.hook },
    types: { Slice: [
      { name: 'announcementId', type: 'bytes32' }, { name: 'poolId', type: 'bytes32' }, { name: 'zeroForOne', type: 'bool' },
      { name: 'amountSpecified', type: 'int256' }, { name: 'sliceNonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' },
    ] },
    primaryType: 'Slice',
    message: { announcementId: await read(book, 'planId', [plan]), poolId: plan.poolId, zeroForOne: plan.zeroForOne,
      amountSpecified: -amount, sliceNonce, deadline: plan.closesAt },
  });
}

async function runAgent(role) {
  const me = w[role].account.address;
  const mine = plans.filter(p => getAddress(p.plan.trader) === getAddress(me)).sort((a, b) => Number(a.plan.closesAt - b.plan.closesAt));
  const open = mine.find(p => !p.settled);
  if (open) {
    const { plan } = open;
    if (now < plan.opensAt || now >= plan.closesAt) return note(role, `waiting (${now < plan.opensAt ? 'window not open' : 'settlement'})`);
    const remaining = await read(book, 'remainingInput', [plan]);
    if (remaining === 0n) return note(role, 'plan filled; waiting for settlement');
    if (!opened.has(open.id)) await send(role, hook, 'checkpoint', [plan]);
    const inputToken = plan.zeroForOne ? d.keyA.currency0 : d.keyA.currency1;
    // Treasury splits its trade: half from the consented wallet with a signed slice (ENSIP-28), half itself.
    if (role === 'treasury' && remaining === plan.input) {
      const half = remaining / 2n;
      await approveOnce('consent', inputToken, d.router);
      const signature = await sliceSignature(wallets.treasury, plan, half, BigInt(plan.nonce));
      await send('consent', router, 'swapWithSlice', [keyOf(plan.poolId), plan, plan.zeroForOne, half, limitFor(plan), BigInt(plan.nonce), plan.closesAt, signature]);
      return note(role, 'consented wallet traded half the plan with a signed slice');
    }
    await approveOnce(role, inputToken, d.router);
    await send(role, router, 'swapWithAnnouncement', [keyOf(plan.poolId), plan, plan.zeroForOne, remaining, limitFor(plan)]);
    return note(role, `traded ${formatEther(remaining)} in the window (Oath lane)`);
  }
  const last = mine.at(-1)?.plan;
  if (last && now < last.closesAt + CADENCE[role]) return note(role, 'resting until its next period');

  const poolId = POOL[role];
  const usdBalance = await read(token(d.usd), 'balanceOf', [me]);
  const wethBalance = await read(token(d.weth), 'balanceOf', [me]);
  if (usdBalance < 500n * E) await send(role, token(d.usd), 'faucet', [me]);
  const [usdPerWeth] = await read(feed, 'latest', [poolId, getAddress(d.keyA.currency0) === getAddress(d.weth)]);
  // Treasury rebalances toward half and half; payroll and DCA sell oUSD for oWETH.
  const sellWeth = role === 'treasury' && wethBalance * usdPerWeth / E > usdBalance;
  const zeroForOne = getAddress(sellWeth ? d.weth : d.usd) === getAddress(d.keyA.currency0);
  const [rate, observedAt] = await read(feed, 'latest', [poolId, zeroForOne]);
  if (rate === 0n || observedAt + 7200n < now) return note(role, 'Chainlink price is stale; not announcing');
  const capUsd = Number(formatEther(await read(score, 'sizeCap', [me, poolId])));
  const market = { referenceRate: Number(formatEther(rate)), dMinBps: 150, sizeCapUsd: capUsd, minimumBondUsd: 1, bondBps: 200, checkInFeeBps: 2 };
  const result = await draftPlan(role, market, POLICY, { log: message => note(role, `planner: ${message}`) });
  const { draft } = result;
  const sizeUsd = BigInt(Math.round(draft.sizeUsd * 100)) * E / 100n;
  const input = sellWeth ? sizeUsd * E / usdPerWeth : sizeUsd;
  const window = BigInt(Math.min(Math.max(draft.windowMinutes, POLICY.minWindowMinutes), POLICY.maxWindowMinutes)) * 60n;
  const opensAt = now + 15n * 60n;
  const plan = { trader: me, poolId, zeroForOne, input, minOutput: input * rate / E * BigInt(draft.minRateBps) / 10_000n,
    opensAt, closesAt: opensAt + window, nonce: BigInt(Date.now()) };
  note(role, `planner (${result.source}${result.model ? `, ${result.model}` : ''}): ${draft.sizeUsd} USD, limit ${draft.minRateBps} bps of R, ` +
    `${Number(window) / 60} min window. ${draft.rationale}`, { planner: { role, ...result } });
  // Public record of who drafted each plan: the run's job summary on GitHub Actions.
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${new Date().toISOString().slice(0, 16)} UTC, ${role}: plan drafted by ` +
      `${result.source === 'rules' ? 'the rule-based fallback' : `${result.source} (${result.model})`}: ${draft.sizeUsd} USD, limit ${draft.minRateBps} bps, ${Number(window) / 60} min window
`);
  }
  // The planner's verdict rides on the plan's own transaction after the ABI arguments (the contract ignores the
  // extra bytes), so anyone can read who drafted the plan and why straight from Sepolia.
  await send(role, fleet, 'publishPlan', [d.nodes[role], await read(book, 'publishedPlan', [plan])],
    { dataSuffix: plannerNote(result) });
  await approveOnce(role, d.usd, d.book);
  for (let attempt = 1; ; attempt++) {
    try { await send(role, book, 'commit', [plan]); break; }
    catch (error) {
      // A load-balanced RPC can simulate against a head behind the ENS receipt.
      // Retry only the named pre-broadcast simulation failure.
      if (attempt >= 4 || error.message !== 'commit would revert: NotAnnounced') throw error;
      await new Promise(resolve => setTimeout(resolve, 6000));
    }
  }
  plans.push({ id: await read(book, 'planId', [plan]), plan, settled: false }); // the LP can react this tick
}
if (enabled('agents')) for (const role of AGENT_ROLES) await attempt(role, 'agent', () => runAgent(role));

// ---------------------------------------------------------------- reactive LP
if (enabled('lp')) {
  for (const { id, plan, settled: done } of plans) {
    if (done || plan.poolId !== d.poolA || now >= plan.opensAt) continue;
    if (await read(lp, 'prepared', [id])) continue;
    await attempt('lp', `react ${id.slice(0, 10)}`, () => send('lp', lp, 'react', [plan, 100n * E]));
  }
}


console.log(JSON.stringify({ block: Number(head), time: Number(now), actions: report.filter(r => r.hash).length }));
