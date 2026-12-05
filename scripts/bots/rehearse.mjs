// Rehearses the live deployment and bot ticks on a loopback Anvil fork of Sepolia.
//   node scripts/bots/rehearse.mjs        (expects anvil --fork-url <sepolia> on 127.0.0.1:8545)
// Chainlink does not advance on a fork, so a mock aggregator (seeded with the real Sepolia ETH/USD answer)
// stands in and gets a new round whenever the rehearsal moves time forward.
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { createPublicClient, createWalletClient, encodeDeployData, http, parseAbi } from 'viem';
import { sepolia } from 'viem/chains';
import { AGGREGATOR, aggregatorAbi } from './common.mjs';

const rpc = process.env.OATHBOOK_DRILL_RPC || 'http://127.0.0.1:8545';
if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(rpc)) throw Error('The rehearsal only runs against a loopback Anvil fork.');
const transport = http(rpc);
const client = createPublicClient({ chain: sepolia, transport, pollingInterval: 200 });
const OWNER = '0x571d2B2d3568B9D25c629c0C223a15fEC31b9756';
await client.request({ method: 'anvil_impersonateAccount', params: [OWNER] });
await client.request({ method: 'anvil_setBalance', params: [OWNER, '0x56BC75E2D63100000'] });
const ownerW = createWalletClient({ account: OWNER, chain: sepolia, transport });
for (const file of ['deployments/fork-live.json', 'bot-wallets.fork.local.json']) rmSync(file, { force: true });

const mockA = JSON.parse(readFileSync('out/ChainlinkFeed.t.sol/MockAggregator.json'));
const [, realAnswer] = await client.readContract({ address: AGGREGATOR, abi: aggregatorAbi, functionName: 'latestRoundData' });
const deployHash = await ownerW.sendTransaction({ data: encodeDeployData({ abi: mockA.abi, bytecode: mockA.bytecode.object }) });
const mock = (await client.waitForTransactionReceipt({ hash: deployHash })).contractAddress;
const mockAbi = parseAbi(['function push(int256 answer,uint256 updatedAt) returns (uint80)']);
let answer = realAnswer;
async function round(factorBps = 10_000n) {
  answer = answer * factorBps / 10_000n;
  const { timestamp } = await client.getBlock();
  const hash = await ownerW.writeContract({ address: mock, abi: mockAbi, functionName: 'push', args: [answer, timestamp] });
  await client.waitForTransactionReceipt({ hash });
  console.log(`-- Chainlink round: ETH/USD ${Number(answer) / 1e8}`);
}
async function warp(seconds) {
  await client.request({ method: 'evm_increaseTime', params: [`0x${seconds.toString(16)}`] });
  await client.request({ method: 'evm_mine', params: [] });
}
// A fresh fork can reuse the same book address and deploy block, so each rehearsal gets its own tick cache.
const env = { ...process.env, OATHBOOK_TICK_CACHE: `.cache/tick-rehearsal-${Date.now()}.json`, OATHBOOK_DRILL_RPC: rpc, OATHBOOK_AGGREGATOR: mock, OATHBOOK_PLANNER: process.env.OATHBOOK_PLANNER ?? 'rules' };
const node = (...args) => execFileSync(process.execPath, args, { env, stdio: 'inherit' });
const tick = (label, ...roles) => { console.log(`\n==== tick: ${label}`); node('scripts/bots/tick.mjs', '--fork', 'deployments/fork-live.json', ...roles); };

await round();
console.log(`Mock aggregator ${mock}, seeded with Sepolia ETH/USD ${Number(realAnswer) / 1e8}`);
node('scripts/deploy-live.mjs', '--fork');

tick('agents announce and bond; LP reacts');
await warp(60); await round(10_200n);
tick('Chainlink moves +2%: arbitrage', 'arb');
await warp(15 * 60 + 30); await round();
tick('windows open: agents trade (treasury half via consented slice)');
await warp(600);
tick('treasury trades the rest');
await warp(2 * 3600); await round();
tick('windows closed: settle');
await warp(900); await round();
tick('markouts, ENS sync and roll-up');

const d = JSON.parse(readFileSync('deployments/fork-live.json'));
const abi = JSON.parse(readFileSync('deployments/abi-fork-live.json'));
const settled = await client.getLogs({ address: d.book, fromBlock: BigInt(d.deployBlock),
  event: abi.book.find(item => item.name === 'Settled') });
const text = (name, key) => client.getEnsText({ name, key, universalResolverAddress: '0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe' });
for (const role of ['treasury', 'payroll', 'dca']) {
  const name = `${role}.oathbook-agents.eth`;
  const results = settled.filter(log => log.args.trader.toLowerCase() === d[`${role}Wallet`].toLowerCase());
  assert.equal(results.length, 1, `${role} must have exactly one settlement`);
  assert.equal(Number(results[0].args.outcome), 1, `${role} must keep its trade`);
  const records = await Promise.all(['oath.status', 'oath.tier', 'oath.score', 'oath.markout'].map(key => text(name, key)));
  assert.equal(records[2], '1', `${role} score must reach ENS`);
  console.log(name, records);
}
console.log('oathbook-agents.eth oath.fleet', await text('oathbook-agents.eth', 'oath.fleet'));
const prepared = await client.getLogs({ address: d.lp, fromBlock: BigInt(d.deployBlock),
  event: parseAbi(['event Prepared(bytes32 indexed commitment,int24 lower,int24 upper,uint128 liquidity)'])[0] });
console.log(`Reactive LP prepared for ${prepared.length} announced plan(s) on pool A.`);
for (const role of ['treasury', 'payroll']) {
  const settlement = settled.find(log => log.args.trader.toLowerCase() === d[`${role}Wallet`].toLowerCase());
  assert.ok(prepared.some(log => log.args.commitment === settlement.args.id), `LP missed the ${role} commitment`);
}

// A falling market drains the arbitrage bot's oWETH (it sells oWETH to follow Chainlink down). Empty it, drop
// Chainlink 3%, and the next arbitrage tick must restock from the other bots and bring both pools back within 40 bps.
const erc20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function transfer(address,uint256) returns (bool)']);
const arbAddress = d.arbWallet;
await client.request({ method: 'anvil_impersonateAccount', params: [arbAddress] });
const drained = await client.readContract({ address: d.weth, abi: erc20, functionName: 'balanceOf', args: [arbAddress] });
await client.waitForTransactionReceipt({ hash: await createWalletClient({ account: arbAddress, chain: sepolia, transport })
  .writeContract({ address: d.weth, abi: erc20, functionName: 'transfer', args: [OWNER, drained] }) });
assert.equal(await client.readContract({ address: d.weth, abi: erc20, functionName: 'balanceOf', args: [arbAddress] }), 0n);
await warp(60); await round(9_700n);
tick('Chainlink falls 3% with the arbitrage bot out of oWETH', 'arb');
const hookAbi = abi.hook;
for (const poolId of [d.poolA, d.poolB]) {
  const [reference] = await client.readContract({ address: d.feed, abi: abi.feed, functionName: 'latest', args: [poolId, true] });
  const pool = await client.readContract({ address: d.hook, abi: hookAbi, functionName: 'poolRate', args: [poolId, true] });
  const drift = Number((pool - reference) * 10_000n / reference);
  console.log(`pool ${poolId.slice(0, 10)} after restocked arbitrage: ${drift} bps from Chainlink`);
  assert.ok(Math.abs(drift) <= 40, `pool ${poolId} must be back within 40 bps of Chainlink`);
}
console.log(`Rehearsal complete against ${d.book}.`);
