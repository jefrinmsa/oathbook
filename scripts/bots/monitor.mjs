// Read-only watch of the live market while nobody touches it: every minute it samples Chainlink ETH/USD and both
// pools' prices, and at the end lists every commitment and settlement in the period (who settled it, how long after
// the window closed). Evidence for the always-on bots: arbitrage keeping the pools on Chainlink, the agents trading,
// the keeper settling.
//   node scripts/bots/monitor.mjs [minutes=75] [out=deployments/live-monitor.json]
import { writeFileSync } from 'node:fs';
import { readFileSync } from 'node:fs';
import { createPublicClient, getAddress, http, parseAbi } from 'viem';
import { sepolia } from 'viem/chains';
import { AGGREGATOR, aggregatorAbi } from './common.mjs';

const minutes = Number(process.argv[2] ?? 75);
const out = process.argv[3] ?? 'deployments/live-monitor.json';
const d = JSON.parse(readFileSync('deployments/sepolia-live.json', 'utf8'));
const abi = JSON.parse(readFileSync('deployments/abi-live.json', 'utf8'));
const client = createPublicClient({ chain: sepolia, transport: http(process.env.SEPOLIA_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com', { retryCount: 5 }) });
const wethIs0 = getAddress(d.keyA.currency0) === getAddress(d.weth);
const roles = Object.fromEntries(['treasury', 'payroll', 'dca', 'consent', 'keeper', 'arb', 'lp'].map(r => [getAddress(d[`${r}Wallet`]), r]));
const startBlock = await client.getBlockNumber();
const startedAt = new Date().toISOString();
const samples = [];
const end = Date.now() + minutes * 60_000;
while (Date.now() < end) {
  try {
    const block = await client.getBlock();
    const [, answer, , updatedAt] = await client.readContract({ address: AGGREGATOR, abi: aggregatorAbi, functionName: 'latestRoundData', blockNumber: block.number });
    const chainlink = Number(answer) / 1e8;
    const pools = {};
    for (const [name, poolId] of [['A', d.poolA], ['B', d.poolB]]) {
      const rate = Number(await client.readContract({ address: d.hook, abi: abi.hook, functionName: 'poolRate', args: [poolId, true], blockNumber: block.number })) / 1e18;
      const usdPerEth = wethIs0 ? rate : 1 / rate;
      pools[name] = { price: Math.round(usdPerEth * 100) / 100, driftBps: Math.round((usdPerEth / chainlink - 1) * 1e5) / 10 };
    }
    samples.push({ time: new Date(Number(block.timestamp) * 1000).toISOString(), block: Number(block.number), chainlink,
      chainlinkUpdatedAt: new Date(Number(updatedAt) * 1000).toISOString(), pools });
    console.log(samples.at(-1).time.slice(11, 19), `Chainlink ${chainlink}`, `A ${pools.A.driftBps} bps`, `B ${pools.B.driftBps} bps`);
  } catch (error) { console.log('sample skipped:', error.shortMessage ?? error.message); }
  await new Promise(resolve => setTimeout(resolve, 60_000));
}

// Commitments and settlements during the watch.
const head = await client.getBlockNumber();
const ev = name => abi.book.find(item => item.type === 'event' && item.name === name);
const scan = async event => {
  const logs = [];
  for (let from = startBlock; from <= head; from += 5000n) logs.push(...await client.getLogs({ address: d.book, event, fromBlock: from, toBlock: from + 4999n > head ? head : from + 4999n }));
  return logs;
};
const [committed, settled, allCommitted] = await Promise.all([scan(ev('Committed')), scan(ev('Settled')),
  client.getLogs({ address: d.book, event: ev('Committed'), fromBlock: BigInt(d.deployBlock), toBlock: head })]);
const commitTx = new Map(allCommitted.map(log => [log.args.id, log.transactionHash]));
const timeOf = async number => (await client.getBlock({ blockNumber: number })).timestamp;
const settlements = [];
for (const log of settled) {
  const tx = await client.getTransaction({ hash: log.transactionHash });
  settlements.push({ trader: roles[getAddress(log.args.trader)] ?? `guest ${log.args.trader}`, commitment: log.args.id,
    outcome: ['Pending', 'Kept', 'Excused', 'Forfeited', 'Neutral refund'][log.args.outcome],
    settledBy: roles[getAddress(tx.from)] ?? tx.from, at: new Date(Number(await timeOf(log.blockNumber)) * 1000).toISOString(),
    tx: log.transactionHash, bondTx: commitTx.get(log.args.id) });
}
const drifts = samples.flatMap(s => [Math.abs(s.pools.A.driftBps), Math.abs(s.pools.B.driftBps)]);
// After each Chainlink update seen during the watch: how long until both pools were back within the 40 bps band.
const recoveries = [];
for (let i = 1; i < samples.length; i++) {
  if (samples[i].chainlinkUpdatedAt === samples[i - 1].chainlinkUpdatedAt) continue;
  const back = samples.slice(i).find(s => Math.abs(s.pools.A.driftBps) <= 40 && Math.abs(s.pools.B.driftBps) <= 40);
  recoveries.push({ chainlinkUpdatedAt: samples[i].chainlinkUpdatedAt, firstSeenDriftBps: samples[i].pools,
    backWithin40BpsAt: back?.time ?? null, minutes: back ? Math.round((Date.parse(back.time) - Date.parse(samples[i].chainlinkUpdatedAt)) / 6e3) / 10 : null });
}
const result = {
  startedAt, finishedAt: new Date().toISOString(), blocks: { from: Number(startBlock), to: Number(head) }, sampleEveryMinutes: 1,
  summary: { samples: samples.length, maxAbsDriftBps: Math.max(...drifts), withinFortyBpsShare: Math.round(drifts.filter(x => x <= 40).length / drifts.length * 1000) / 10,
    chainlinkUpdates: recoveries.length, commitments: committed.length, settlements: settlements.length,
    settledByKeeper: settlements.filter(s => s.settledBy === 'keeper').length },
  recoveries, settlements, commitments: committed.map(log => ({ trader: roles[getAddress(log.args.trader)] ?? `guest ${log.args.trader}`, commitment: log.args.id, tx: log.transactionHash })),
  samples,
};
writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify(result.summary), JSON.stringify(result.recoveries), JSON.stringify(result.settlements.map(({ trader, outcome, settledBy, at }) => ({ trader, outcome, settledBy, at }))));
