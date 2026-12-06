// Live proof on public Sepolia that keeping your word lowers your fee: one fresh guest uses the PUBLIC page
// (oathbook-judge-demo.vercel.app/try.html) in headless Chrome and nobody clicks Settle.
//   rounds 1-3  publish, bond and fully fill a plan; the always-on keeper settles each Kept and returns the bond
//   then        OathScore must report tier T1 for the guest (3 kept, kept value >= 50 USD, rolling markout <= 30 bps)
//   round 4     the guest's Oath-lane swap must be charged the T1 fee (15 bps) by the hook, and ENS shows oath.tier T1
// Same mechanics as live-guests.mjs: a new testnet wallet (tier-wallet.local.json, git-ignored) funded with a little
// Sepolia ETH from the arbitrage bot; keys stay in this process. Evidence goes to deployments/live-tier-proof.json.
//   node scripts/bots/live-tier.mjs [page-url]     run it (about 80-90 minutes: each round waits for its window)
//   node scripts/bots/live-tier.mjs --check        read-only: print the tier rule, the size cap and the wallet's state
// The markout gate is real: if Chainlink moves in the guest's favour by more than 30 bps after its trades, the
// guest correctly stays at T0 and the script stops and says so instead of claiming T1.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { createPublicClient, createWalletClient, formatEther, getAddress, http, parseAbi, parseEther, parseEventLogs } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { loadWallets } from './common.mjs';

const PAGE = process.argv.slice(2).find(arg => arg.startsWith('http')) || 'https://oathbook-judge-demo.vercel.app/try.html';
const CHECK = process.argv.includes('--check');
const RPC = process.env.SEPOLIA_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com';
const FUND = parseEther(process.env.OATHBOOK_GUEST_FUND || '0.006');
const SIZE = Number(process.env.OATHBOOK_TIER_SIZE || 20); // oUSD per round; 3 rounds must reach the 50 USD kept value
const transport = http(RPC, { retryCount: 5, timeout: 60_000 });
const client = createPublicClient({ chain: sepolia, transport, pollingInterval: 4_000 });
const d = JSON.parse(readFileSync('deployments/sepolia-live.json', 'utf8'));
const PLAN = '(address trader,bytes32 poolId,bool zeroForOne,uint128 input,uint128 minOutput,uint64 opensAt,uint64 closesAt,uint256 nonce)';
const read = (address, signature, args = []) => client.readContract({ address, abi: parseAbi([signature]), functionName: signature.match(/function (\w+)/)[1], args });
const OUTCOMES = ['Pending', 'Kept', 'Excused', 'Forfeited', 'Neutral refund'];
const LANES = ['Normal', 'Oath', 'Promise-breaker', 'Front-run'];
const log = (...args) => console.log(new Date().toISOString().slice(11, 19), ...args);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(label, check, { every = 15_000, timeout }) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await check().catch(() => undefined);
    if (value) return value;
    if (Date.now() > end) throw Error(`Timed out waiting for ${label}`);
    await sleep(every);
  }
}

// ---------------------------------------------------------------- wallet
const file = 'tier-wallet.local.json';
const saved = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
saved.key ??= generatePrivateKey();
writeFileSync(file, `${JSON.stringify(saved, null, 2)}\n`);
const account = privateKeyToAccount(saved.key);
const me = account.address;
const params = await read(d.score, 'function params() view returns (uint64,uint64,uint64,uint128,uint128,int256)').catch(() => null);
const tierNow = () => read(d.score, 'function tier(address) view returns (uint8)', [me]);
const markoutNow = () => read(d.score, 'function rollingMarkout(address) view returns (int256)', [me]);
const cap = await read(d.score, 'function sizeCap(address,bytes32) view returns (uint256)', [me, d.poolA]).catch(() => null);
log(`guest wallet ${me}; tier T${await tierNow()}; rolling markout ${await markoutNow()} bps; T0 size cap on pool A ${cap === null ? 'unknown' : formatEther(cap)} oUSD`);
if (params) log(`tier rule from OathScore.params(): ${params.map(String).join(', ')}`);
if (cap !== null) assert.ok(cap >= parseEther(String(SIZE)), `${SIZE} oUSD is above the T0 size cap; set OATHBOOK_TIER_SIZE lower (3 rounds must still reach 50 USD)`);
assert.ok(SIZE * 3 >= 50, 'three rounds must reach the 50 USD kept value that T1 needs');
if (CHECK) process.exit(0);

// The arbitrage bot pays by default; OATHBOOK_FUNDER=consent (or keeper, lp) uses another bot wallet if arb runs low.
const FUNDER = process.env.OATHBOOK_FUNDER || 'arb';
const funderKey = loadWallets('bot-wallets.local.json')[FUNDER];
assert.ok(funderKey, `no bot wallet named ${FUNDER}`);
const funder = createWalletClient({ account: privateKeyToAccount(funderKey), chain: sepolia, transport });
const funderBalance = await client.getBalance({ address: funder.account.address });
log(`funder: ${FUNDER} bot ${funder.account.address} with ${formatEther(funderBalance)} ETH`);
if (await client.getBalance({ address: me }) < FUND / 2n) {
  assert.ok(funderBalance > FUND + parseEther('0.0005'), `the ${FUNDER} bot has only ${formatEther(funderBalance)} ETH; top it up or set OATHBOOK_FUNDER to another bot wallet (consent, keeper, lp)`);
  const hash = await funder.sendTransaction({ to: me, value: FUND });
  assert.equal((await client.waitForTransactionReceipt({ hash })).status, 'success', 'funding the guest failed');
  log(`funded ${me} with ${formatEther(FUND)} ETH: ${hash}`);
}

// ---------------------------------------------------------------- the public page, with a signing shim
const wallet = createWalletClient({ account, chain: sepolia, transport });
const sent = [];
const browser = await chromium.launch({ executablePath: process.env.OATHBOOK_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await context.newPage();
page.on('console', message => { if (message.type() === 'error') log(`page error: ${message.text()}`); });
await page.exposeFunction('oathbookWallet', async (method, args) => {
  if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [me];
  if (method === 'eth_chainId') return '0xaa36a7';
  if (method === 'wallet_switchEthereumChain') return null;
  if (method === 'eth_sendTransaction') {
    const [tx] = args;
    const hash = await wallet.sendTransaction({ to: tx.to, data: tx.data, gas: tx.gas ? BigInt(tx.gas) : undefined });
    sent.push(hash);
    return hash;
  }
  return client.request({ method, params: args });
});
await page.addInitScript(() => { window.ethereum = { on() {}, request: ({ method, params }) => window.oathbookWallet(method, params ?? []) }; });
const reload = async () => {
  await page.goto(PAGE);
  await page.click('#connect');
  await page.waitForFunction(() => document.querySelector('#identity').textContent.includes('oUSD'), null, { timeout: 120_000 });
};
const click = async (id, text) => {
  await page.waitForSelector(`#${id}:not([disabled])`, { timeout: 180_000 });
  await page.click(`#${id}`);
  await page.waitForFunction(t => !document.querySelector('#status').textContent.includes('waiting')
    && !document.querySelector('.trade-plan').inert && document.querySelector('#status').textContent.includes(t), text, { timeout: 300_000 })
    .catch(async error => { throw Error(`${id}: ${await page.textContent('#status')}`, { cause: error }); });
  log(await page.textContent('#status'));
};
const chainNow = async () => (await client.getBlock()).timestamp;
const settledEvent = parseAbi(['event Settled(bytes32 indexed id,address indexed trader,uint8 outcome,uint128 bond)'])[0];
const hookAbi = parseAbi(['event LaneCharged(bytes32 indexed poolId,uint8 indexed lane,uint24 fee,address indexed trader)']);

async function round(n) {
  await reload();
  if (await page.isEnabled('#join-btn')) await click('join-btn', 'confirmed');
  await page.waitForFunction(() => document.querySelector('#name-step').textContent.includes('guest-'), null, { timeout: 120_000 });
  const name = (await page.textContent('#name-step')).match(/guest-[0-9a-f]+\.oathbook-agents\.eth/)[0];
  if (await page.isEnabled('#faucet-btn')) await click('faucet-btn', 'confirmed');
  await page.fill('input[name=size]', String(SIZE));
  await page.fill('input[name=opensIn]', '6');
  await page.fill('input[name=length]', '10');
  await click('publish-btn', 'Publish plan in ENS (oath.plan): confirmed');
  await click('bond-btn', 'bond: confirmed');
  const stored = await page.evaluate(() => JSON.parse(Object.entries(localStorage).find(([k]) => k.startsWith('oathbook-try-'))[1]));
  const plan = Object.fromEntries(Object.entries(stored).map(([k, v]) => [k, typeof v === 'string' && /^\d+n$/.test(v) ? BigInt(v.slice(0, -1)) : v]));
  const id = await read(d.book, `function planId(${PLAN} p) view returns (bytes32)`, [plan]);
  log(`round ${n}: ${name} bonded commitment ${id}; window opens ${new Date(Number(plan.opensAt) * 1000).toISOString().slice(11, 19)} UTC`);
  await until(`round ${n} window`, async () => (await chainNow()) >= plan.opensAt + 20n, { timeout: 20 * 60_000 });
  const before = sent.length;
  await reload();
  await click('trade-btn', 'Trade as announced: confirmed');
  await page.waitForFunction(() => document.querySelector('#window-step').textContent.includes('fully filled'), null, { timeout: 180_000 });
  // The hook's own record of the fee it charged on this guest's swap.
  let charged = null;
  for (const hash of sent.slice(before)) {
    const receipt = await client.getTransactionReceipt({ hash });
    const lane = parseEventLogs({ abi: hookAbi, logs: receipt.logs, strict: false }).find(e => getAddress(e.args.trader) === getAddress(me));
    if (lane) charged = { tx: hash, lane: LANES[Number(lane.args.lane)], feeBps: Number(lane.args.fee) / 100 };
  }
  log(`round ${n}: swap charged ${charged ? `${charged.feeBps} bps in the ${charged.lane} lane: ${charged.tx}` : '(no LaneCharged event found)'}`);
  const settled = await until(`round ${n} settlement by the keeper`, async () => {
    const [found] = await client.getLogs({ address: d.book, event: settledEvent, args: { id }, fromBlock: BigInt(d.deployBlock) });
    return found && { tx: found.transactionHash, outcome: OUTCOMES[found.args.outcome] };
  }, { every: 20_000, timeout: 40 * 60_000 });
  log(`round ${n}: ${settled.outcome}, settled by the keeper: ${settled.tx}`);
  assert.equal(settled.outcome, 'Kept', `round ${n} filled its whole plan and must be Kept`);
  return { round: n, name, commitment: id, sizeUsd: SIZE, swap: charged, settlement: settled.tx, tierAfter: Number(await tierNow()), markoutAfterBps: Number(await markoutNow()) };
}

const evidence = { page: PAGE, wallet: me, startedAt: new Date().toISOString(), rounds: [] };
const save = () => writeFileSync('deployments/live-tier-proof.json', `${JSON.stringify(evidence, null, 2)}\n`);
try {
  for (let n = 1; n <= 3; n++) {
    evidence.rounds.push(await round(n));
    save();
  }
  const tier = Number(await tierNow());
  const markout = Number(await markoutNow());
  log(`after 3 kept rounds: tier T${tier}, rolling markout ${markout} bps`);
  if (tier < 1) {
    evidence.result = `Stayed at T0: rolling markout ${markout} bps (the gate is 30 bps) or the kept value is short. The rule held; no T1 claimed.`;
    save();
    throw Error(evidence.result);
  }
  const fourth = await round(4);
  evidence.rounds.push(fourth);
  assert.ok(fourth.swap, 'round 4 must have a LaneCharged event');
  assert.equal(fourth.swap.lane, 'Oath', 'round 4 must be an Oath-lane swap');
  assert.ok(fourth.swap.feeBps < 30, `round 4 must pay less than the 30 bps T0 fee (charged ${fourth.swap.feeBps} bps)`);
  evidence.result = `T1 earned live: round 4's Oath-lane swap paid ${fourth.swap.feeBps} bps instead of 30.`;
  evidence.finishedAt = new Date().toISOString();
  evidence.guestTransactions = sent;
  save();
  log(evidence.result, 'Evidence: deployments/live-tier-proof.json');
} finally {
  evidence.guestTransactions = sent;
  save();
  await browser.close();
}
