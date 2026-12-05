// Oathbook live page: reads the live deployment from public Sepolia, and lets any MetaMask wallet join as a
// guest agent and trade under the same rules as the team's agents. No server, no keys: every write is signed
// by the visitor. Calls are ABI-encoded by hand (selectors precomputed) so the page needs no build step.
const $ = id => document.getElementById(id);
const query = new URLSearchParams(location.search);
// Test hooks: a loopback fork RPC and a local config file (for rehearsals only).
const RPC = /^http:\/\/127\.0\.0\.1:\d+$/.test(query.get('rpc') ?? '') ? query.get('rpc') : 'https://ethereum-sepolia-rpc.publicnode.com';
const CONFIG = /^[\w-]+\.json$/.test(query.get('config') ?? '') ? query.get('config') : 'live.json';
const CHAIN = '0xaa36a7';
const E = 10n ** 18n;
const MIN_SQRT = 4295128740n;
const MAX_SQRT = 1461446703485210103287273052203988822378723970341n;
const SEL = {
  join: '0x6a786b07', faucet: '0xb86d1d63', approve: '0x095ea7b3', allowance: '0xdd62ed3e', balanceOf: '0x70a08231',
  publishPlan: '0x77f9bb6c', publishedPlan: '0x7fef149f', commit: '0xd3bda189', checkInCost: '0x27e76ed4', planId: '0x512be6b0',
  remainingInput: '0xd1ea6900', outcomes: '0xd4356e72', settle: '0xfde62c03', traderName: '0xf19b7243',
  swapWithAnnouncement: '0xfeb6c6b4', latest: '0x700b4fb6', poolRate: '0xd9ffbf28', sizeCap: '0xc84c1d17',
  resolve: '0x9061b923', text: '0x59d1d43c', bondOf: '0x0fb585ba', latestRoundData: '0xfeaf968c',
};
const TOPIC = {
  Committed: '0x56ce40dd7a50ee8b453ff016f6af03fc8b52d75fae50debe0cf166ff3c0e514f',
  Settled: '0x5be7778202da3cc4d20143151607264546fa6f13e1672bbbac7090e25d63a770',
  LaneCharged: '0xf18964da201d339aeb128e054057ed2993285f1fe46fb8f9ea01522f7ad7ae92',
  Spawned: '0x58800310165552e3436985a8fc65e69c90e98035846cff261ee8f4d64945311b',
};
const OUTCOMES = ['Pending', 'Kept', 'Excused', 'Forfeited', 'Neutral refund'];
const LANES = ['Normal', 'Oath', 'Promise-breaker', 'Front-run'];
let cfg;
let me;
let mine; // { node, dns, name }
let busy = false;

// ---------------------------------------------------------------- ABI helpers
const strip = hex => hex.replace(/^0x/, '');
function word(value) {
  if (typeof value === 'boolean') value = value ? 1n : 0n;
  if (typeof value === 'number') value = BigInt(value);
  if (typeof value === 'string') return strip(value).toLowerCase().padStart(64, '0');
  if (value < 0n) value += 1n << 256n;
  return value.toString(16).padStart(64, '0');
}
const utf8Hex = text => [...new TextEncoder().encode(text)].map(b => b.toString(16).padStart(2, '0')).join('');
const tail = hex => word(BigInt(hex.length / 2)) + hex.padEnd(Math.ceil(hex.length / 64) * 64, '0');
const planWords = p => [p.trader, p.poolId, p.zeroForOne, p.input, p.minOutput, p.opensAt, p.closesAt, p.nonce].map(word).join('');
const keyWords = k => [k.currency0, k.currency1, BigInt(k.fee), BigInt(k.tickSpacing), k.hooks].map(word).join('');
const words = hex => strip(hex).match(/.{64}/g) ?? [];
const big = w => BigInt(`0x${w}`);
function bytesAt(hex, index = 0) {
  const s = strip(hex);
  const offset = Number(big(s.slice(index * 64, index * 64 + 64))) * 2;
  const length = Number(big(s.slice(offset, offset + 64))) * 2;
  return s.slice(offset + 64, offset + 64 + length);
}
const hexText = hex => new TextDecoder().decode(new Uint8Array((hex.match(/.{2}/g) ?? []).map(b => parseInt(b, 16))));
const usd = value => Number(value) / 1e18;
const fmt = (value, digits = 2) => value.toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: digits });
const short = hex => `${hex.slice(0, 8)}…${hex.slice(-4)}`;
function isqrt(value) {
  if (value < 2n) return value;
  let x = value; let y = (x + 1n) / 2n;
  while (y < x) { x = y; y = (x + value / x) / 2n; }
  return x;
}
const sqrtFor = price1Per0 => isqrt(price1Per0 * 2n ** 192n / E);

// ---------------------------------------------------------------- reads
async function rpc(method, params) {
  const response = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const body = await response.json();
  if (body.error) throw Error(body.error.message);
  return body.result;
}
const call = (to, data, from) => rpc('eth_call', [{ to, data, ...(from ? { from } : {}) }, 'latest']);
async function ensText(dns, node, key) {
  const inner = strip(SEL.text) + word(node) + word(0x40n) + tail(utf8Hex(key));
  const dnsTail = tail(strip(dns));
  const data = SEL.resolve + word(0x40n) + word(BigInt(0x40 + dnsTail.length / 2)) + dnsTail + tail(inner);
  try { return hexText(bytesAt(bytesAt(await call(cfg.resolver, data)))); } catch { return ''; }
}
const now = async () => BigInt((await rpc('eth_getBlockByNumber', ['latest', false])).timestamp);
const balanceOf = async (token, who) => big(words(await call(token, SEL.balanceOf + word(who)))[0]);
const usdPerWeth = rate1Per0 => (cfg.wethIs0 ? rate1Per0 : (rate1Per0 === 0n ? 0n : E * E / rate1Per0));
const nameOf = address => {
  const agent = Object.values(cfg.agents).find(a => a.wallet.toLowerCase() === address.toLowerCase());
  if (agent) return agent.name.split('.')[0];
  return address.toLowerCase() === me?.toLowerCase() ? `you (${mine?.name.split('.')[0] ?? 'guest'})` : `guest ${short(address)}`;
};
const etherscan = hash => `https://sepolia.etherscan.io/tx/${hash}`;

async function renderMarket() {
  const [, answer, , updated] = words(await call(cfg.aggregator, SEL.latestRoundData)).map(big);
  const t = await now();
  $('chainlink-price').textContent = `$${fmt(Number(answer) / 1e8)}`;
  $('chainlink-age').textContent = `Chainlink ETH/USD, updated ${Math.round(Number(t - updated) / 60)} min ago`;
  for (const [id, pool] of [['pool-a-price', cfg.poolA], ['pool-b-price', cfg.poolB]]) {
    const rate = big(words(await call(cfg.hook, SEL.poolRate + word(pool) + word(true)))[0]);
    const price = usd(usdPerWeth(rate));
    $(id).textContent = `$${fmt(price)}`;
  }
  $('market-updated').textContent = `block time ${new Date(Number(t) * 1000).toLocaleTimeString()}`;
}

async function renderAgents() {
  const keys = ['oath.status', 'oath.tier', 'oath.score', 'oath.markout', 'oath.plan'];
  const rows = [];
  const agents = Object.values(cfg.agents);
  if (mine) agents.push({ name: mine.name, node: mine.node, dns: mine.dns, wallet: me });
  for (const agent of agents) {
    const values = await Promise.all(keys.map(key => ensText(agent.dns, agent.node, key)));
    rows.push([agent.name, ...values.slice(0, 4).map(v => v || '—'), values[4] ? 'announced' : '—']);
  }
  const table = document.createElement('table');
  table.innerHTML = '<caption class="sr-only">Agent ENS records</caption><thead><tr><th scope="col">Name</th><th scope="col">oath.status</th>' +
    '<th scope="col">oath.tier</th><th scope="col">oath.score</th><th scope="col">oath.markout (bps)</th><th scope="col">oath.plan</th></tr></thead>';
  const body = table.createTBody();
  for (const row of rows) {
    const tr = body.insertRow();
    row.forEach((value, i) => {
      const td = tr.insertCell();
      if (i === 0) {
        const a = document.createElement('a');
        a.href = `https://sepolia.app.ens.domains/${value}`; a.textContent = value; td.append(a);
      } else td.textContent = value;
    });
  }
  $('agents-table').replaceChildren(table);
}

async function logs(address, topic, fromBlock, toBlock) {
  const out = [];
  for (let from = fromBlock; from <= toBlock; from += 5000n) {
    const to = from + 4999n > toBlock ? toBlock : from + 4999n;
    out.push(...await rpc('eth_getLogs', [{ address, topics: [topic], fromBlock: `0x${from.toString(16)}`, toBlock: `0x${to.toString(16)}` }]));
  }
  return out;
}
async function renderActivity() {
  const head = BigInt(await rpc('eth_blockNumber', []));
  const deploy = BigInt(cfg.deployBlock);
  const from = head - 15000n > deploy ? head - 15000n : deploy;
  const [committed, settled, lanes, spawned] = await Promise.all([
    logs(cfg.book, TOPIC.Committed, from, head), logs(cfg.book, TOPIC.Settled, from, head),
    logs(cfg.hook, TOPIC.LaneCharged, from, head), logs(cfg.fleet, TOPIC.Spawned, deploy, head),
  ]);
  const address = topic => `0x${topic.slice(26)}`;
  const items = [
    ...committed.map(l => ({ l, text: `${nameOf(address(l.topics[2]))} posted a ${fmt(usd(big(strip(l.data))))} oUSD bond` })),
    ...settled.map(l => { const [outcome, bond] = words(l.data).map(big);
      return { l, text: `${nameOf(address(l.topics[2]))}: ${OUTCOMES[Number(outcome)]} (bond ${fmt(usd(bond))} oUSD)` }; }),
    ...lanes.map(l => ({ l, text: `${LANES[Number(big(strip(l.topics[2])))]} lane swap by ${nameOf(address(l.topics[3]))} at ${Number(big(strip(l.data))) / 100} bps` })),
  ].sort((a, b) => Number(BigInt(b.l.blockNumber) - BigInt(a.l.blockNumber))).slice(0, 25);
  const list = $('activity-list');
  list.replaceChildren(...(items.length ? items.map(({ l, text }) => {
    const li = document.createElement('li');
    const link = document.createElement('a');
    link.href = etherscan(l.transactionHash); link.textContent = `${short(l.transactionHash)} ↗`;
    li.append(`${text} · block ${BigInt(l.blockNumber)} `, link);
    return li;
  }) : [Object.assign(document.createElement('li'), { textContent: 'No activity in the last two days.' })]));
  const guests = Math.max(spawned.length - Object.keys(cfg.agents).length, 0);
  $('guest-count').textContent = `${guests} ${guests === 1 ? 'visitor has' : 'visitors have'} joined as guest agents.`;
}

// ---------------------------------------------------------------- wallet
const status = text => { $('status').textContent = text; };
const storageKey = () => `oathbook-try-${cfg.book}-${me}`.toLowerCase();
const savePlan = plan => localStorage.setItem(storageKey(), JSON.stringify(plan, (k, v) => (typeof v === 'bigint' ? `${v}n` : v)));
const loadPlan = () => JSON.parse(localStorage.getItem(storageKey()) ?? 'null', (k, v) => (typeof v === 'string' && /^\d+n$/.test(v) ? BigInt(v.slice(0, -1)) : v));

async function send(to, data, label) {
  status(`Confirm "${label}" in MetaMask…`);
  const tx = { from: me, to, data };
  const estimate = BigInt(await ethereum.request({ method: 'eth_estimateGas', params: [tx] }));
  tx.gas = '0x' + ((estimate * 125n + 99n) / 100n).toString(16);
  const hash = await ethereum.request({ method: 'eth_sendTransaction', params: [tx] });
  status(`${label}: waiting for Sepolia (${short(hash)})…`);
  for (let i = 0; i < 90; i++) {
    const receipt = await rpc('eth_getTransactionReceipt', [hash]).catch(() => null);
    if (receipt) {
      if (receipt.status !== '0x1') throw Error(`${label} reverted: ${etherscan(hash)}`);
      status(`${label}: confirmed.`);
      return receipt;
    }
    await new Promise(resolve => setTimeout(resolve, 3000));
  }
  throw Error(`${label} is still pending: ${etherscan(hash)}`);
}
async function approveIfNeeded(token, spender, amount, label) {
  const allowance = big(words(await call(token, SEL.allowance + word(me) + word(spender)))[0]);
  if (allowance < amount) await send(token, SEL.approve + word(spender) + word((1n << 256n) - 1n), label);
}
async function act(run) {
  if (busy) return;
  busy = true;
  const controls = document.querySelector('.trade-plan');
  controls.inert = true;
  try { await run(); } catch (error) { status(error.message.split('\n')[0]); } finally {
    await refresh().catch(() => {});
    busy = false;
    controls.inert = false;
  }
}

async function refresh() {
  if (!me) return;
  const named = await call(cfg.book, SEL.traderName + word(me));
  const node = `0x${words(named)[0]}`;
  if (node.toLowerCase() !== cfg.parentNode.toLowerCase()) {
    const dns = bytesAt(named, 1);
    const label = hexText(dns.slice(2, 2 + parseInt(dns.slice(0, 2), 16) * 2));
    mine = { node, dns: `0x${dns}`, name: `${label}.${cfg.parent}` };
  }
  const [oUsd, oWeth] = await Promise.all([balanceOf(cfg.usd, me), balanceOf(cfg.weth, me)]);
  $('identity').textContent = `${me} · ${fmt(usd(oUsd))} oUSD · ${fmt(usd(oWeth), 4)} oWETH`;
  $('join-btn').disabled = Boolean(mine);
  $('name-step').innerHTML = mine ? `Your agent name: <a href="https://sepolia.app.ens.domains/${mine.name}">${mine.name}</a>` : $('name-step').innerHTML;
  $('faucet-btn').disabled = !mine || oUsd >= 100n * E;
  const plan = loadPlan();
  const t = await now();
  let stage = 'plan';
  let available = 0n;
  $('window-step').textContent = 'A confirmed bond is required before trading.';
  if (plan) {
    const id = `0x${words(await call(cfg.book, SEL.planId + planWords(plan)))[0]}`;
    const bond = big(words(await call(cfg.book, SEL.bondOf + word(id)))[0]);
    const outcome = Number(big(words(await call(cfg.book, SEL.outcomes + word(id)))[0]));
    const remaining = big(words(await call(cfg.book, SEL.remainingInput + planWords(plan)))[0]);
    available = remaining;
    const committed = bond > 0n || outcome !== 0;
    const opens = new Date(Number(plan.opensAt) * 1000).toLocaleTimeString();
    const closes = new Date(Number(plan.closesAt) * 1000).toLocaleTimeString();
    if (committed) $('bond-step').textContent = `Bond confirmed for commitment ${short(id)}.`;
    if (outcome !== 0) {
      stage = 'done';
      $('window-step').textContent = 'This commitment is settled.';
      $('settle-step').textContent = `Settled: ${OUTCOMES[outcome]}. The keeper records the markout about ten minutes after the window and writes your score to ENS (see Agents above).`;
    } else if (!committed) {
      stage = t + BigInt(cfg.notice) <= plan.opensAt ? 'bond' : 'late';
      $('bond-step').textContent = stage === 'late' ? 'Too late to bond this plan: the window opens too soon. Publish a new plan.'
        : `Plan published. Bond before ${new Date(Number(plan.opensAt - BigInt(cfg.notice)) * 1000).toLocaleTimeString()}.`;
    } else if (t < plan.opensAt) {
      stage = 'wait';
      $('window-step').textContent = `Bonded. Your window is ${opens} to ${closes}.`;
    } else if (t < plan.closesAt) {
      stage = 'window';
      $('window-step').textContent = remaining === 0n ? `Plan fully filled. Settlement opens after ${closes}.`
        : `Window open until ${closes}. Up to ${formatAmount(remaining)} oUSD left to trade.`;
    } else {
      stage = 'closed';
      $('window-step').textContent = `Window closed at ${closes}; ${remaining * 5n <= plan.input ? 'promise kept' : 'plan not filled'}.`;
    }
  }
  $('publish-btn').disabled = !mine || !['plan', 'late', 'done'].includes(stage);
  $('bond-btn').disabled = stage !== 'bond';
  $('trade-btn').disabled = stage !== 'window' || available === 0n;
  $('slice-amount').disabled = $('trade-btn').disabled;
  $('reverse-amount').disabled = stage !== 'window';
  $('break-btn').disabled = stage !== 'window';
  $('settle-btn').disabled = stage !== 'closed';
}

$('connect').onclick = () => act(async () => {
  if (!window.ethereum) throw Error('Install MetaMask (or open this page in a wallet browser) to join.');
  [me] = await ethereum.request({ method: 'eth_requestAccounts' });
  if (await ethereum.request({ method: 'eth_chainId' }) !== CHAIN) {
    await ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: CHAIN }] });
  }
  ethereum.on?.('accountsChanged', () => location.reload());
  ethereum.on?.('chainChanged', () => location.reload());
  $('connect').textContent = 'Connected';
  status('Connected. Follow the steps in order.');
});

$('join-btn').onclick = () => act(async () => {
  const label = `guest-${me.slice(2, 10).toLowerCase()}`;
  await send(cfg.fleet, SEL.join + word(0x20n) + tail(utf8Hex(label)), `Claim ${label}.${cfg.parent}`);
});

$('faucet-btn').onclick = () => act(async () => {
  await send(cfg.usd, SEL.faucet + word(me), 'Claim 2,000 oUSD');
  await send(cfg.weth, SEL.faucet + word(me), 'Claim 1 oWETH');
});

$('plan-form').onsubmit = event => {
  event.preventDefault();
  act(async () => {
    const form = new FormData($('plan-form'));
    const size = Number(form.get('size')); const limit = Number(form.get('limit'));
    const opensIn = Number(form.get('opensIn')); const length = Number(form.get('length'));
    if (!(size >= 1 && size <= 100)) throw Error('Sell between 1 and 100 oUSD.');
    if (!(limit >= 1.5 && limit <= 20)) throw Error('The worst price must be 1.5% to 20% below Chainlink (the book requires at least 1.5%).');
    if (!(opensIn >= 3 && opensIn <= 60)) throw Error('Open the window 3 to 60 minutes from now (2 minutes of notice plus time to bond).');
    if (!(length >= 10 && length <= 120)) throw Error('Use a window of 10 to 120 minutes.');
    const zeroForOne = cfg.keyA.currency0.toLowerCase() === cfg.usd.toLowerCase();
    const [rate, observedAt] = words(await call(cfg.feed, SEL.latest + word(cfg.poolA) + word(zeroForOne))).map(big);
    const t = await now();
    if (rate === 0n || observedAt + 7200n < t) throw Error('The Chainlink price is stale right now, so the book would refuse a check-in. Try again later.');
    const input = BigInt(Math.round(size * 100)) * E / 100n;
    const cap = big(words(await call(cfg.score, SEL.sizeCap + word(me) + word(cfg.poolA)))[0]);
    if (input > cap) throw Error(`Your tier allows at most ${fmt(usd(cap))} oUSD per plan.`);
    const opensAt = t + BigInt(Math.round(opensIn * 60));
    const plan = { trader: me, poolId: cfg.poolA, zeroForOne, input,
      minOutput: input * rate / E * BigInt(Math.round(10_000 - limit * 100)) / 10_000n,
      opensAt, closesAt: opensAt + BigInt(Math.round(length * 60)), nonce: BigInt(Date.now()) };
    const record = hexText(bytesAt(await call(cfg.book, SEL.publishedPlan + planWords(plan))));
    await send(cfg.fleet, SEL.publishPlan + word(mine.node) + word(0x40n) + tail(utf8Hex(record)), 'Publish plan in ENS (oath.plan)');
    savePlan(plan);
    $('slice-amount').value = '';
  });
};

$('bond-btn').onclick = () => act(async () => {
  const plan = loadPlan();
  const [bond, fee] = words(await call(cfg.book, SEL.checkInCost + planWords(plan))).map(big);
  await approveIfNeeded(cfg.usd, cfg.book, bond + fee, 'Approve oUSD for the bond');
  if (await now() + BigInt(cfg.notice) > plan.opensAt) throw Error('The bond deadline passed. Publish a plan with a later opening time.');
  const receipt = await send(cfg.book, SEL.commit + planWords(plan), `Post ${fmt(usd(bond))} oUSD bond`);
  const id = await call(cfg.book, SEL.planId + planWords(plan));
  if (!receipt.logs.some(log => log.address.toLowerCase() === cfg.book.toLowerCase()
    && log.topics[0] === TOPIC.Committed && log.topics[1] === id)) {
    throw Error('Wallet transaction confirmed without a bond event for this plan. Check the bond status before trading.');
  }
});

const limitFor = plan => (plan.zeroForOne ? sqrtFor(plan.minOutput * E / plan.input) : sqrtFor(plan.input * E / plan.minOutput));
function formatAmount(amount) {
  const fraction = (amount % E).toString().padStart(18, '0').replace(/0+$/, '');
  return (amount / E).toString() + (fraction ? '.' + fraction : '');
}
function tradeAmount(text, fallback) {
  text = text.trim();
  if (!text && fallback !== undefined) return fallback;
  if (!/^(?:\d+(?:\.\d{0,18})?|\.\d{1,18})$/.test(text)) throw Error('Enter a positive token amount with up to 18 decimal places.');
  const [whole, fraction = ''] = text.split('.');
  const amount = BigInt(whole || '0') * E + BigInt(fraction.padEnd(18, '0'));
  if (!amount || amount >= 1n << 128n) throw Error('Enter a valid positive trade amount.');
  return amount;
}
async function checkWindow(plan, amount) {
  const id = words(await call(cfg.book, SEL.planId + planWords(plan)))[0];
  const [bond, outcome, remaining, t] = await Promise.all([
    call(cfg.book, SEL.bondOf + id), call(cfg.book, SEL.outcomes + id),
    call(cfg.book, SEL.remainingInput + planWords(plan)), now()]);
  if (!big(words(bond)[0])) throw Error('This plan has no confirmed bond.');
  if (big(words(outcome)[0]) || t < plan.opensAt || t >= plan.closesAt) throw Error('This plan is outside its active swap window.');
  if (amount !== undefined && (!amount || amount > big(words(remaining)[0]))) throw Error('Trade amount exceeds the remaining promised amount.');
}
$('trade-btn').onclick = () => act(async () => {
  const plan = loadPlan();
  const remaining = big(words(await call(cfg.book, SEL.remainingInput + planWords(plan)))[0]);
  const input = plan.zeroForOne ? cfg.keyA.currency0 : cfg.keyA.currency1;
  const amount = tradeAmount($('slice-amount').value, remaining);
  await checkWindow(plan, amount);
  await approveIfNeeded(input, cfg.router, amount, 'Approve oUSD for the swap');
  await checkWindow(plan, amount);
  const receipt = await send(cfg.router, SEL.swapWithAnnouncement + keyWords(cfg.keyA) + planWords(plan) + word(plan.zeroForOne) + word(amount) + word(limitFor(plan)),
    'Trade as announced');
  const lane = receipt.logs.find(log => log.address.toLowerCase() === cfg.hook.toLowerCase() && log.topics[0] === TOPIC.LaneCharged);
  if (!lane) throw Error('Wallet transaction confirmed without a swap event for this pool. Check the activity feed.');
  if (BigInt(lane.topics[2]) !== 1n) status('Swap confirmed outside the Oath lane. It did not count toward your promised fill.');
});
$('break-btn').onclick = () => act(async () => {
  const plan = loadPlan();
  const against = !plan.zeroForOne;
  const input = against ? cfg.keyA.currency0 : cfg.keyA.currency1;
  const amount = tradeAmount($('reverse-amount').value);
  await checkWindow(plan);
  await approveIfNeeded(input, cfg.router, amount, 'Approve the token you sell');
  await checkWindow(plan);
  await send(cfg.router, SEL.swapWithAnnouncement + keyWords(cfg.keyA) + planWords(plan) + word(against) + word(amount) + word(against ? MIN_SQRT + 1n : MAX_SQRT - 1n),
    'Trade against my plan');
});
$('settle-btn').onclick = () => act(async () => {
  const plan = loadPlan();
  await send(cfg.book, SEL.settle + planWords(plan), 'Settle');
});

// ---------------------------------------------------------------- start
async function loop() {
  await Promise.allSettled([renderMarket(), renderAgents(), renderActivity(), refresh().catch(() => {
    for (const id of ['bond-btn', 'trade-btn', 'break-btn', 'settle-btn']) $(id).disabled = true;
    $('window-step').textContent = 'Waiting for Sepolia to verify this commitment.';
  })]);
  setTimeout(loop, 30_000);
}
fetch(`./${CONFIG}`).then(response => {
  if (!response.ok) throw Error('The live deployment is not published yet.');
  return response.json();
}).then(config => {
  cfg = config;
  $('connect').disabled = false;
  $('contracts-link').href = `https://sepolia.etherscan.io/address/${cfg.book}`;
  loop();
}).catch(error => {
  for (const id of ['market-updated', 'agents-table', 'status', 'activity-list']) $(id).textContent = error.message;
  const replay = document.createElement('a');
  replay.href = './#replay';
  replay.textContent = 'View the recorded Sepolia trade';
  $('status').append(' ', replay);
});
