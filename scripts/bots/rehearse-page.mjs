// Drives dashboard/dist/try.html in headless Chrome against a loopback Anvil fork, with the keeper and the
// reactive LP running as they do live (scripts/bots/tick.mjs). Nobody clicks "Settle":
//   guest A  joins, claims tokens, announces in ENS, bonds, sees the LP prepare, trades against and then with its
//            plan, and the keeper settles it Kept and returns the exact bond to the same wallet;
//   guest B  a second fresh wallet repeats the kept flow independently;
//   guest C  bonds, misses its window, and no Chainlink round arrives within the grace: neutral refund;
//   guest D  bonds and misses its window; Chainlink did not pass its limit, so the bond is forfeited, queued for
//            pool A's LPs and donated to them by the keeper's poke.
// For each guest the commitment panel must show the outcome, why, where the bond went, and linked receipts.
//   OATHBOOK_DRILL_RPC=http://127.0.0.1:8547 node scripts/bots/rehearse-page.mjs
//   (expects a fresh anvil --fork-url <sepolia> --chain-id 11155111 on that port; default 8545)
// The page's wallet is a test shim that forwards to Anvil with an impersonated account.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { chromium } from 'playwright-core';
import { createPublicClient, createWalletClient, encodeDeployData, http, parseAbi } from 'viem';
import { sepolia } from 'viem/chains';
import { AGGREGATOR, aggregatorAbi } from './common.mjs';

const rpc = process.env.OATHBOOK_DRILL_RPC || 'http://127.0.0.1:8545';
if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(rpc)) throw Error('The page rehearsal only runs against a loopback Anvil fork.');
const transport = http(rpc);
const client = createPublicClient({ chain: sepolia, transport, pollingInterval: 200 });
const OWNER = '0x571d2B2d3568B9D25c629c0C223a15fEC31b9756';
const GUESTS = { A: `0x${'0'.repeat(36)}beef`, B: `0x${'0'.repeat(36)}cafe`, C: `0x${'0'.repeat(36)}f00d`, D: `0x${'0'.repeat(36)}dead` };
for (const account of [OWNER, ...Object.values(GUESTS)]) {
  await client.request({ method: 'anvil_impersonateAccount', params: [account] });
  await client.request({ method: 'anvil_setBalance', params: [account, '0x56BC75E2D63100000'] });
}
const ownerW = createWalletClient({ account: OWNER, chain: sepolia, transport });
for (const file of ['deployments/fork-live.json', 'bot-wallets.fork.local.json']) rmSync(file, { force: true });

// Mock Chainlink, seeded with the real Sepolia answer. A round is pushed only when the rehearsal says so.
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
async function warpTo(time, { chainlink = true } = {}) {
  await client.request({ method: 'evm_setNextBlockTimestamp', params: [`0x${BigInt(time).toString(16)}`] });
  await client.request({ method: 'evm_mine', params: [] });
  if (chainlink) await round();
}
await round();
// A fresh fork can reuse the same book address and deploy block, so each rehearsal gets its own tick cache.
const env = { ...process.env, OATHBOOK_TICK_CACHE: `.cache/tick-page-${Date.now()}.json`, OATHBOOK_DRILL_RPC: rpc, OATHBOOK_AGGREGATOR: mock, OATHBOOK_WRITE_DASHBOARD: 'dashboard/dist/live-fork.json' };
execFileSync(process.execPath, ['scripts/deploy-live.mjs', '--fork'], { env, stdio: 'inherit' });
const cfg = JSON.parse(readFileSync('dashboard/dist/live-fork.json'));
const abi = JSON.parse(readFileSync('deployments/abi-fork-live.json'));
assert.ok(cfg.lp && cfg.bots?.keeper, 'The page config must name the LP contract and the keeper wallet.');
const bots = (...roles) => {
  console.log(`-- bots: ${roles.join(' ') || 'full tick'}`);
  execFileSync(process.execPath, ['scripts/bots/tick.mjs', '--fork', 'deployments/fork-live.json', ...roles], { env, stdio: 'inherit' });
};
const read = (address, signature, args) => client.readContract({ address, abi: parseAbi([signature]), functionName: signature.match(/function (\w+)/)[1], args });
const usdOf = who => read(cfg.usd, 'function balanceOf(address) view returns (uint256)', [who]);
const toPlan = stored => Object.fromEntries(Object.entries(stored).map(([key, value]) =>
  [key, typeof value === 'string' && /^\d+n$/.test(value) ? BigInt(value.slice(0, -1)) : value]));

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
const url = `http://127.0.0.1:4185/try.html?rpc=${encodeURIComponent(rpc)}&config=live-fork.json`;

/** One fresh browser profile per guest wallet, so nothing is shared between them but the chain. */
async function guest(label) {
  const address = GUESTS[label];
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.on('console', message => { if (message.type() === 'error') console.log(`[${label}] page error:`, message.text()); });
  await page.addInitScript(({ rpcUrl, account }) => {
    window.ethereum = {
      on() {},
      async request({ method, params }) {
        if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [account];
        if (method === 'eth_chainId') return '0xaa36a7';
        if (method === 'wallet_switchEthereumChain') return null;
        const response = await fetch(rpcUrl, { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
        const body = await response.json();
        if (body.error) throw Error(body.error.message);
        return body.result;
      },
    };
  }, { rpcUrl: rpc, account: address });
  const g = {
    label, address, page,
    async open() {
      await page.goto(url);
      await page.click('#connect');
      await page.waitForFunction(() => document.querySelector('#identity').textContent.includes('oUSD'));
    },
    async click(id, until) {
      await page.waitForSelector(`#${id}:not([disabled])`, { timeout: 30_000 });
      await page.click(`#${id}`);
      await page.waitForFunction(text => !document.querySelector('#status').textContent.includes('waiting')
        && !document.querySelector('.trade-plan').inert
        && document.querySelector('#status').textContent.includes(text), until, { timeout: 60_000 })
        .catch(async error => { throw Error(`[${label}] ${id}: ${await page.textContent('#status')}`, { cause: error }); });
      console.log(`[${label}] ${id}: ${await page.textContent('#status')}`);
    },
    async plan() {
      return toPlan(await page.evaluate(() => JSON.parse(Object.entries(localStorage).find(([k]) => k.startsWith('oathbook-try-'))[1])));
    },
    async onboard() {
      await g.open();
      await g.click('join-btn', 'confirmed');
      await page.waitForFunction(() => document.querySelector('#name-step').textContent.includes('guest-'));
      await g.click('faucet-btn', 'Claim 1 oWETH: confirmed');
    },
    async announceAndBond({ size = '20', opensIn = '5', length = '10' } = {}) {
      await page.fill('input[name=size]', size);
      await page.fill('input[name=opensIn]', opensIn);
      await page.fill('input[name=length]', length);
      await g.click('publish-btn', 'Publish plan in ENS (oath.plan): confirmed');
      await g.click('bond-btn', 'bond: confirmed');
      await page.waitForFunction(() => document.querySelector('#bond-step').textContent.includes('Bond confirmed for commitment'));
      const plan = await g.plan();
      plan.id = await read(cfg.book, `function planId(${'(address trader,bytes32 poolId,bool zeroForOne,uint128 input,uint128 minOutput,uint64 opensAt,uint64 closesAt,uint256 nonce)'} p) view returns (bytes32)`, [plan]);
      plan.bond = await read(cfg.book, 'function bondOf(bytes32) view returns (uint128)', [plan.id]);
      assert.ok(plan.bond > 0n, `[${label}] bond must be held`);
      return plan;
    },
    /** Reloads and waits until the commitment panel contains every expected text. */
    async panel(...expected) {
      await g.open();
      await page.waitForFunction(texts => texts.every(text => document.querySelector('#commitment-view').textContent.includes(text)),
        expected, { timeout: 60_000 }).catch(async error => {
        throw Error(`[${label}] panel lacks ${JSON.stringify(expected)}: ${(await page.textContent('#commitment-view')).replace(/\s+/g, ' ')}`, { cause: error });
      });
      return (await page.textContent('#commitment-view')).replace(/\s+/g, ' ');
    },
    async receipts() {
      return page.$$eval('#commitment-view .timeline a', links => links.map(a => a.href));
    },
  };
  return g;
}
const outcomeOf = id => read(cfg.book, 'function outcomes(bytes32) view returns (uint8)', [id]);
const prepared = id => read(cfg.lp, 'function prepared(bytes32) view returns (bool)', [id]);

// ---------------------------------------------------------------- guest A: kept, settled by the keeper
const A = await guest('A');
await A.onboard();
console.log('market:', await A.page.textContent('#chainlink-price'), await A.page.textContent('#pool-a-price'));
// The page refuses a window that leaves the LP no time to react.
await A.page.fill('input[name=opensIn]', '3');
await A.page.click('#publish-btn');
await A.page.waitForFunction(() => document.querySelector('#status').textContent.includes('5 to 60 minutes'));
// An unbonded plan whose bond deadline passed cannot be bonded or traded.
await A.page.fill('input[name=opensIn]', '5');
await A.page.fill('input[name=length]', '10');
await A.click('publish-btn', 'Publish plan in ENS (oath.plan): confirmed');
if (await A.page.isEnabled('#trade-btn')) throw Error('Trading enabled before bond confirmation.');
await warpTo((await A.plan()).opensAt + 1n);
await A.open();
await A.page.waitForFunction(() => document.querySelector('#bond-step').textContent.includes('Too late'));
if (await A.page.isEnabled('#trade-btn') || await A.page.isEnabled('#bond-btn')) throw Error('Expired unbonded plan still actionable.');
const planA = await A.announceAndBond();
// The panel shows the commitment as soon as the bond confirms, before any bot runs.
await A.panel(planA.id, 'Pending', 'Bonded. The window opens', 'Bond posted: 1.00 oUSD', 'Not yet');
bots('keeper', 'lp'); // the live loop runs keeper + LP every 2 minutes
assert.equal(await prepared(planA.id), true, 'The reactive LP must prepare for a guest plan before its window.');
await A.panel('Added liquidity around the price before the window opened', 'Reactive LP added liquidity at ticks', 'by reactive LP bot');
await warpTo(planA.opensAt + 30n);
await A.open();
await A.page.fill('#reverse-amount', '0.001');
await A.click('break-btn', 'Trade against my plan: confirmed');
await A.page.fill('#slice-amount', '7.5');
await A.click('trade-btn', 'Trade as announced: confirmed');
await A.page.waitForFunction(() => document.querySelector('#window-step').textContent.includes('12.5 oUSD'));
await A.page.fill('#slice-amount', '13');
await A.page.click('#trade-btn');
await A.page.waitForFunction(() => document.querySelector('#status').textContent.includes('exceeds'));
await A.page.fill('#slice-amount', '12.5');
await A.click('trade-btn', 'Trade as announced: confirmed');
await A.page.waitForFunction(() => document.querySelector('#trade-btn').disabled && document.querySelector('#window-step').textContent.includes('fully filled'));
await warpTo(planA.closesAt + 5n);
const beforeA = await usdOf(A.address);
bots('keeper', 'lp'); // no click on "Settle"
assert.equal(await outcomeOf(planA.id), 1, 'Guest A must settle Kept');
assert.equal(await usdOf(A.address), beforeA + planA.bond, 'The keeper must return the exact bond to guest A');
const panelA = await A.panel('Kept, settled automatically by the keeper bot', '20 of 20 oUSD (100%)',
  'returned to you (guest-', 'Bond of 1.00 oUSD returned', 'Filled: sold 7.5000 oUSD', 'Filled: sold 12.5000 oUSD', 'Settled: Kept');
const receiptsA = await A.receipts();
assert.ok(receiptsA.length >= 7 && receiptsA.every(href => /^https:\/\/sepolia\.etherscan\.io\/tx\/0x[0-9a-f]{64}$/.test(href)),
  `Guest A's timeline must link every step to Etherscan: ${receiptsA.length}`);
await A.page.waitForFunction(() => document.querySelector('#settle-step').textContent.includes('Settled: Kept'));
console.log('[A] panel:', panelA.slice(0, 700));

// ---------------------------------------------------------------- guest B: a second wallet, independently
const B = await guest('B');
await B.onboard();
// B's address shares A's first eight hex digits, so the page must fall back to a longer, unique name.
assert.ok((await B.page.textContent('#name-step')).includes('guest-0000000000000000.'), 'Guest B needs a longer name than A');
const planB = await B.announceAndBond({ size: '10' });
bots('keeper', 'lp');
assert.equal(await prepared(planB.id), true, 'The LP must prepare for the second guest too.');
await warpTo(planB.opensAt + 10n);
await B.open();
await B.click('trade-btn', 'Trade as announced: confirmed');
await warpTo(planB.closesAt + 5n);
const beforeB = await usdOf(B.address);
bots('keeper', 'lp');
assert.equal(await outcomeOf(planB.id), 1, 'Guest B must settle Kept');
assert.equal(await usdOf(B.address), beforeB + planB.bond, 'The keeper must return the exact bond to guest B');
await B.panel('Kept, settled automatically by the keeper bot', planB.id);
assert.notEqual(planA.id, planB.id);

// ---------------------------------------------------------------- guest C: missed, no Chainlink round in time
const C = await guest('C');
await C.onboard();
const planC = await C.announceAndBond({ size: '10' });
await warpTo(planC.closesAt + 60n, { chainlink: false });
bots('keeper', 'lp');
assert.equal(await outcomeOf(planC.id), 0, 'An unfilled plan waits for the Chainlink round after its close');
await C.panel('Pending', 'Settlement waits for the first Chainlink round at or after the close');
await warpTo(planC.closesAt + 7201n, { chainlink: false });
const beforeC = await usdOf(C.address);
bots('keeper', 'lp');
assert.equal(await outcomeOf(planC.id), 4, 'With no round inside the grace, the bond is a neutral refund');
assert.equal(await usdOf(C.address), beforeC + planC.bond, 'A neutral refund returns the exact bond');
await C.panel('Neutral refund, settled automatically by the keeper bot', 'no Chainlink round was published between the close and',
  'returned to you (guest-');

// ---------------------------------------------------------------- guest D: missed, forfeited to LPs
await round(); // a fresh price, so check-in accepts the reference again
const D = await guest('D');
await D.onboard();
const planD = await D.announceAndBond({ size: '10' });
await warpTo(planD.closesAt + 60n); // Chainlink publishes after the close, at the same price
const beforeD = await usdOf(D.address);
bots('keeper', 'lp');
assert.equal(await outcomeOf(planD.id), 3, 'An unfilled plan with no excuse is forfeited');
assert.equal(await usdOf(D.address), beforeD, 'A forfeited bond does not come back');
assert.equal(await read(cfg.book, 'function pendingPayout(bytes32) view returns (uint256)', [cfg.poolA]), 0n,
  "The keeper's poke must donate the forfeited bond to pool A's LPs");
const panelD = await D.panel('Forfeited, settled automatically by the keeper bot', 'Only 0% of the promised 10 oUSD was sold',
  'Chainlink round', 'not worse than your worst price', 'went to the liquidity providers of pool A',
  'Chainlink price at close recorded', 'queued for pool A LPs', 'donated to in-range LPs');
console.log('[D] panel:', panelD.slice(0, 900));

// ---------------------------------------------------------------- anyone can inspect any commitment
const viewer = await guest('A');
await viewer.page.goto(`${url}&commitment=${planD.id}`);
await viewer.page.waitForFunction(text => document.querySelector('#commitment-view').textContent.includes(text), 'Forfeited, settled automatically');
await viewer.page.goto(url);
await viewer.page.waitForFunction(() => document.querySelectorAll('#activity-list a[href*="commitment="]').length >= 4, null, { timeout: 60_000 });
await viewer.page.click(`#activity-list a[href*="${planB.id}"]`);
await viewer.page.waitForFunction(id => document.querySelector('#commitment-view').textContent.includes(id)
  && document.querySelector('#commitment-view').textContent.includes('Kept'), planB.id);
await viewer.page.fill('#commitment-id', 'not-an-id');
await viewer.page.click('#commitment-form button');
await viewer.page.waitForFunction(() => document.querySelector('#commitment-view').textContent.includes('64 hex characters'));
const activity = (await viewer.page.textContent('#activity-list')).replace(/\s+/g, ' ');
for (const text of ['Promise-breaker', 'Kept', 'Forfeited', 'Neutral refund']) assert.ok(activity.includes(text), `activity lacks ${text}`);
await A.page.waitForFunction(() => document.querySelector('#agents-table').textContent.includes('guest-'), null, { timeout: 60_000 });
await A.page.setViewportSize({ width: 390, height: 844 });
await A.page.goto(`${url}#commitment`);
await A.page.click('#connect');
await A.page.waitForFunction(() => document.querySelector('#commitment-view table'));
await A.page.screenshot({ path: process.env.OATHBOOK_SCREENSHOT || 'try-page.png', fullPage: true });
const overflow = await A.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
assert.ok(overflow <= 1, `The phone layout must not scroll sideways (${overflow}px)`);
await browser.close();
server.close();
console.log('Page rehearsal passed: two guests kept and refunded by the keeper, one neutral refund, one forfeit paid to LPs.');
