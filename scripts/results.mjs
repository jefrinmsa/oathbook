// Builds Oathbook's results table from reproducible sources and labels every number by where it came from:
//   controlled  Foundry measurements run here (test/Results.t.sol, test/LiquidityComparison.t.sol): same order,
//               same price path, same liquidity, with and without Oathbook;
//   fork drill  the published drills (dashboard/dist/drill.json, drill-v3.json) on a Sepolia fork;
//   live        the always-on Sepolia market, read from public logs (no keys, read-only).
// Assumptions (gas price in tokens, gas prices for the break-even table) are listed in the output.
//   npm run results            (all three)
//   npm run results -- --no-live
// Writes dashboard/dist/results.json and docs/results.md.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createPublicClient, formatEther, getAddress, http, parseAbi } from 'viem';
import { sepolia } from 'viem/chains';
import { AGGREGATOR, aggregatorAbi, getLogsChunked } from './bots/common.mjs';

const live = !process.argv.includes('--no-live');
const ARBITRAGE_FIXED_AT = '2026-12-05T19:35:00.000Z';
const LANES = ['Normal', 'Oath', 'Promise-breaker', 'Front-run'];
const OUTCOMES = ['Pending', 'Kept', 'Excused', 'Forfeited', 'Neutral refund'];
const round = (value, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;

// ---------------------------------------------------------------- controlled (Foundry)
const forge = spawnSync(process.execPath, ['scripts/forge.mjs', 'test', '--match-contract', 'ResultsTest|LiquidityComparisonTest', '-vv'],
  { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
if (forge.status !== 0) throw Error(`Foundry measurements failed:\n${forge.stdout}\n${forge.stderr}`);
const measured = {};
for (const [, name, value] of forge.stdout.matchAll(/RESULT (\S+) (-?\d+)/g)) measured[name] = Number(value);
const drift = forge.stdout.match(/Outside price increase \(millionths of a basis point\) (\d+)/);
if (!drift) throw Error('The outside-drift measurement did not run.');
const leakBps = Number(drift[1]) / 1e6;
const need = name => { if (!(name in measured)) throw Error(`Missing measurement ${name}`); return measured[name]; };
const x100 = name => need(name) / 100;

const frontRun = [1, 2, 3, 5].map(depth => {
  const p = `results.frontrun.depth${depth}x.`;
  return { depth, withoutProfitBps: x100(`${p}without.profitBpsX100`), withProfitBps: x100(`${p}with.profitBpsX100`),
    withoutAgentCostBps: x100(`${p}without.agentCostBpsX100`), withAgentCostBps: x100(`${p}with.agentCostBpsX100`) };
});
const paired = Object.fromEntries(['none', 'equalFee', 'discount'].map(id => {
  const p = `results.paired.${id}.`;
  return [id, { feeBps: need(`${p}feeBps`), traderCostBps: x100(`${p}traderCostBpsX100`), executionCostBps: x100(`${p}executionCostBpsX100`),
    lpNetBps: x100(`${p}lpNetBpsX100`), lpNetBeforeGasBps: x100(`${p}lpNetBeforeGasBpsX100`), traderGas: need(`${p}traderGas`), lpGas: need(`${p}lpGas`) }];
}));
// Break-even size S* = G / (fee saving - 2 bps check-in - leak), with G the extra gas of announcing.
const QUOTE_PER_GAS = 1e-7; // test tokens per gas unit, the paired test's stated assumption
const extraGas = paired.discount.traderGas - paired.none.traderGas;
const breakEvenAt = (gasCost, savingBps, leak) => (savingBps - 2 - leak > 0 ? gasCost / ((savingBps - 2 - leak) / 1e4) : null);
const tiers = [['T0', 0], ['T1', 15], ['T2', 25]];

// ---------------------------------------------------------------- fork drills
const drills = Object.fromEntries(['drill.json', 'drill-v3.json'].map(file => {
  const drill = JSON.parse(readFileSync(`dashboard/dist/${file}`, 'utf8'));
  return [`v${drill.version ?? 2}`, { title: drill.title, network: drill.network, lanes: drill.summary.laneTable,
    outcomes: drill.summary.outcomes.map(({ scenario, outcome }) => ({ scenario, outcome })), donatedUsd: Number(drill.summary.payouts.donatedUsd) }];
}));

// ---------------------------------------------------------------- live Sepolia
let liveResults = null;
if (live) {
  const d = JSON.parse(readFileSync('deployments/sepolia-live.json', 'utf8'));
  const abi = JSON.parse(readFileSync('deployments/abi-live.json', 'utf8'));
  const client = createPublicClient({ chain: sepolia, transport: http(process.env.SEPOLIA_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com', { retryCount: 5 }) });
  const head = await client.getBlockNumber();
  const ev = (contract, name) => abi[contract].find(item => item.type === 'event' && item.name === name);
  const scan = (address, event, args) => getLogsChunked(client, { address, event, args }, d.deployBlock, head);
  const swapEvent = parseAbi(['event Swap(bytes32 indexed id,address indexed sender,int128 amount0,int128 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick,uint24 fee)'])[0];
  const [committed, settled, filled, checkedIn, markouts, lanes, donated, swapsA, swapsB] = await Promise.all([
    scan(d.book, ev('book', 'Committed')), scan(d.book, ev('book', 'Settled')), scan(d.book, ev('book', 'Filled')),
    scan(d.book, ev('book', 'CheckedIn')), scan(d.score, ev('score', 'MarkoutRecorded')), scan(d.hook, ev('hook', 'LaneCharged')),
    scan(d.hook, ev('hook', 'PayoutDonated')), scan(d.poolManager, swapEvent, { id: d.poolA }), scan(d.poolManager, swapEvent, { id: d.poolB }),
  ]);
  const roles = Object.fromEntries(['treasury', 'payroll', 'dca', 'consent', 'keeper', 'arb', 'lp'].map(role => [getAddress(d[`${role}Wallet`]), role]));
  const usd = getAddress(d.usd);
  const wethIs0 = getAddress(d.keyA.currency0) === getAddress(d.weth);
  const usdPerWeth = sqrtPriceX96 => { const p = Number(sqrtPriceX96) ** 2 / 2 ** 192; return wethIs0 ? p : 1 / p; };

  // Plans: outcome, fill and execution cost against Chainlink at check-in.
  const byId = new Map(committed.map(log => [log.args.id, { id: log.args.id, trader: getAddress(log.args.trader), in: 0n, out: 0n }]));
  for (const log of checkedIn) if (byId.has(log.args.id)) byId.get(log.args.id).reference = log.args.referenceRate;
  for (const log of filled) if (byId.has(log.args.id)) { const p = byId.get(log.args.id); p.in += log.args.input; p.out += log.args.output; }
  for (const log of settled) if (byId.has(log.args.id)) byId.get(log.args.id).outcome = Number(log.args.outcome);
  for (const log of markouts) if (byId.has(log.args.id)) byId.get(log.args.id).markoutBps = Number(log.args.markoutBps);
  // The trade's direction: a Filled swap's input token is the one the trader spent; read it from the paired Swap.
  const plans = [...byId.values()].map(p => ({ ...p, who: roles[p.trader] ?? 'guest', outcome: p.outcome ?? 0 }));
  const counts = Object.fromEntries(OUTCOMES.map((name, i) => [name, plans.filter(p => p.outcome === i).length]));
  const withMarkout = plans.filter(p => p.markoutBps !== undefined);

  // Swaps: pair each LaneCharged with the PoolManager Swap in the same transaction, in order.
  const swapsByTx = new Map();
  for (const log of [...swapsA, ...swapsB].sort((a, b) => Number(a.blockNumber - b.blockNumber) || a.logIndex - b.logIndex)) {
    if (!swapsByTx.has(log.transactionHash)) swapsByTx.set(log.transactionHash, []);
    swapsByTx.get(log.transactionHash).push(log);
  }
  // Each plan's input token, from the swap that filled it.
  for (const p of plans) {
    const fill = filled.find(log => log.args.id === p.id);
    const swap = fill && swapsByTx.get(fill.transactionHash)?.[0];
    if (swap) p.inputToken = getAddress(swap.args.amount0 < 0n ? d.keyA.currency0 : d.keyA.currency1);
  }

  // The Chainlink round in effect at a time: walk back from the latest round (rounds are about an hour apart).
  const rounds = [];
  async function chainlinkAt(time) {
    if (!rounds.length) {
      const [id, answer, , updatedAt] = await client.readContract({ address: AGGREGATOR, abi: aggregatorAbi, functionName: 'latestRoundData' });
      rounds.push({ id, answer, updatedAt });
    }
    while (rounds.at(-1).updatedAt > time) {
      const id = rounds.at(-1).id - 1n;
      const [, answer, , updatedAt] = await client.readContract({ address: AGGREGATOR, abi: aggregatorAbi, functionName: 'getRoundData', args: [id] });
      rounds.push({ id, answer, updatedAt });
    }
    return rounds.find(r => r.updatedAt <= time);
  }
  const blockTimes = new Map();
  const timeOf = async number => {
    if (!blockTimes.has(number)) blockTimes.set(number, (await client.getBlock({ blockNumber: number })).timestamp);
    return blockTimes.get(number);
  };
  // Execution cost of each kept plan, weighted by fill size: against Chainlink at each fill (pool fee, impact and any
  // gap between the pool and Chainlink), and against Chainlink at check-in (adds the market's move before the fill).
  const costs = [];
  for (const p of plans.filter(x => x.outcome === 1 && x.in > 0n && x.reference && x.inputToken)) {
    const usdIn = p.inputToken === usd;
    let atFill = 0;
    for (const log of filled.filter(x => x.args.id === p.id)) {
      const roundAt = await chainlinkAt(await timeOf(log.blockNumber));
      const usdPerEth = Number(roundAt.answer) / 1e8;
      const fair = usdIn ? 1 / usdPerEth : usdPerEth; // output per input at Chainlink
      atFill += (1 - (Number(log.args.output) / Number(log.args.input)) / fair) * Number(log.args.input);
    }
    const firstFill = filled.find(x => x.args.id === p.id);
    costs.push({ who: p.who, filledAt: new Date(Number(await timeOf(firstFill.blockNumber)) * 1000).toISOString(), atFillBps: round(atFill / Number(p.in) * 1e4),
      atCheckInBps: round((1 - (Number(p.out) / Number(p.in)) / (Number(p.reference) / 1e18)) * 1e4) });
  }
  const used = new Map();
  const laneStats = new Map();
  let oathFeesUsd = 0; let allFeesUsd = 0;
  const receipts = new Map();
  for (const log of lanes) {
    const lane = LANES[Number(log.args.lane)];
    const swaps = swapsByTx.get(log.transactionHash) ?? [];
    const swap = swaps[used.get(log.transactionHash) ?? 0];
    used.set(log.transactionHash, (used.get(log.transactionHash) ?? 0) + 1);
    if (!receipts.has(log.transactionHash)) receipts.set(log.transactionHash, await client.getTransactionReceipt({ hash: log.transactionHash }));
    const stat = laneStats.get(lane) ?? { lane, swaps: 0, totalGas: 0, fees: new Set(), feesUsd: 0 };
    stat.swaps += 1;
    stat.totalGas += Number(receipts.get(log.transactionHash).gasUsed);
    stat.fees.add(Number(log.args.fee) / 100);
    if (swap) {
      // Swap amounts are the swapper's deltas: the negative side is what it paid in, and the fee comes out of that.
      const paid0 = swap.args.amount0 < 0n;
      const amountIn = Number(paid0 ? -swap.args.amount0 : -swap.args.amount1) / 1e18;
      const inputIsUsd = getAddress(paid0 ? d.keyA.currency0 : d.keyA.currency1) === usd;
      const feeUsd = amountIn * (Number(log.args.fee) / 1e6) * (inputIsUsd ? 1 : usdPerWeth(swap.args.sqrtPriceX96));
      stat.feesUsd += feeUsd; allFeesUsd += feeUsd;
      if (lane === 'Oath') oathFeesUsd += feeUsd;
    }
    laneStats.set(lane, stat);
  }
  const donatedUsd = donated.reduce((sum, log) => sum + Number(formatEther(log.args.amount)), 0);
  // Bonded flow's markout cost to LPs: a positive markout means the price moved the trader's way afterwards.
  const fillUsd = p => Number(formatEther((p.inputToken ?? usd) === usd ? p.in : p.out));
  const markoutCostUsd = withMarkout.reduce((sum, p) => sum + (p.markoutBps / 1e4) * fillUsd(p), 0);
  const [, answer, , updatedAt] = await client.readContract({ address: AGGREGATOR, abi: aggregatorAbi, functionName: 'latestRoundData' });
  const block = await client.getBlock({ blockNumber: head });
  const commitGas = []; const settleGas = [];
  for (const log of committed) commitGas.push(Number((await client.getTransactionReceipt({ hash: log.transactionHash })).gasUsed));
  for (const log of settled) settleGas.push(Number((await client.getTransactionReceipt({ hash: log.transactionHash })).gasUsed));
  const mean = values => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);
  liveResults = {
    asOf: { block: Number(head), time: new Date(Number(block.timestamp) * 1000).toISOString() },
    since: { block: d.deployBlock },
    ethUsd: Number(answer) / 1e8, chainlinkUpdatedAt: new Date(Number(updatedAt) * 1000).toISOString(),
    plans: { total: plans.length, guests: plans.filter(p => p.who === 'guest').length, ...counts },
    honestCost: { n: costs.length,
      atFill: costs.length ? { meanBps: round(mean(costs.map(c => c.atFillBps))), minBps: Math.min(...costs.map(c => c.atFillBps)), maxBps: Math.max(...costs.map(c => c.atFillBps)) } : null,
      atCheckIn: costs.length ? { meanBps: round(mean(costs.map(c => c.atCheckInBps))), minBps: Math.min(...costs.map(c => c.atCheckInBps)), maxBps: Math.max(...costs.map(c => c.atCheckInBps)) } : null,
      each: costs,
      // Fills after both arbitrage fixes were live (every 2 minutes with restocking, from about 19:35 UTC on 5 December).
      sinceArbitrageFix: (() => { const after = costs.filter(c => c.filledAt >= ARBITRAGE_FIXED_AT);
        return { since: ARBITRAGE_FIXED_AT, n: after.length, meanBps: after.length ? round(mean(after.map(c => c.atFillBps))) : null }; })() },
    markout: { n: withMarkout.length, meanBps: withMarkout.length ? round(mean(withMarkout.map(p => p.markoutBps))) : null },
    lanes: [...laneStats.values()].map(s => ({ lane: s.lane, swaps: s.swaps, averageGas: Math.round(s.totalGas / s.swaps),
      feeBps: [...s.fees].sort((a, b) => a - b), feesUsd: round(s.feesUsd, 4) })),
    lp: { oathLaneFeesUsd: round(oathFeesUsd, 4), allFeesUsd: round(allFeesUsd, 4), donatedUsd: round(donatedUsd, 4),
      bondedMarkoutCostUsd: round(markoutCostUsd, 4), bondedNetUsd: round(oathFeesUsd + donatedUsd - markoutCostUsd, 4) },
    gas: { commit: Math.round(mean(commitGas) ?? 0), settle: Math.round(mean(settleGas) ?? 0) },
  };
}

// Break-even with the live Sepolia gas units at assumed gas prices (an L1 at 20 gwei, an L2 at 0.01 gwei).
const liveExtraGas = liveResults ? liveResults.gas.commit + liveResults.gas.settle : null;
const ethUsd = liveResults?.ethUsd;
const breakEven = tiers.map(([tier, saving]) => ({
  tier, savingBps: saving,
  controlledFlat: breakEvenAt(extraGas * QUOTE_PER_GAS, saving, 0),
  controlledWithLeak: breakEvenAt(extraGas * QUOTE_PER_GAS, saving, leakBps),
  l1WithLeakUsd: liveExtraGas && ethUsd ? breakEvenAt(liveExtraGas * 20e-9 * ethUsd, saving, leakBps) : null,
  l2WithLeakUsd: liveExtraGas && ethUsd ? breakEvenAt(liveExtraGas * 0.01e-9 * ethUsd, saving, leakBps) : null,
}));

const results = {
  generatedAt: new Date().toISOString(),
  reproduce: 'npm run results',
  assumptions: [
    'Controlled runs value tokens at the scripted reference price (1 output per input) and charge 0.0000001 test tokens per gas unit.',
    'The front-runner sells 3 tokens ahead of a 10-token announced sell in the same block and buys back after it; pool depth is a multiple of the seeded liquidity (1000e18 in ticks -600 to 600).',
    'Break-even sizes use the controlled gas difference or the live Sepolia commit and settle gas, with assumed gas prices of 20 gwei (an L1) and 0.01 gwei (an L2) at the live Chainlink ETH price; bond carrying cost is taken as zero.',
    'Live execution cost compares each kept plan\'s fills with the Chainlink round in effect at each fill (pool fee, price impact, and any gap between the pool and Chainlink), weighted by fill size; a second figure uses the Chainlink rate at check-in and so also includes the market\'s move before the fill.',
    'Live LP figures cover bonded flow: Oath-lane fees plus donated forfeits and check-in fees, minus each kept plan\'s recorded markout times its fill value (a negative markout cost means the price moved against the trader afterwards, which LPs gain).',
  ],
  controlled: { frontRun, frontRunFees: { withoutFrontBps: need('results.frontrun.without.frontFeeBps'), withFrontBps: need('results.frontrun.with.frontFeeBps'),
    withBackBps: need('results.frontrun.with.backFeeBps'), withoutAgentBps: need('results.frontrun.without.agentFeeBps'), withAgentBps: need('results.frontrun.with.agentFeeBps') },
  paired, leakBps: round(leakBps, 4), extraGas, breakEven },
  drills,
  live: liveResults,
};
writeFileSync('dashboard/dist/results.json', `${JSON.stringify(results, null, 2)}\n`);

// ---------------------------------------------------------------- docs/results.md
const n = (value, digits = 2) => (value === null || value === undefined ? '—' : round(value, digits).toLocaleString('en-US', { maximumFractionDigits: digits }));
const signed = value => (value > 0 ? `+${n(value)}` : n(value));
const rows = (head, body) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...body.map(r => `| ${r.join(' | ')} |`)].join('\n');
const md = [];
md.push('# Results', '');
md.push(`Generated ${results.generatedAt} by \`npm run results\` ([script](../scripts/results.mjs)). Every number is labelled by its source:`, '');
md.push('- **Controlled**: Foundry runs with the same order, price path and liquidity, with and without Oathbook ([test/Results.t.sol](../test/Results.t.sol), [test/LiquidityComparison.t.sol](../test/LiquidityComparison.t.sol)).');
md.push('- **Fork drill**: the published drills on a Sepolia fork, with a labelled scripted reference price.');
md.push(`- **Live**: the always-on Sepolia market priced by Chainlink${liveResults ? `, read at block ${liveResults.asOf.block} (${liveResults.asOf.time})` : ' (not read in this run)'}.`, '');
md.push('## Summary', '');
const r1 = frontRun[0]; const r3 = frontRun.find(r => r.depth === 3);
md.push(rows(['Measure', 'Without Oathbook', 'With Oathbook', 'Source'], [
  ['Front-runner profit, announced trade moves the pool ~2% (bps of its trade)', signed(r1.withoutProfitBps), signed(r1.withProfitBps), 'Controlled'],
  ['Front-runner profit, pool 3x deeper (bps)', signed(r3.withoutProfitBps), signed(r3.withProfitBps), 'Controlled'],
  ['Honest agent cost when front-run, 1x pool (bps vs reference)', n(r1.withoutAgentCostBps), n(r1.withAgentCostBps), 'Controlled'],
  ['Honest execution cost, no front-runner (bps vs reference)', n(paired.none.executionCostBps), `${n(paired.discount.executionCostBps)} (discount), ${n(paired.equalFee.executionCostBps)} (equal fee)`, 'Controlled'],
  ['Honest total cost including modelled gas (bps)', n(paired.none.traderCostBps), n(paired.discount.traderCostBps), 'Controlled'],
  ['LP net after markout, before gas (bps of LP capital)', n(paired.none.lpNetBeforeGasBps), n(paired.discount.lpNetBeforeGasBps), 'Controlled'],
  ['LP net after markout and modelled gas (bps of LP capital)', n(paired.none.lpNetBps), n(paired.discount.lpNetBps), 'Controlled'],
  ['Pre-window drift on an unhooked pool (leakBps)', '—', n(leakBps, 3), 'Controlled'],
  ...(liveResults ? [
    ...(liveResults.honestCost.n ? [
      ...(liveResults.honestCost.sinceArbitrageFix.n ? [['Kept plans filled after the arbitrage fixes: cost vs Chainlink at fill (bps)', '—',
        `mean ${n(liveResults.honestCost.sinceArbitrageFix.meanBps)} over ${liveResults.honestCost.sinceArbitrageFix.n} (the T0 fee is 30)`, 'Live']] : []),
      ['Kept plans, all fills: execution cost vs Chainlink at each fill (bps)', '—', `mean ${n(liveResults.honestCost.atFill.meanBps)} over ${liveResults.honestCost.n} plans (range ${n(liveResults.honestCost.atFill.minBps)} to ${n(liveResults.honestCost.atFill.maxBps)})`, 'Live'],
      ['Kept plans: cost vs Chainlink at check-in, incl. market moves (bps)', '—', `mean ${n(liveResults.honestCost.atCheckIn.meanBps)} (range ${n(liveResults.honestCost.atCheckIn.minBps)} to ${n(liveResults.honestCost.atCheckIn.maxBps)})`, 'Live'],
    ] : []),
    ['Bonded flow: LP fees + donations - markout cost (oUSD)', '—', `${n(liveResults.lp.oathLaneFeesUsd, 4)} + ${n(liveResults.lp.donatedUsd, 4)} - (${n(liveResults.lp.bondedMarkoutCostUsd, 4)}) = ${n(liveResults.lp.bondedNetUsd, 4)}`, 'Live'],
  ] : []),
]), '');
md.push('Reading the front-run rows: the front-run lane charges a same-direction copy 60 bps instead of 30, and buying back toward the reference pays the normal 30. That costs the front-runner the extra fee on every attempt. When an announced trade moves a thin pool by about 2%, front-running still pays, just less. In a pool about 3x deeper it turns from a small profit into a loss. The surcharge is a fee, not a ban.', '');
md.push('## Front-runner profit by pool depth (controlled)', '');
md.push(rows(['Pool depth', 'Front-runner, plain 0.3% pool', 'Front-runner, Oathbook', 'Honest agent cost, plain', 'Honest agent cost, Oathbook'],
  frontRun.map(r => [`${r.depth}x`, `${signed(r.withoutProfitBps)} bps`, `${signed(r.withProfitBps)} bps`, `${n(r.withoutAgentCostBps)} bps`, `${n(r.withAgentCostBps)} bps`])), '');
md.push(`Fees charged: front-run ${results.controlled.frontRunFees.withoutFrontBps} bps on the plain pool, ${results.controlled.frontRunFees.withFrontBps} bps on Oathbook (front-run lane); buy-back ${results.controlled.frontRunFees.withBackBps} bps; the honest agent ${results.controlled.frontRunFees.withoutAgentBps} bps plain, ${results.controlled.frontRunFees.withAgentBps} bps in the Oath lane.`, '');
md.push('## Paired runs: honest trader and LP (controlled)', '');
md.push(rows(['Scenario', 'Fee', 'Execution cost', 'Total cost with modelled gas', 'LP net before gas', 'LP net after gas', 'Trader gas', 'LP gas'],
  [['No announcement', paired.none], ['Announcement, equal fee', paired.equalFee], ['Announcement, discount', paired.discount]].map(([name, r]) =>
    [name, `${r.feeBps} bps`, `${n(r.executionCostBps)} bps`, `${n(r.traderCostBps)} bps`, `${n(r.lpNetBeforeGasBps)} bps`, `${n(r.lpNetBps)} bps`, r.traderGas.toLocaleString('en-US'), r.lpGas.toLocaleString('en-US')])), '');
md.push('Announcing improves the fill (the reactive LP prepares and the Oath lane is cheaper) but adds check-in and settlement gas. On a 10-token trade that gas outweighs the saving, which is why the break-even size matters.', '');
md.push('## Break-even trade size', '');
md.push(rows(['Tier', 'Fee saving', 'Controlled, flat outside price (tokens)', 'Controlled, with measured leak (tokens)', 'Live gas at 20 gwei, with leak (USD)', 'Live gas at 0.01 gwei, with leak (USD)'],
  breakEven.map(r => [r.tier, `${r.savingBps} bps`, r.controlledFlat ? n(r.controlledFlat, 0) : 'never', r.controlledWithLeak ? n(r.controlledWithLeak, 0) : 'never',
    r.l1WithLeakUsd ? n(r.l1WithLeakUsd, 0) : (liveResults ? 'never' : '—'), r.l2WithLeakUsd ? n(r.l2WithLeakUsd, 2) : (liveResults ? 'never' : '—')])), '');
md.push(`S* = extra gas cost / (fee saving - 2 bps check-in - leak). Controlled extra gas: ${extraGas.toLocaleString('en-US')} units. ${liveResults ? `Live commit + settle gas: ${liveExtraGas.toLocaleString('en-US')} units; ETH at $${n(liveResults.ethUsd)} (Chainlink).` : ''} T0 has no discount, so announcing at T0 always costs money.`, '');
md.push('## Gas and fee per lane', '');
const laneRows = [];
for (const [source, lanesOf] of [['Fork drill v2', drills.v2.lanes], ['Fork drill v3', drills.v3.lanes], ...(liveResults ? [['Live', liveResults.lanes]] : [])]) {
  for (const lane of lanesOf) laneRows.push([source, lane.lane, String(lane.swaps), `${lane.feeBps.join(' / ')} bps`, lane.averageGas.toLocaleString('en-US')]);
}
md.push(rows(['Source', 'Lane', 'Swaps', 'Fee', 'Average gas per swap transaction'], laneRows), '');
md.push('Gas is per transaction and includes the router and, for agents, the window checkpoint where it happens in the same call.', '');
md.push('## Outcomes', '');
md.push('Settled bonds only. Scenes that never reach settlement (the tight limit rejected at check-in, the surcharged copycat, arbitrage) appear in the lane table above and in the fleet drill scenes on the dashboard.', '');
md.push(rows(['Source', 'Scenario', 'Outcome'], [
  ...drills.v2.outcomes.map(o => ['Fork drill v2', o.scenario, o.outcome]),
  ...drills.v3.outcomes.map(o => ['Fork drill v3', o.scenario, o.outcome]),
]), '');
if (liveResults?.honestCost.n) {
  md.push('### Live kept plans', '');
  md.push(rows(['Trader', 'First fill (UTC)', 'Cost vs Chainlink at fill', 'Cost vs Chainlink at check-in'],
    liveResults.honestCost.each.map(c => [c.who, c.filledAt.slice(0, 16).replace('T', ' '), `${n(c.atFillBps)} bps`, `${n(c.atCheckInBps)} bps`])), '');
  md.push('A cost far above the pool fee means the pool had not yet followed a Chainlink move when the plan filled. Before the always-on loop started (5 December, about 17:10 UTC) the bots ran only when started by hand, and until about 18:15 UTC each arbitrage swap was capped at 3 oWETH, so pools lagged Chainlink by a few percent. The two guest fills at 18:31 came 12 seconds after Chainlink published a 1.5% move, before the next arbitrage run: against Chainlink at check-in they cost about the 30 bps fee. Since about 19:00 UTC arbitrage runs every 2 minutes.', '');
}
if (liveResults) {
  md.push(`Live market since block ${liveResults.since.block}: ${liveResults.plans.total} bonded plans (${liveResults.plans.guests} by guests): ` +
    `${liveResults.plans.Kept} kept, ${liveResults.plans.Forfeited} forfeited, ${liveResults.plans.Excused} excused, ${liveResults.plans['Neutral refund']} neutral refunds, ${liveResults.plans.Pending} pending. ` +
    `${liveResults.markout.n} markouts recorded, mean ${n(liveResults.markout.meanBps)} bps. Forfeits and check-in fees donated to LPs: ${n(liveResults.lp.donatedUsd, 4)} oUSD.`, '');
}
md.push('## Assumptions', '', ...results.assumptions.map(a => `- ${a}`), '');
writeFileSync('docs/results.md', md.join('\n'));
console.log(`Wrote dashboard/dist/results.json and docs/results.md${liveResults ? ` (live as of block ${liveResults.asOf.block})` : ' (no live read)'}.`);
console.table(frontRun);
if (liveResults) console.log(JSON.stringify({ plans: liveResults.plans, honestCost: liveResults.honestCost, lp: liveResults.lp, gas: liveResults.gas }, null, 2));
