// Oathbook live page: reads the live deployment from public Sepolia, and lets any MetaMask wallet join as a
// guest agent and trade under the same rules as the team's agents. No server, no keys: every write is signed
// by the visitor. Calls are ABI-encoded by hand (selectors precomputed) so the page needs no build step.
const $ = id => document.getElementById(id);
const query = new URLSearchParams(location.search);
// Test hooks: a loopback fork RPC and a local config file (for rehearsals only).
import { rpcRequest } from './rpc.js'; // public endpoints with failover; ?rpc=<loopback> pins a fork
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
  windowAverage: '0x9e2a4759', quotes: '0x929af922', pendingPayout: '0x4070fe25',
};
const TOPIC = {
  Committed: '0x56ce40dd7a50ee8b453ff016f6af03fc8b52d75fae50debe0cf166ff3c0e514f',
  Settled: '0x5be7778202da3cc4d20143151607264546fa6f13e1672bbbac7090e25d63a770',
  LaneCharged: '0xf18964da201d339aeb128e054057ed2993285f1fe46fb8f9ea01522f7ad7ae92',
  Spawned: '0x58800310165552e3436985a8fc65e69c90e98035846cff261ee8f4d64945311b',
  CheckedIn: '0x18d68c73539e6bb1e8c6ee05a369e2061892a9282745203cddc9f31995b46465',
  Filled: '0xe27a8f8e6b2b71326fef1f23260f646c743bf7d13cd8a2225b5adc3a2e4eefe1',
  Refunded: '0xa84286cf8ebc7903a663c77c8d99aa92b600d4c2fcca872a5d4a663db4eb394b',
  PayoutQueued: '0x1cac55e45b964a0c7bc674c0bffcca0c6fa898e73fa66bebcbd594e9f641b69e',
  PayoutDonated: '0xa470e7c0c555eb5f4bb0148c185d148140ff54378e6bd2d6d200525b68407f87',
  WindowCheckpoint: '0x0bfdf9fd0ee5e681cc16b4aa2745e130a73a97e54306cbb44eb1bea7ab86910a',
  Prepared: '0x9dcc1e672dea6ff127003b17720def76073751e668a9c9b3be7fabcd01f6391c',
  MarkoutRecorded: '0xd6c5182a9354f3a22662a87f7e1b75d8413b21b480c4007fdb423b16a81c985a',
  QuoteRecorded: '0xd4037e33f6300148fcf3c9d115e74808bdbdd54c609725c0b9109a216ebf05b9',
  PlanPublished: '0x678fbdc7458626290ff28e09ff5922b6ef9bce5a97193add7ee3ff75c2578ab0',
};
// Settlement grace configured on the live book (configureSettlement(feed, owner, 7200)).
const GRACE = 7200n;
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
const rpc = (method, params) => rpcRequest(method, params);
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
  // Swaps through the public router carry no trader: arbitrage and visitors' ordinary swaps.
  if (/^0x0{40}$/i.test(address)) return 'public swap';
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

// Guests who earned a tier above T0, found from the fleet's Spawned events and checked against their ENS oath.tier.
// Re-read every few minutes at most: tiers change only when the keeper settles a plan.
let tieredGuests = { at: 0, list: [] };
async function findTieredGuests() {
  if (Date.now() - tieredGuests.at < 5 * 60_000) return tieredGuests.list;
  const head = BigInt(await rpc('eth_blockNumber', []));
  const team = new Set(Object.values(cfg.agents).map(a => a.wallet.toLowerCase()));
  const spawned = await logs(cfg.fleet, TOPIC.Spawned, BigInt(cfg.deployBlock), head);
  const guests = spawned.map(l => {
    const label = hexText(bytesAt(l.data, 0));
    return { label, node: l.topics[1], wallet: `0x${l.topics[2].slice(26)}`,
      name: `${label}.${cfg.parent}`, dns: `0x${(label.length).toString(16).padStart(2, '0')}${utf8Hex(label)}${strip(cfg.parentDns)}` };
  }).filter(g => !team.has(g.wallet.toLowerCase()) && g.wallet.toLowerCase() !== me?.toLowerCase()).slice(-40);
  const tiers = await Promise.all(guests.map(g => ensText(g.dns, g.node, 'oath.tier')));
  tieredGuests = { at: Date.now(), list: guests.filter((g, i) => /^T[1-9]/.test(tiers[i])) };
  return tieredGuests.list;
}

async function renderAgents() {
  const keys = ['oath.status', 'oath.tier', 'oath.score', 'oath.markout', 'oath.plan'];
  const rows = [];
  const agents = Object.values(cfg.agents);
  if (mine) agents.push({ name: mine.name, node: mine.node, dns: mine.dns, wallet: me });
  const guests = await findTieredGuests().catch(() => []);
  for (const agent of [...agents, ...guests]) {
    const values = await Promise.all(keys.map(key => ensText(agent.dns, agent.node, key)));
    rows.push([agent.name, ...values.slice(0, 4).map(v => v || '—'), values[4] ? 'announced' : '—']);
  }
  if (guests.length) $('agents-guest-note').textContent = `Includes ${guests.length === 1 ? 'a guest' : `${guests.length} guests`} who earned a tier by keeping their word (every guest is listed in the activity feed).`;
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

// ---------------------------------------------------------------- planner notes
// The bots append "OATHAI1:" + JSON {by, model, why} after the ABI arguments of publishPlan (scripts/agents/planner.mjs).
const NOTE_HEX = utf8Hex('OATHAI1:');
function plannerNote(input) {
  const hex = strip(input ?? '').toLowerCase();
  const at = hex.indexOf(NOTE_HEX);
  if (at < 0 || at % 2) return null;
  try { return JSON.parse(hexText(hex.slice(at + NOTE_HEX.length))); } catch { return null; }
}
const PROVIDERS = { groq: 'Groq', gemini: 'Gemini', claude: 'Claude' };
const ago = seconds => seconds < 90 ? 'just now' : seconds < 5400 ? `${Math.round(seconds / 60)} min ago` : seconds < 129600 ? `${Math.round(seconds / 3600)} h ago` : `${Math.round(seconds / 86400)} days ago`;
async function latestPlanTx(agent, head, deploy) {
  // Newest first, 5,000 blocks at a time, at most about three days back.
  for (let to = head, n = 0; to >= deploy && n < 4; to -= 5000n, n++) {
    const from = to - 4999n > deploy ? to - 4999n : deploy;
    const found = await logs(cfg.fleet, [TOPIC.PlanPublished, agent.node], from, to);
    if (found.length) return found.at(-1);
  }
  return null;
}
async function renderReasons() {
  const head = BigInt(await rpc('eth_blockNumber', []));
  const deploy = BigInt(cfg.deployBlock);
  const t = await now();
  const cards = await Promise.all(Object.values(cfg.agents).map(async agent => {
    const card = document.createElement('article');
    card.className = 'reason';
    const label = agent.name.split('.')[0];
    const log = await latestPlanTx(agent, head, deploy).catch(() => null);
    const tx = log ? await rpc('eth_getTransactionByHash', [log.transactionHash]).catch(() => null) : null;
    const block = log ? await rpc('eth_getBlockByNumber', [log.blockNumber, false]).catch(() => null) : null;
    const note = plannerNote(tx?.input);
    const by = !log ? 'No plan in the last three days' : !note ? 'Published before planner notes were attached'
      : note.by === 'rules' ? 'Rule-based fallback' : `${PROVIDERS[note.by] ?? note.by} · ${note.model ?? 'model'}`;
    const head_ = document.createElement('header');
    const name = document.createElement('a');
    name.href = `https://sepolia.app.ens.domains/${agent.name}`; name.textContent = label;
    const badge = document.createElement('span');
    badge.className = `reason-by ${note && note.by !== 'rules' ? 'ai' : 'plain'}`;
    badge.textContent = by;
    head_.append(name, badge);
    const why = document.createElement('blockquote');
    why.textContent = note?.why || (log ? 'No reason recorded for this plan.' : 'This agent has not announced a trade recently.');
    const foot = document.createElement('footer');
    if (log) {
      foot.append(`Plan published ${block ? ago(Number(t - BigInt(block.timestamp))) : ''} · `);
      const a = document.createElement('a');
      a.href = etherscan(log.transactionHash); a.textContent = `${short(log.transactionHash)} ↗`;
      a.title = 'The note is in this transaction\'s input data, after the publishPlan arguments';
      foot.append(a);
    }
    card.append(head_, why, foot);
    return card;
  }));
  $('agent-reasons').replaceChildren(...cards);
}

async function logs(address, topics, fromBlock, toBlock) {
  const out = [];
  for (let from = fromBlock; from <= toBlock; from += 5000n) {
    const to = from + 4999n > toBlock ? toBlock : from + 4999n;
    out.push(...await rpc('eth_getLogs', [{ address, topics: Array.isArray(topics) ? topics : [topics],
      fromBlock: `0x${from.toString(16)}`, toBlock: `0x${to.toString(16)}` }]));
  }
  return out;
}
function detailsLink(id) {
  const url = new URL(location.href);
  url.searchParams.set('commitment', id);
  url.hash = 'commitment';
  const a = document.createElement('a');
  a.href = url.href; a.textContent = 'details';
  a.onclick = event => { event.preventDefault(); showCommitment(id, true); };
  return a;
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
    ...committed.map(l => ({ l, id: l.topics[1], tag: ['Bond', 'bond'], text: `${nameOf(address(l.topics[2]))} posted a ${fmt(usd(big(strip(l.data))))} oUSD bond` })),
    ...settled.map(l => { const [outcome, bond] = words(l.data).map(big);
      const name = OUTCOMES[Number(outcome)];
      return { l, id: l.topics[1], tag: [name, name === 'Kept' ? 'kept' : name === 'Forfeited' ? 'forfeit' : 'neutral'], text: `${nameOf(address(l.topics[2]))}: ${name} (bond ${fmt(usd(bond))} oUSD)` }; }),
    ...lanes.map(l => ({ l, tag: [`${LANES[Number(big(strip(l.topics[2])))]} swap`, 'swap'], text: `${LANES[Number(big(strip(l.topics[2])))]} lane swap by ${nameOf(address(l.topics[3]))} at ${Number(big(strip(l.data))) / 100} bps` })),
  ].sort((a, b) => Number(BigInt(b.l.blockNumber) - BigInt(a.l.blockNumber))).slice(0, 25);
  const list = $('activity-list');
  list.replaceChildren(...(items.length ? items.map(({ l, id, tag, text }) => {
    const li = document.createElement('li');
    const badge = document.createElement('span');
    badge.className = `tag tag-${tag[1]}`;
    badge.textContent = tag[0];
    li.append(badge);
    const link = document.createElement('a');
    link.href = etherscan(l.transactionHash); link.textContent = `${short(l.transactionHash)} ↗`;
    li.append(`${text} · block ${BigInt(l.blockNumber)} `, link);
    if (id) li.append(' · ', detailsLink(id));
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
  // Exact amounts, never an unlimited cap: wallets' security scanners flag unlimited approvals from new sites.
  if (allowance < amount) await send(token, SEL.approve + word(spender) + word(amount), label);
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
  $('settle-step').textContent = 'After the window closes, the keeper settles this commitment. Unfilled plans may wait for the reference-price observation.';
  if (plan) {
    const id = `0x${words(await call(cfg.book, SEL.planId + planWords(plan)))[0]}`;
    const bond = big(words(await call(cfg.book, SEL.bondOf + word(id)))[0]);
    if (bond > 0n && ownId !== id) { ownId = id; if (!selected) showCommitment(id); }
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
  // A short name from the address; if another wallet already holds it (LabelTaken), use more of the address.
  for (const length of [8, 16, 40]) {
    const label = `guest-${me.slice(2, 2 + length).toLowerCase()}`;
    const data = SEL.join + word(0x20n) + tail(utf8Hex(label));
    try { await call(cfg.fleet, data, me); } catch (error) {
      if (/13ba9ed9/.test(error.message) && length < 40) continue;
      throw error;
    }
    await send(cfg.fleet, data, `Claim ${label}.${cfg.parent}`);
    return;
  }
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
    if (!(opensIn >= 5 && opensIn <= 60)) throw Error('Open the window 5 to 60 minutes from now: 2 minutes of notice, time to bond, and time for the reactive LP to add liquidity.');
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

// ---------------------------------------------------------------- commitment details
// Rebuilds one commitment from public logs: the plan comes from the bond transaction's calldata and is checked
// against the book's own planId, so a wallet that wraps the call (or a forged lookup) cannot show a wrong plan.
let selected = /^0x[0-9a-fA-F]{64}$/.test(query.get('commitment') ?? '') ? query.get('commitment').toLowerCase() : null;
let ownId = null;
let viewing = null;
const cache = { blocks: new Map(), senders: new Map() };
async function blockTime(number) {
  const key = BigInt(number);
  if (!cache.blocks.has(key)) cache.blocks.set(key, BigInt((await rpc('eth_getBlockByNumber', [`0x${key.toString(16)}`, false])).timestamp));
  return cache.blocks.get(key);
}
async function senderOf(hash) {
  if (!cache.senders.has(hash)) cache.senders.set(hash, (await rpc('eth_getTransactionByHash', [hash])).from);
  return cache.senders.get(hash);
}
function actorName(address) {
  for (const [role, wallet] of Object.entries(cfg.bots ?? {})) {
    if (wallet.toLowerCase() === address.toLowerCase()) return role === 'lp' ? 'reactive LP bot' : role === 'consent' ? 'treasury consented wallet' : `${role} bot`;
  }
  return nameOf(address);
}
const signed = w => { const v = big(w); return v >= 1n << 255n ? v - (1n << 256n) : v; };
const topic = value => `0x${word(value)}`;
const clock = seconds => {
  const date = new Date(Number(seconds) * 1000);
  return `${date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' })} (${date.toISOString().slice(11, 19)} UTC)`;
};

async function planFromBond(id, hash) {
  const input = strip((await rpc('eth_getTransactionByHash', [hash])).input);
  const selector = strip(SEL.commit);
  for (let at = input.indexOf(selector); at >= 0; at = input.indexOf(selector, at + 1)) {
    if (at % 2) continue;
    const w = input.slice(at + 8).match(/.{64}/g) ?? [];
    if (w.length < 8 || !/^0{24}/.test(w[0])) continue;
    const plan = { trader: `0x${w[0].slice(24)}`, poolId: `0x${w[1]}`, zeroForOne: big(w[2]) === 1n, input: big(w[3]),
      minOutput: big(w[4]), opensAt: big(w[5]), closesAt: big(w[6]), nonce: big(w[7]) };
    try { if (`0x${words(await call(cfg.book, SEL.planId + planWords(plan)))[0]}` === id) return plan; } catch { /* not this one */ }
  }
  return null;
}

async function loadCommitment(id) {
  const deploy = BigInt(cfg.deployBlock);
  const head = BigInt(await rpc('eth_blockNumber', []));
  const [bondLog] = await logs(cfg.book, [TOPIC.Committed, id], deploy, head);
  if (!bondLog) return null;
  const plan = await planFromBond(id, bondLog.transactionHash);
  if (!plan) throw Error('This bond transaction does not contain a plan matching the commitment ID.');
  const from = BigInt(bondLog.blockNumber);
  const node = `0x${words(await call(cfg.book, SEL.traderName + word(plan.trader)))[0]}`;
  const [checkedIn, filled, settled, refunded, checkpoints, prepared, markouts, published, closeQuotes] = await Promise.all([
    logs(cfg.book, [TOPIC.CheckedIn, id], from, from),
    logs(cfg.book, [TOPIC.Filled, id], from, head),
    logs(cfg.book, [TOPIC.Settled, id], from, head),
    logs(cfg.book, [TOPIC.Refunded, id], from, head),
    logs(cfg.hook, [TOPIC.WindowCheckpoint, id], from, head),
    cfg.lp ? logs(cfg.lp, [TOPIC.Prepared, id], from, head) : [],
    logs(cfg.score, [TOPIC.MarkoutRecorded, null, id], from, head),
    logs(cfg.fleet, [TOPIC.PlanPublished, node, topic(plan.trader)], from - 2000n > deploy ? from - 2000n : deploy, from),
    logs(cfg.feed, [TOPIC.QuoteRecorded, plan.poolId, topic(plan.closesAt)], from, head),
  ]);
  const settleLog = settled[0];
  let queued = []; let donated = [];
  if (settleLog && Number(big(words(settleLog.data)[0])) === 3) {
    const at = BigInt(settleLog.blockNumber);
    queued = (await logs(cfg.book, [TOPIC.PayoutQueued, plan.poolId], at, at)).filter(l => l.transactionHash === settleLog.transactionHash);
    donated = (await logs(cfg.hook, [TOPIC.PayoutDonated, plan.poolId], at, head)).slice(0, 1);
  }
  const [reference, referenceAt] = words(await call(cfg.feed, SEL.quotes + word(plan.poolId) + word(plan.zeroForOne) + word(plan.closesAt))).map(big);
  const [average, recorded] = words(await call(cfg.hook, SEL.windowAverage + word(id) + word(plan.zeroForOne))).map(big);
  const remaining = big(words(await call(cfg.book, SEL.remainingInput + planWords(plan)))[0]);
  return { id, plan, node, head, bondLog, checkedIn: checkedIn[0], filled, settleLog, refunded: refunded[0], checkpoints, prepared,
    markouts, published: published.at(-1), closeQuote: closeQuotes[0], queued: queued[0], donated: donated[0],
    reference, referenceAt, average, averageRecorded: recorded === 1n, remaining, now: await now() };
}

function explain(c) {
  const { plan } = c;
  const usdIn = (plan.zeroForOne ? cfg.keyA.currency0 : cfg.keyA.currency1).toLowerCase() === cfg.usd.toLowerCase();
  const [inSym, outSym] = usdIn ? ['oUSD', 'oWETH'] : ['oWETH', 'oUSD'];
  // Rates are output per input (1e18). Show them as USD per ETH, the way Chainlink quotes them.
  const perEth = rate => (rate === 0n ? 0 : Number(usdIn ? E * E / rate : rate) / 1e18);
  const limitRate = plan.minOutput * E / plan.input;
  const worst = perEth(limitRate);
  const filledIn = plan.input - c.remaining;
  const pct = Number(filledIn * 10_000n / plan.input) / 100;
  const pool = plan.poolId.toLowerCase() === cfg.poolA.toLowerCase() ? 'pool A' : 'pool B';
  const outcome = c.settleLog ? Number(big(words(c.settleLog.data)[0])) : 0;
  const bond = big(strip(c.bondLog.data));
  const fee = c.checkedIn ? big(words(c.checkedIn.data)[1]) : 0n;
  const atCheckIn = c.checkedIn ? perEth(big(words(c.checkedIn.data)[0])) : 0;
  const deadline = plan.closesAt + GRACE;
  let status; let why; let bondResult;
  const chainlink = c.closeQuote ? `Chainlink round ${big(words(c.closeQuote.data)[0])} (the first update at or after the close, published ` +
    `${clock(big(words(c.closeQuote.data)[2]))}) put ETH at $${fmt(perEth(c.reference))}` : null;
  const referencePast = c.referenceAt !== 0n && plan.input * c.reference < plan.minOutput * E;
  const poolPast = c.averageRecorded && c.average * plan.input / E < plan.minOutput;
  if (!c.settleLog) {
    status = 'Pending';
    bondResult = `${fmt(usd(bond))} oUSD held by the book until settlement.`;
    if (c.now < plan.opensAt) why = `Bonded. The window opens at ${clock(plan.opensAt)}.`;
    else if (c.now < plan.closesAt) why = `The window is open: ${pct}% filled so far. Filling 80% keeps the promise.`;
    else if (filledIn * 10_000n >= plan.input * 8_000n) why = 'The window closed with the promise kept. The keeper settles it within a few minutes and returns the bond.';
    else why = `The window closed ${pct}% filled. Settlement waits for the first Chainlink round at or after the close (Sepolia updates about hourly). ` +
      `If none arrives by ${clock(deadline)}, the bond is refunded without credit.`;
  } else if (outcome === 1) {
    status = 'Kept';
    why = `${pct}% of the promised ${formatAmount(plan.input)} ${inSym} was sold in the window, at least the 80% needed, so the promise was kept.`;
  } else if (outcome === 2) {
    status = 'Excused';
    why = `Only ${pct}% filled, but the market moved past the limit. ${chainlink}, and the pool's window average was $${fmt(perEth(c.average))}. ` +
      `Both were worse than your worst price of $${fmt(worst)}, so the contract excused the miss: refund without reputation credit.`;
  } else if (outcome === 3) {
    status = 'Forfeited';
    why = `Only ${pct}% of the promised ${formatAmount(plan.input)} ${inSym} was sold, below the 80% needed. ` +
      `${chainlink ? `${chainlink}, ${referencePast ? 'worse' : 'not worse'} than your worst price of $${fmt(worst)}` : 'No outside price showed the limit was unreachable'}; ` +
      `the pool's window average was ${c.averageRecorded ? `$${fmt(perEth(c.average))}, ${poolPast ? 'worse' : 'not worse'} than it` : 'not recorded'}. ` +
      'An excuse needs both the outside price and the pool average past the limit, so the bond was forfeited.';
  } else {
    status = 'Neutral refund';
    why = `Only ${pct}% filled, and no Chainlink round was published between the close and ${clock(deadline)}, so the contract had no outside price to judge the miss. ` +
      'The bond is refunded without reputation credit.';
  }
  if (c.settleLog) {
    if (outcome === 3) {
      bondResult = `${fmt(usd(bond))} oUSD went to the liquidity providers of ${pool}: queued at settlement, then donated to in-range LPs ` +
        (c.donated ? 'by the hook (see the timeline).' : 'by the next swap or keeper poke on that pool.');
    } else bondResult = `${fmt(usd(bond))} oUSD returned to ${actorName(plan.trader)} in the settlement transaction.`;
  }
  return { usdIn, inSym, outSym, worst, filledIn, pct, outcome, status, why, bondResult, bond, fee, atCheckIn };
}

async function timeline(c, info) {
  const rows = [];
  const add = (log, label) => rows.push({ log, label });
  if (c.published) add(c.published, 'Plan published in ENS (oath.plan)');
  add(c.bondLog, `Bond posted: ${fmt(usd(info.bond))} oUSD, plus a ${fmt(usd(info.fee), 4)} oUSD check-in fee`);
  for (const log of c.prepared) {
    const [lower, upper] = words(log.data).slice(0, 2).map(signed);
    add(log, `Reactive LP added liquidity at ticks ${lower} to ${upper} before the window`);
  }
  for (const log of c.checkpoints) add(log, big(words(log.data)[0]) ? 'Window close checkpoint (pool price average)' : 'Window open checkpoint');
  for (const log of c.filled) {
    const [input, output] = words(log.data).map(big);
    add(log, `Filled: sold ${fmt(usd(input), 4)} ${info.inSym} for ${fmt(usd(output), 6)} ${info.outSym} (Oath lane)`);
  }
  if (c.closeQuote) add(c.closeQuote, `Chainlink price at close recorded: $${fmt(Number(big(words(c.closeQuote.data)[1])) / 1e8)} per ETH`);
  if (c.settleLog) add(c.settleLog, `Settled: ${info.status}`);
  if (c.refunded) add(c.refunded, `Bond of ${fmt(usd(big(words(c.refunded.data)[0])))} oUSD returned to ${actorName(c.plan.trader)}`);
  if (c.queued) add(c.queued, `Bond of ${fmt(usd(big(words(c.queued.data)[0])))} oUSD queued for ${c.plan.poolId.toLowerCase() === cfg.poolA.toLowerCase() ? 'pool A' : 'pool B'} LPs`);
  if (c.donated) add(c.donated, `Queued payouts (${fmt(usd(big(words(c.donated.data)[0])))} oUSD) donated to in-range LPs`);
  for (const log of c.markouts) {
    const [markout, rolling] = words(log.data).map(signed);
    add(log, `Markout recorded: ${markout} bps (rolling ${rolling} bps), score written for ENS sync`);
  }
  rows.sort((a, b) => Number(BigInt(a.log.blockNumber) - BigInt(b.log.blockNumber)) || Number(BigInt(a.log.logIndex) - BigInt(b.log.logIndex)));
  return Promise.all(rows.map(async row => ({ ...row, time: await blockTime(row.log.blockNumber), from: await senderOf(row.log.transactionHash) })));
}

function cell(tr, value) { const td = tr.insertCell(); if (value instanceof Node) td.append(value); else td.textContent = value; return td; }
async function renderCommitment() {
  const id = selected ?? ownId;
  if (!id || !cfg) return;
  const view = $('commitment-view');
  if (viewing !== id) view.textContent = `Reading commitment ${short(id)} from Sepolia…`;
  viewing = id;
  const c = await loadCommitment(id);
  if (viewing !== id) return;
  if (!c) { view.textContent = `No bond found for ${id} on this deployment.`; return; }
  const info = explain(c);
  const rows = await timeline(c, info);
  if (viewing !== id) return;
  const settledBy = c.settleLog ? rows.find(r => r.log === c.settleLog)?.from : null;
  const summary = document.createElement('table');
  summary.innerHTML = '<caption class="sr-only">Commitment summary</caption>';
  const body = summary.createTBody();
  const trader = document.createElement('span');
  const traderLink = document.createElement('a');
  traderLink.href = `https://sepolia.etherscan.io/address/${c.plan.trader}`; traderLink.textContent = c.plan.trader;
  trader.append(`${actorName(c.plan.trader)} · `, traderLink);
  for (const [label, value] of [
    ['Commitment ID', c.id],
    ['Trader', trader],
    ['Promise', `Sell ${formatAmount(c.plan.input)} ${info.inSym} for at least ${fmt(usd(c.plan.minOutput), 6)} ${info.outSym} (worst price $${fmt(info.worst)} per ETH)`],
    ['Bond', `${fmt(usd(info.bond))} oUSD, plus a ${fmt(usd(info.fee), 4)} oUSD check-in fee${info.atCheckIn ? `. Chainlink at check-in: $${fmt(info.atCheckIn)} per ETH` : ''}`],
    ['Window', `${clock(c.plan.opensAt)} to ${clock(c.plan.closesAt)}`],
    ['Reactive LP', c.prepared.length ? 'Added liquidity around the price before the window opened' : (c.now < c.plan.opensAt ? 'Not yet (it reacts within about 2 minutes of the bond)' : 'Did not react before the window')],
    ['Filled', `${formatAmount(info.filledIn)} of ${formatAmount(c.plan.input)} ${info.inSym} (${info.pct}%). 80% keeps the promise`],
    ['Outcome', c.settleLog ? `${info.status}, settled ${settledBy && cfg.bots?.keeper?.toLowerCase() === settledBy.toLowerCase() ? 'automatically by the keeper bot' : `by ${actorName(settledBy ?? c.plan.trader)}`}` : info.status],
    ['Why', info.why],
    ['Bond went to', info.bondResult],
  ]) { const tr = body.insertRow(); const th = document.createElement('th'); th.scope = 'row'; th.textContent = label; tr.append(th); cell(tr, value); }
  const list = document.createElement('ol');
  list.className = 'timeline';
  list.setAttribute('aria-label', 'Commitment timeline');
  for (const row of rows) {
    const li = document.createElement('li');
    const link = document.createElement('a');
    link.href = etherscan(row.log.transactionHash); link.textContent = `${short(row.log.transactionHash)} ↗`;
    li.append(`${new Date(Number(row.time) * 1000).toLocaleTimeString()} · ${row.label} · by ${actorName(row.from)} `, link);
    list.append(li);
  }
  const heading = document.createElement('h3');
  heading.textContent = 'Timeline';
  view.replaceChildren(summary, heading, list);
}
function showCommitment(id, scroll = false) {
  selected = id.toLowerCase() === ownId?.toLowerCase() && !scroll ? null : id.toLowerCase();
  const url = new URL(location.href);
  if (selected) url.searchParams.set('commitment', selected); else url.searchParams.delete('commitment');
  history.replaceState(null, '', url);
  $('commitment-id').value = id;
  if (scroll) $('commitment').scrollIntoView({ behavior: 'smooth' });
  return renderCommitment().catch(error => { $('commitment-view').textContent = `Could not read this commitment: ${error.message.split('\n')[0]}`; });
}
$('commitment-form').onsubmit = event => {
  event.preventDefault();
  const id = $('commitment-id').value.trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(id)) { $('commitment-view').textContent = 'Enter a commitment ID: 0x followed by 64 hex characters.'; return; }
  showCommitment(id, true);
};

// ---------------------------------------------------------------- start
let loops = 0;
async function loop() {
  // Plans change every few minutes at most: the reasons are re-read every second minute, not on every pass.
  const reasons = loops++ % 4 === 0 ? renderReasons().catch(error => { $('agent-reasons').textContent = `Could not read the plan transactions: ${error.message}`; }) : null;
  await Promise.allSettled([reasons, renderMarket(), renderAgents(), renderActivity(), renderCommitment().catch(error => {
    $('commitment-view').textContent = `Could not read this commitment: ${error.message.split('\n')[0]}`;
  }), refresh().catch(() => {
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
  replay.href = './evidence.html#replay';
  replay.textContent = 'View the recorded Sepolia trade';
  $('status').append(' ', replay);
});
