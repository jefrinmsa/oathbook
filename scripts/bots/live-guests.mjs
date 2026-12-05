// Live proof on public Sepolia: fresh guest wallets use the PUBLIC page (oathbook-judge-demo.vercel.app/try.html)
// in headless Chrome, and nobody clicks Settle. The always-on bots (GitHub Actions) must do the rest.
//   guest A, guest B  join, claim test tokens, publish, bond, trade the full plan in the window; the keeper must
//                     settle each Kept and return the exact bond to the same wallet; the LP should prepare first.
//   guest C           joins, publishes and bonds, then never trades: the keeper settles it from the first Chainlink
//                     round after the close (Forfeited, or a neutral refund if no round arrives within the grace).
// The guests are new testnet wallets, saved to guest-wallets.local.json (git-ignored) and funded with a little
// Sepolia ETH from the arbitrage bot's wallet. Keys stay in this Node process: the page's wallet is a shim that
// asks Node to sign. Evidence (commitments, receipts, outcomes, who settled) goes to deployments/live-guest-proof.json.
//   node scripts/bots/live-guests.mjs [page-url]            run the three guests, then verify
//   node scripts/bots/live-guests.mjs --verify             verify (and wait for) a run saved in guest-wallets-state.local.json
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { createPublicClient, createWalletClient, formatEther, getAddress, http, parseAbi, parseEther } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { loadWallets } from './common.mjs';

const PAGE = process.argv.slice(2).find(arg => arg.startsWith('http')) || 'https://oathbook-judge-demo.vercel.app/try.html';
const RPC = process.env.SEPOLIA_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com';
const FUND = parseEther(process.env.OATHBOOK_GUEST_FUND || '0.004');
// --run=N keeps each run's fresh wallets and evidence separate (run 1 uses the unsuffixed names).
const run = Number(process.argv.find(arg => arg.startsWith('--run='))?.slice(6) ?? 1);
const suffix = run === 1 ? '' : `-${run}`;
const transport = http(RPC, { retryCount: 5, timeout: 60_000 });
const client = createPublicClient({ chain: sepolia, transport, pollingInterval: 4_000 });
const d = JSON.parse(readFileSync('deployments/sepolia-live.json', 'utf8'));
const PLAN = '(address trader,bytes32 poolId,bool zeroForOne,uint128 input,uint128 minOutput,uint64 opensAt,uint64 closesAt,uint256 nonce)';
const read = (address, signature, args) => client.readContract({ address, abi: parseAbi([signature]), functionName: signature.match(/function (\w+)/)[1], args });
const usdOf = who => read(d.usd, 'function balanceOf(address) view returns (uint256)', [who]);
const outcomeOf = id => read(d.book, 'function outcomes(bytes32) view returns (uint8)', [id]);
const OUTCOMES = ['Pending', 'Kept', 'Excused', 'Forfeited', 'Neutral refund'];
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

// ---------------------------------------------------------------- wallets
const file = `guest-wallets${suffix}.local.json`;
const keys = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
for (const label of ['A', 'B', 'C']) keys[label] ??= generatePrivateKey();
writeFileSync(file, `${JSON.stringify(keys, null, 2)}\n`);
const guests = Object.fromEntries(Object.entries(keys).map(([label, key]) => [label, { label, key, account: privateKeyToAccount(key) }]));
const funder = createWalletClient({ account: privateKeyToAccount(loadWallets('bot-wallets.local.json').arb), chain: sepolia, transport });
for (const g of Object.values(guests)) {
  const balance = await client.getBalance({ address: g.account.address });
  if (balance >= FUND / 2n) { log(`guest ${g.label} ${g.account.address} already has ${formatEther(balance)} ETH`); continue; }
  const hash = await funder.sendTransaction({ to: g.account.address, value: FUND });
  const receipt = await client.waitForTransactionReceipt({ hash });
  assert.equal(receipt.status, 'success', `funding guest ${g.label} failed`);
  log(`funded guest ${g.label} ${g.account.address} with ${formatEther(FUND)} ETH: ${hash}`);
}

// ---------------------------------------------------------------- browser with a signing shim
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
async function open(g) {
  const wallet = createWalletClient({ account: g.account, chain: sepolia, transport });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.on('console', message => { if (message.type() === 'error') log(`[${g.label}] page error: ${message.text()}`); });
  await page.exposeFunction('oathbookWallet', async (method, params) => {
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [g.account.address];
    if (method === 'eth_chainId') return '0xaa36a7';
    if (method === 'wallet_switchEthereumChain') return null;
    if (method === 'eth_sendTransaction') {
      const [tx] = params;
      const hash = await wallet.sendTransaction({ to: tx.to, data: tx.data, gas: tx.gas ? BigInt(tx.gas) : undefined });
      (g.sent ??= []).push(hash);
      return hash;
    }
    return client.request({ method, params });
  });
  await page.addInitScript(() => {
    window.ethereum = { on() {}, request: ({ method, params }) => window.oathbookWallet(method, params ?? []) };
  });
  g.page = page;
  g.reload = async () => {
    await page.goto(PAGE);
    await page.click('#connect');
    await page.waitForFunction(() => document.querySelector('#identity').textContent.includes('oUSD'), null, { timeout: 120_000 });
  };
  g.click = async (id, text) => {
    await page.waitForSelector(`#${id}:not([disabled])`, { timeout: 120_000 });
    await page.click(`#${id}`);
    await page.waitForFunction(t => !document.querySelector('#status').textContent.includes('waiting')
      && !document.querySelector('.trade-plan').inert && document.querySelector('#status').textContent.includes(t), text, { timeout: 300_000 })
      .catch(async error => { throw Error(`[${g.label}] ${id}: ${await page.textContent('#status')}`, { cause: error }); });
    log(`[${g.label}] ${await page.textContent('#status')}`);
  };
  await g.reload();
}

async function onboardAndBond(g) {
  await open(g);
  if (await g.page.isEnabled('#join-btn')) await g.click('join-btn', 'confirmed');
  await g.page.waitForFunction(() => document.querySelector('#name-step').textContent.includes('guest-'), null, { timeout: 120_000 });
  g.name = (await g.page.textContent('#name-step')).match(/guest-[0-9a-f]+\.oathbook-agents\.eth/)[0];
  if (await g.page.isEnabled('#faucet-btn')) await g.click('faucet-btn', 'Claim 1 oWETH: confirmed');
  await g.page.fill('input[name=size]', '10');
  await g.page.fill('input[name=opensIn]', '6');
  await g.page.fill('input[name=length]', '10');
  await g.click('publish-btn', 'Publish plan in ENS (oath.plan): confirmed');
  await g.click('bond-btn', 'bond: confirmed');
  const stored = await g.page.evaluate(() => JSON.parse(Object.entries(localStorage).find(([k]) => k.startsWith('oathbook-try-'))[1]));
  g.plan = Object.fromEntries(Object.entries(stored).map(([k, v]) => [k, typeof v === 'string' && /^\d+n$/.test(v) ? BigInt(v.slice(0, -1)) : v]));
  g.id = await read(d.book, `function planId(${PLAN} p) view returns (bytes32)`, [g.plan]);
  g.bond = await read(d.book, 'function bondOf(bytes32) view returns (uint128)', [g.id]);
  assert.ok(g.bond > 0n, `guest ${g.label} bond must be held`);
  log(`[${g.label}] ${g.name} bonded ${formatEther(g.bond)} oUSD, commitment ${g.id}, window ${new Date(Number(g.plan.opensAt) * 1000).toISOString()} to ${new Date(Number(g.plan.closesAt) * 1000).toISOString()}`);
}

const chainNow = async () => (await client.getBlock()).timestamp;
async function settlement(g, timeout) {
  const event = parseAbi(['event Settled(bytes32 indexed id,address indexed trader,uint8 outcome,uint128 bond)'])[0];
  return until(`${g.label} settlement`, async () => {
    const [found] = await client.getLogs({ address: d.book, event, args: { id: g.id }, fromBlock: BigInt(d.deployBlock) });
    if (!found) return undefined;
    const tx = await client.getTransaction({ hash: found.transactionHash });
    return { hash: found.transactionHash, outcome: OUTCOMES[found.args.outcome], by: getAddress(tx.from) };
  }, { every: 20_000, timeout });
}

// ---------------------------------------------------------------- run (unless --verify), then verify from chain events
const stateFile = `guest-wallets${suffix}-state.local.json`;
const [A, B, C] = [guests.A, guests.B, guests.C];
const saveState = extra => writeFileSync(stateFile, `${JSON.stringify({ page: PAGE, ...extra, guests: Object.fromEntries([A, B, C].map(g => [g.label, {
  wallet: g.account.address, name: g.name, id: g.id, bond: g.bond?.toString(), opensAt: g.plan?.opensAt.toString(), closesAt: g.plan?.closesAt.toString(),
  traded: g !== C, sent: g.sent ?? [] }])) }, null, 2)}\n`);
if (!process.argv.includes('--verify')) {
  const startedAt = new Date().toISOString();
  await Promise.all([A, B, C].map(onboardAndBond));
  saveState({ startedAt });
  // The reactive LP runs every 2 minutes; give it until each window opens.
  for (const g of [A, B, C]) {
    await until(`LP or window for ${g.label}`, async () => (await read(d.lp, 'function prepared(bytes32) view returns (bool)', [g.id])) || (await chainNow()) >= g.plan.opensAt,
      { every: 15_000, timeout: 15 * 60_000 });
  }
  // A and B trade the whole plan once the window is open; C does nothing. Nobody clicks Settle.
  await until('windows to open', async () => (await chainNow()) >= A.plan.opensAt + 20n && (await chainNow()) >= B.plan.opensAt + 20n, { timeout: 20 * 60_000 });
  for (const g of [A, B]) {
    await g.reload();
    await g.click('trade-btn', 'Trade as announced: confirmed');
    await g.page.waitForFunction(() => document.querySelector('#window-step').textContent.includes('fully filled'), null, { timeout: 120_000 });
  }
  saveState({ startedAt });
}

const state = JSON.parse(readFileSync(stateFile, 'utf8'));
const evidence = { page: state.page, startedAt: state.startedAt, keeper: getAddress(d.keeperWallet), guests: {} };
const ev = signature => parseAbi([signature])[0];
const logsFor = (address, signature, args) => client.getLogs({ address, event: ev(signature), args, fromBlock: BigInt(d.deployBlock) });
const timeOf = async block => (await client.getBlock({ blockNumber: block })).timestamp;
async function panel(id, outcome) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  await page.goto(`${state.page}?commitment=${id}#commitment`);
  await page.waitForFunction(text => document.querySelector('#commitment-view').textContent.includes(text),
    `${outcome}, settled automatically by the keeper bot`, { timeout: 180_000 });
  const text = (await page.textContent('#commitment-view')).replace(/\s+/g, ' ');
  const receipts = await page.$$eval('#commitment-view .timeline a', links => links.map(a => a.href));
  await context.close();
  const parts = text.match(/Why(.*?)Bond went to(.*?)Timeline/);
  return { why: parts?.[1].trim(), bondWentTo: parts?.[2].trim(), receipts };
}
for (const [label, g] of Object.entries(state.guests)) {
  const timeout = g.traded ? 40 * 60_000 : 3 * 3600_000; // an unfilled plan waits for the first Chainlink round after its close
  const settled = await settlement({ label, id: g.id }, timeout);
  const [committed] = await logsFor(d.book, 'event Committed(bytes32 indexed id,address indexed trader,uint128 bond)', { id: g.id });
  const [refunded] = await logsFor(d.book, 'event Refunded(bytes32 indexed id,address indexed trader,uint128 bond)', { id: g.id });
  const [prepared] = await logsFor(d.lp, 'event Prepared(bytes32 indexed commitment,int24 lower,int24 upper,uint128 liquidity)', { commitment: g.id });
  const fills = await logsFor(d.book, 'event Filled(bytes32 indexed id,uint128 input,uint128 output)', { id: g.id });
  const filled = fills.reduce((sum, log) => sum + log.args.input, 0n);
  log(`[${label}] ${settled.outcome}, settled by ${settled.by === evidence.keeper ? 'the keeper bot' : settled.by}: ${settled.hash}`);
  assert.equal(settled.by, evidence.keeper, `guest ${label}: the keeper, not the guest, must settle`);
  assert.equal(getAddress(committed.args.trader), getAddress(g.wallet));
  if (g.traded) {
    assert.equal(settled.outcome, 'Kept', `guest ${label} traded its whole plan and must be Kept`);
    assert.ok(refunded && refunded.args.bond === committed.args.bond && getAddress(refunded.args.trader) === getAddress(g.wallet),
      `guest ${label}: the exact bond must return to the same wallet`);
  } else {
    assert.notEqual(settled.outcome, 'Kept', 'an unfilled plan must not be Kept');
    assert.equal(filled, 0n);
    if (settled.outcome === 'Forfeited') assert.equal(refunded, undefined, 'a forfeited bond is not refunded');
    else assert.ok(refunded && refunded.args.bond === committed.args.bond, 'an excused or neutral plan returns the exact bond');
  }
  let payout;
  if (settled.outcome === 'Forfeited') {
    const settleBlock = (await client.getTransactionReceipt({ hash: settled.hash })).blockNumber;
    payout = await until('the forfeit donated to LPs', async () => {
      const [donated] = (await logsFor(d.hook, 'event PayoutDonated(bytes32 indexed poolId,uint256 amount)', { poolId: d.poolA }))
        .filter(log => log.blockNumber >= settleBlock);
      return donated;
    }, { every: 20_000, timeout: 20 * 60_000 });
    log(`[${label}] forfeit donated to pool A LPs: ${payout.transactionHash}`);
  }
  const shown = await panel(g.id, settled.outcome);
  assert.ok(shown.receipts.length >= 4 && shown.receipts.every(href => /^https:\/\/sepolia\.etherscan\.io\/tx\/0x[0-9a-f]{64}$/.test(href)));
  evidence.guests[label] = {
    wallet: g.wallet, name: g.name, commitment: g.id, bond: formatEther(committed.args.bond),
    window: { opensAt: new Date(Number(g.opensAt) * 1000).toISOString(), closesAt: new Date(Number(g.closesAt) * 1000).toISOString() },
    bondTx: committed.transactionHash,
    reactiveLp: prepared ? { tx: prepared.transactionHash, beforeWindow: (await timeOf(prepared.blockNumber)) < BigInt(g.opensAt) } : null,
    traded: g.traded, filled: formatEther(filled), fillTxs: fills.map(log => log.transactionHash),
    outcome: settled.outcome, settledBy: settled.by === evidence.keeper ? 'keeper bot' : settled.by, settlementTx: settled.hash,
    bondReturned: refunded ? { amount: formatEther(refunded.args.bond), to: getAddress(refunded.args.trader), tx: refunded.transactionHash } : null,
    ...(payout ? { donatedToLps: { tx: payout.transactionHash, amount: formatEther(payout.args.amount) } } : {}),
    panel: { why: shown.why, bondWentTo: shown.bondWentTo, receipts: shown.receipts.length },
    guestTransactions: g.sent,
  };
}
assert.notEqual(state.guests.A.wallet, state.guests.B.wallet);
evidence.finishedAt = new Date().toISOString();
writeFileSync(`deployments/live-guest-proof${suffix}.json`, `${JSON.stringify(evidence, null, 2)}\n`);
await browser.close();
log(`Live proof passed. Evidence: deployments/live-guest-proof${suffix}.json`);
