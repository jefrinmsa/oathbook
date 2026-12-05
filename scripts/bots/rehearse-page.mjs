// Drives dashboard/dist/try.html in headless Chrome against a loopback Anvil fork: a fresh wallet joins as a
// guest agent, claims faucet tokens, announces in ENS, bonds, trades in its window and settles.
//   node scripts/bots/rehearse-page.mjs     (expects a fresh anvil --fork-url <sepolia> on 127.0.0.1:8545)
// The page's wallet is a test shim that forwards to Anvil with an impersonated account.
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { chromium } from 'playwright-core';
import { createPublicClient, createWalletClient, encodeDeployData, http, parseAbi } from 'viem';
import { sepolia } from 'viem/chains';
import { AGGREGATOR, aggregatorAbi } from './common.mjs';

const rpc = 'http://127.0.0.1:8545';
const transport = http(rpc);
const client = createPublicClient({ chain: sepolia, transport, pollingInterval: 200 });
const OWNER = '0x571d2B2d3568B9D25c629c0C223a15fEC31b9756';
const GUEST = `0x${'0'.repeat(36)}beef`; // fresh, never named
for (const account of [OWNER, GUEST]) {
  await client.request({ method: 'anvil_impersonateAccount', params: [account] });
  await client.request({ method: 'anvil_setBalance', params: [account, '0x56BC75E2D63100000'] });
}
const ownerW = createWalletClient({ account: OWNER, chain: sepolia, transport });
for (const file of ['deployments/fork-live.json', 'bot-wallets.fork.local.json']) rmSync(file, { force: true });

// Mock Chainlink, seeded with the real Sepolia answer, advanced whenever time moves.
const mockA = JSON.parse(readFileSync('out/ChainlinkFeed.t.sol/MockAggregator.json'));
const [, answer] = await client.readContract({ address: AGGREGATOR, abi: aggregatorAbi, functionName: 'latestRoundData' });
const mock = (await client.waitForTransactionReceipt({ hash: await ownerW.sendTransaction({
  data: encodeDeployData({ abi: mockA.abi, bytecode: mockA.bytecode.object }) }) })).contractAddress;
async function round() {
  const { timestamp } = await client.getBlock();
  const hash = await ownerW.writeContract({ address: mock,
    abi: parseAbi(['function push(int256,uint256) returns (uint80)']), functionName: 'push', args: [answer, timestamp] });
  await client.request({ method: 'evm_mine', params: [] });
  const receipt = await client.getTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw Error('Test oracle update failed.');
}
async function warpTo(time) {
  await client.request({ method: 'evm_setNextBlockTimestamp', params: [`0x${BigInt(time).toString(16)}`] });
  await client.request({ method: 'evm_mine', params: [] });
  await round();
}
await round();
const env = { ...process.env, OATHBOOK_AGGREGATOR: mock, OATHBOOK_WRITE_DASHBOARD: 'dashboard/dist/live-fork.json' };
execFileSync(process.execPath, ['scripts/deploy-live.mjs', '--fork'], { env, stdio: 'inherit' });
const cfg = JSON.parse(readFileSync('dashboard/dist/live-fork.json'));

// Static server for dashboard/dist.
const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', json: 'application/json' };
const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://x').pathname.replace(/^\/$/, '/index.html');
  try {
    const body = await readFile(new URL(`../../dashboard/dist${path}`, import.meta.url));
    response.writeHead(200, { 'content-type': types[path.split('.').pop()] ?? 'text/plain' }).end(body);
  } catch { response.writeHead(404).end(); }
}).listen(4185, '127.0.0.1');

const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
page.on('console', message => { if (message.type() === 'error') console.log('page error:', message.text()); });
await page.addInitScript(({ rpcUrl, guest }) => {
  window.ethereum = {
    on() {},
    async request({ method, params }) {
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [guest];
      if (method === 'eth_chainId') return '0xaa36a7';
      if (method === 'wallet_switchEthereumChain') return null;
      const response = await fetch(rpcUrl, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
      const body = await response.json();
      if (body.error) throw Error(body.error.message);
      return body.result;
    },
  };
}, { rpcUrl: rpc, guest: GUEST });
const url = `http://127.0.0.1:4185/try.html?rpc=${encodeURIComponent(rpc)}&config=live-fork.json`;
const statusText = () => page.textContent('#status');
async function open() {
  await page.goto(url);
  await page.click('#connect');
  await page.waitForFunction(() => document.querySelector('#identity').textContent.includes('oUSD'));
}
async function click(id, until) {
  await page.waitForSelector(`#${id}:not([disabled])`, { timeout: 30_000 });
  await page.click(`#${id}`);
  await page.waitForFunction(text => !document.querySelector('#status').textContent.includes('waiting')
    && !document.querySelector('.trade-plan').inert
    && document.querySelector('#status').textContent.includes(text), until, { timeout: 60_000 })
    .catch(async error => { throw Error(`${id}: ${await statusText()}`, { cause: error }); });
  console.log(`${id}: ${await statusText()}`);
}

await open();
console.log('market:', await page.textContent('#chainlink-price'), await page.textContent('#pool-a-price'));
await click('join-btn', 'confirmed');
await page.waitForFunction(() => document.querySelector('#name-step').textContent.includes('guest-'));
console.log(await page.textContent('#name-step'));
await click('faucet-btn', 'Claim 1 oWETH: confirmed');
await page.fill('input[name=opensIn]', '3');
await page.fill('input[name=length]', '10');
await click('publish-btn', 'Publish plan in ENS (oath.plan): confirmed');
if (await page.isEnabled('#trade-btn')) throw Error('Trading enabled before bond confirmation.');
const stale = await page.evaluate(() => JSON.parse(Object.entries(localStorage).find(([k]) => k.startsWith('oathbook-try-'))[1]));
await warpTo(BigInt(stale.opensAt.slice(0, -1)) + 1n);
await open();
await page.waitForFunction(() => document.querySelector('#bond-step').textContent.includes('Too late'));
if (await page.isEnabled('#trade-btn') || await page.isEnabled('#bond-btn')) throw Error('Expired unbonded plan still actionable.');
await page.fill('input[name=opensIn]', '3');
await page.fill('input[name=length]', '10');
await click('publish-btn', 'Publish plan in ENS (oath.plan): confirmed');
await click('bond-btn', 'Post 1.00 oUSD bond: confirmed');
await page.waitForFunction(() => document.querySelector('#bond-step').textContent.includes('Bond confirmed for commitment'));
const plan = await page.evaluate(() => JSON.parse(Object.entries(localStorage).find(([k]) => k.startsWith('oathbook-try-'))[1]));
const opensAt = BigInt(plan.opensAt.slice(0, -1));
const closesAt = BigInt(plan.closesAt.slice(0, -1));
await warpTo(opensAt + 30n);
await open();
await page.fill('#reverse-amount', '0.001');
await click('break-btn', 'Trade against my plan: confirmed');
await page.fill('#slice-amount', '7.5');
await click('trade-btn', 'Trade as announced: confirmed');
await page.waitForFunction(() => document.querySelector('#window-step').textContent.includes('12.5 oUSD'));
await page.fill('#slice-amount', '13');
await page.click('#trade-btn');
await page.waitForFunction(() => document.querySelector('#status').textContent.includes('exceeds'));
await page.fill('#slice-amount', '12.5');
await click('trade-btn', 'Trade as announced: confirmed');
await page.waitForFunction(() => document.querySelector('#trade-btn').disabled && document.querySelector('#window-step').textContent.includes('fully filled'));
await warpTo(closesAt + 5n);
await open();
const guestUsd = () => client.readContract({ address: cfg.usd,
  abi: parseAbi(['function balanceOf(address) view returns (uint256)']),
  functionName: 'balanceOf', args: [GUEST] });
const beforeRefund = await guestUsd();
const committedId = await client.readContract({ address: cfg.book,
  abi: JSON.parse(readFileSync('deployments/abi-fork-live.json')).book,
  functionName: 'planId', args: [Object.fromEntries(Object.entries(plan).map(([key, value]) =>
    [key, typeof value === 'string' && /^\d+n$/.test(value) ? BigInt(value.slice(0, -1)) : value]))] });
const bond = await client.readContract({ address: cfg.book,
  abi: parseAbi(['function bondOf(bytes32) view returns (uint128)']), functionName: 'bondOf', args: [committedId] });
execFileSync(process.execPath, ['scripts/bots/tick.mjs', '--fork', 'deployments/fork-live.json', 'keeper'], { env, stdio: 'inherit' });
if (bond === 0n || await guestUsd() !== beforeRefund + bond) throw Error('Keeper did not return the full guest bond.');
await open();
await page.waitForFunction(() => document.querySelector('#settle-step').textContent.includes('Settled'));
console.log(await page.textContent('#settle-step'));
await open();
await page.waitForFunction(() => ['Promise-breaker', 'Kept', 'you (guest-'].every(text => document.querySelector('#activity-list').textContent.includes(text)), null, { timeout: 60_000 });
await page.waitForFunction(() => document.querySelector('#agents-table').textContent.includes('guest-'), null, { timeout: 60_000 });
console.log('activity:', (await page.textContent('#activity-list')).replace(/\s+/g, ' ').slice(0, 400));
console.log('agents:', (await page.textContent('#agents-table')).replace(/\s+/g, ' ').slice(0, 400));
await page.setViewportSize({ width: 390, height: 844 });
await page.screenshot({ path: process.env.OATHBOOK_SCREENSHOT || 'try-page.png', fullPage: true });
await browser.close();
server.close();
console.log('Page rehearsal passed.');
