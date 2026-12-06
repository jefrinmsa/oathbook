// Oathbook landing page: every figure is read live from Ethereum Sepolia. The hero model assembles as each read
// arrives (block, Chainlink, ENS records, swaps); a read that fails leaves its part apart and says so.
import { mountOathModel } from './hero3d.js';
import { CONFIG, LANE_KEYS, OUTCOMES, SEL, TIER_FEE, TOPIC, big, blockNumber, call, decodePlan, dnsEncode, ensText, fleetNames, logs, words } from './chain.js';

const $ = id => document.getElementById(id);
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const LANE_INFO = { oath: ['Oath', '0.30–0.05%'], normal: ['Normal', '0.30%'], frontrun: ['Front-run', '0.60%'], breaker: ['Breaker', '1.00%'] };
const short = hex => `${hex.slice(0, 8)}…${hex.slice(-4)}`;
const fmt = (n, digits = 2) => n.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits });
const ICON = {
  dot: '<svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="6" fill="#2f48e6"/></svg>',
  ring: '<svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7" fill="none" stroke="#101113" stroke-width="2" stroke-dasharray="36 8"/></svg>',
  pulse: '<svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M2 11h4l2-6 4 10 2-4h4" fill="none" stroke="#c8553a" stroke-width="1.8" stroke-linejoin="round"/></svg>',
  check: '<svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 1.5l2.2 1.6 2.7-.2.9 2.6 2.2 1.6-.8 2.6.8 2.6-2.2 1.6-.9 2.6-2.7-.2L10 18.5l-2.2-1.6-2.7.2-.9-2.6-2.2-1.6.8-2.6-.8-2.6 2.2-1.6.9-2.6 2.7.2z" fill="#101113"/><path d="M6.6 10.2l2.2 2.2 4.6-4.8" fill="none" stroke="#fff" stroke-width="1.8"/></svg>',
  cross: '<svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M5 5l10 10M15 5L5 15" stroke="#c8553a" stroke-width="2"/></svg>',
};

let cfg;
let names = null; // fleet names from Spawned events, loaded on demand
let wallets = {};

// ---------------------------------------------------------------- the model
let model = null;
// The full intro plays once per session (and never with reduced motion); later visits assemble in place.
const introMode = !reducedMotion && !sessionStorage.getItem('oathbook-intro-seen');
const canvas = $('oath-model');
if (introMode) {
  document.body.classList.add('intro-on');
  $('intro').hidden = false;
  $('intro-stage').append(canvas);
}
try {
  model = mountOathModel(canvas, {
    mode: reducedMotion ? 'static' : introMode ? 'intro' : 'inline',
    onSwapHover: swap => {
      const tip = $('swap-tip');
      if (!swap) { tip.hidden = true; return; }
      const [lane, fee] = LANE_INFO[swap.lane];
      tip.innerHTML = '';
      const title = document.createElement('strong');
      title.textContent = `${lane} lane · ${fee}`;
      tip.append(title, `${swap.who} · block ${swap.block}`, document.createElement('br'), `${short(swap.hash)} · click to open on Etherscan`);
      tip.hidden = false;
    },
    onSwapClick: swap => window.open(`https://sepolia.etherscan.io/tx/${swap.hash}`, '_blank', 'noopener'),
  });
} catch (error) {
  $('oath-model').hidden = true;
  caption('The 3D view needs WebGL, which this browser has turned off. Every live figure below still loads.');
}
function caption(text) { const el = $('visual-caption'); el.textContent = text; el.hidden = false; }

// When the model has assembled (or on Skip, or after a safety timeout), it glides from full screen into the hero.
// The glide is one GPU-composited transform (translate + scale), sized so the model ends exactly as large as it is
// in the hero; then the canvas moves into the hero once. Nothing re-renders at a new size mid-glide.
let placed = false;
function placeModel() {
  if (!introMode || placed) return;
  placed = true;
  sessionStorage.setItem('oathbook-intro-seen', '1');
  const stageEl = $('intro-stage');
  const hero = document.querySelector('.hero-visual');
  const target = hero.getBoundingClientRect();
  const vw = innerWidth, vh = innerHeight;
  const size = (w, h) => h / (model ? model.distanceFor(w / h) : 1); // on-screen size of the model ~ height / distance
  const scale = size(target.width, target.height) / size(vw, vh);
  const dx = target.left + target.width / 2 - vw / 2;
  const dy = target.top + target.height / 2 - vh / 2;
  stageEl.style.transform = `translate(${dx}px, ${dy}px) scale(${scale})`;
  document.body.classList.add('intro-reveal');
  let finished = false;
  const settle = () => {
    if (finished) return;
    finished = true;
    hero.prepend(canvas);
    // Sharpen a moment later, when nothing is moving, so the hand-off itself stays fluid.
    setTimeout(() => (window.requestIdleCallback ?? setTimeout)(() => model?.setQuality(true)), 1800);
    stageEl.style.transform = '';
    $('intro').hidden = true;
    document.body.classList.remove('intro-on');
    setTimeout(() => document.body.classList.remove('intro-reveal'), 1600);
  };
  stageEl.addEventListener('transitionend', event => { if (event.propertyName === 'transform') settle(); });
  setTimeout(settle, 1900);
}
if (introMode) {
  if (model) model.onAssembled(() => setTimeout(placeModel, 700)); // a beat to admire the finished model
  else placeModel();
  $('intro-skip').onclick = () => { model?.finish(); setTimeout(placeModel, 350); };
  setTimeout(() => { model?.finish(); setTimeout(placeModel, 400); }, 16000); // never hold the page hostage to a slow read
}

const stages = {};
function stage(name, ok, detail) {
  stages[name] = ok;
  for (const li of document.querySelectorAll(`#load-status [data-stage="${name}"], #intro-status [data-stage="${name}"]`)) {
    li.dataset.state = ok ? 'ok' : 'failed';
    if (detail) li.textContent = detail;
  }
  model?.stage(name, ok);
  if (Object.keys(stages).length === 4) {
    const list = $('load-status');
    list.classList.add('done');
    if (Object.values(stages).some(v => !v)) list.classList.add('keep');
  }
}
function chip(id, html, icon) {
  const el = $(id);
  el.innerHTML = `<span class="value">${html}</span>${ICON[icon]}`;
}
function chipFailed(id, label) { chip(id, `${label}: unavailable`, 'cross'); }

// ---------------------------------------------------------------- live reads
async function readBlock() {
  const head = await blockNumber();
  $('block').textContent = `Block #${head.toLocaleString('en-US')}`;
  $('block-dot').classList.add('on');
  return head;
}
async function readPrice() {
  const [, answer, , updated] = words(await call(cfg.aggregator, SEL.latestRoundData)).map(big);
  return { usd: Number(answer) / 1e8, updated: Number(updated) };
}
async function readAgents() {
  const agents = Object.values(cfg.agents);
  return Promise.all(agents.map(async agent => {
    const [tier, markout, score] = await Promise.all(['oath.tier', 'oath.markout', 'oath.score'].map(key => ensText(cfg.resolver, agent.dns, agent.node, key)));
    return { ...agent, tier, markout, score };
  }));
}
async function readActivity(head) {
  const deploy = BigInt(cfg.deployBlock);
  const recentFrom = head - 3600n > deploy ? head - 3600n : deploy; // about 12 hours of 12-second blocks
  const [lanes, settled] = await Promise.all([logs(cfg.hook, TOPIC.LaneCharged, recentFrom, head), logs(cfg.book, TOPIC.Settled, deploy, head)]);
  return { lanes, settled, hours: Math.round(Number(head - recentFrom) * 12 / 3600) };
}

function nameOf(address) {
  const a = address.toLowerCase();
  if (a === '0x0000000000000000000000000000000000000000') return 'public swap';
  return wallets[a] ?? `guest ${short(address)}`;
}

async function start() {
  cfg = await (await fetch(`./${CONFIG}`)).json();
  for (const agent of Object.values(cfg.agents)) wallets[agent.wallet.toLowerCase()] = agent.name.split('.')[0];
  for (const [role, wallet] of Object.entries(cfg.bots ?? {})) wallets[wallet.toLowerCase()] = `${role} bot`;

  const blockRead = readBlock().then(head => { stage('block', true, `Sepolia block ${head.toLocaleString('en-US')}`); return head; },
    error => { stage('block', false, 'Sepolia block: no response'); throw error; });

  readPrice().then(price => {
    const minutes = Math.max(0, Math.round((Date.now() / 1000 - price.updated) / 60));
    stage('price', true, `Chainlink ETH/USD $${fmt(price.usd)}`);
    caption(`Chainlink ETH/USD $${fmt(price.usd)} · updated ${minutes} min ago. Each cube is a real swap: hover for details.`);
  }, () => stage('price', false, 'Chainlink ETH/USD: no response'));

  readAgents().then(agents => {
    stage('ens', true, `${agents.length} agent records in ENS`);
    const order = ['T2', 'T1', 'T0'];
    const best = agents.filter(a => order.includes(a.tier)).sort((x, y) => order.indexOf(x.tier) - order.indexOf(y.tier))[0];
    if (best) chip('chip-tier', `Top tier: ${best.tier} (${TIER_FEE[best.tier]})`, 'dot');
    else chip('chip-tier', 'Top tier: none yet', 'dot');
    // Guests earn tiers too: check the fleet's recent subnames and show whoever holds the top tier, read from ENS.
    blockRead.then(head => fleetNames(cfg, head)).then(async names => {
      const team = new Set(Object.values(cfg.agents).map(a => a.wallet.toLowerCase()));
      const guests = names.filter(n => !team.has(n.wallet.toLowerCase())).slice(-40);
      const tiers = await Promise.all(guests.map(g => ensText(cfg.resolver, dnsEncode(`${g.label}.${cfg.parent}`), g.node, 'oath.tier').catch(() => '')));
      const all = [...agents.map(a => ({ tier: a.tier, label: a.name.split('.')[0] })), ...guests.map((g, i) => ({ tier: tiers[i], label: g.label }))];
      const top = all.filter(a => order.includes(a.tier)).sort((x, y) => order.indexOf(x.tier) - order.indexOf(y.tier))[0];
      if (top && top.tier !== 'T0') chip('chip-tier', `Top tier: ${top.tier} (${TIER_FEE[top.tier]}) · ${top.label}`, 'dot');
    }).catch(() => {});
    const treasury = agents.find(a => a.name.startsWith('treasury.'));
    const markout = treasury?.markout;
    if (markout) chip('chip-markout', `Treasury markout: <span class="num">${Number(markout) > 0 ? '+' : ''}${markout} bps</span>`, 'pulse');
    else chip('chip-markout', 'Treasury markout: not yet recorded', 'pulse');
  }, () => { stage('ens', false, 'Agent records in ENS: no response'); chipFailed('chip-tier', 'Top tier'); chipFailed('chip-markout', 'Treasury markout'); });

  blockRead.then(readActivity).then(({ lanes, settled, hours }) => {
    const swaps = lanes.map(log => ({ lane: LANE_KEYS[Number(BigInt(log.topics[2]))], hash: log.transactionHash, block: Number(BigInt(log.blockNumber)), who: nameOf(`0x${log.topics[3].slice(26)}`) }))
      .reverse();
    model?.setSwaps(swaps);
    stage('activity', true, `${swaps.length} swaps in the last ${hours} hours`);
    for (const key of LANE_KEYS) {
      const n = swaps.filter(s => s.lane === key).length;
      $(`count-${key}`).textContent = `${n} ${n === 1 ? 'swap' : 'swaps'} in the last ${hours} hours · live`;
    }
    const outcomes = settled.map(log => OUTCOMES[Number(big(words(log.data)[0]))]);
    const kept = outcomes.filter(o => o === 'Kept').length;
    if (outcomes.length) chip('chip-bonds', `2% bonds kept: ${Math.round((kept / outcomes.length) * 100)}% (${kept}/${outcomes.length})`, 'ring');
    else chip('chip-bonds', '2% bonds kept: none settled yet', 'ring');
    const missed = outcomes.filter(o => o !== 'Kept');
    const forfeited = missed.filter(o => o === 'Forfeited').length;
    chip('chip-breaks', `Breaks forfeited: ${forfeited}/${missed.length}`, 'check');
  }).catch(() => { stage('activity', false, 'Swaps by fee lane: no response'); chipFailed('chip-bonds', '2% bonds kept'); chipFailed('chip-breaks', 'Breaks forfeited'); });

  // New blocks give the movement a push.
  let lastHead = 0n;
  setInterval(async () => {
    try {
      const head = await blockNumber();
      if (head !== lastHead) { lastHead = head; $('block').textContent = `Block #${head.toLocaleString('en-US')}`; model?.tick(); }
    } catch { /* keep the last block shown */ }
  }, 12_000);
}

// ---------------------------------------------------------------- inspect any oathbook-agents.eth name
async function inspect(raw) {
  const card = $('inspect-card');
  const name = raw.trim().toLowerCase();
  card.hidden = false;
  card.textContent = `Reading ${name} from ENS…`;
  const suffix = `.${cfg.parent}`;
  if (!name.endsWith(suffix) || name.length <= suffix.length) { card.textContent = `Enter a name ending in ${suffix}, such as treasury${suffix}.`; return; }
  const label = name.slice(0, -suffix.length);
  let entry = Object.values(cfg.agents).find(a => a.name === name);
  if (!entry) {
    names ??= await fleetNames(cfg, await blockNumber());
    const found = names.find(n => n.label === label);
    if (found) entry = { name, node: found.node, dns: dnsEncode(name), wallet: found.wallet };
  }
  if (!entry) { card.textContent = `${name} isn't an Oathbook agent or guest yet. Claim a guest name on the live market.`; return; }
  const keys = ['oath.status', 'oath.tier', 'oath.score', 'oath.markout', 'oath.plan'];
  const [status, tier, score, markout, planRecord] = await Promise.all(keys.map(key => ensText(cfg.resolver, entry.dns, entry.node, key)));
  const plan = planRecord ? decodePlan(planRecord) : null;
  let planText = 'none announced';
  if (plan) {
    const sellsUsd = (plan.zeroForOne ? cfg.keyA.currency0 : cfg.keyA.currency1).toLowerCase() === cfg.usd.toLowerCase();
    const amount = Number(plan.input) / 1e18;
    const time = s => new Date(Number(s) * 1000).toISOString().slice(11, 16);
    planText = `sell ${fmt(amount, sellsUsd ? 2 : 4)} ${sellsUsd ? 'oUSD' : 'oWETH'} on pool ${plan.poolId.toLowerCase() === cfg.poolA.toLowerCase() ? 'A' : 'B'}, window ${time(plan.opensAt)}–${time(plan.closesAt)} UTC`;
  }
  card.innerHTML = '';
  const title = document.createElement('h3');
  title.textContent = name;
  const badge = document.createElement('span');
  badge.className = `badge ${status === 'pruned' ? 'red' : status === 'active' ? '' : 'grey'}`;
  badge.textContent = status || 'no status';
  title.append(' ', badge);
  const dl = document.createElement('dl');
  for (const [k, v] of [['Tier', tier ? `${tier} · Oath fee ${TIER_FEE[tier] ?? '–'}` : 'T0 · not yet scored'], ['Score', score || '–'],
    ['Markout', markout ? `${markout} bps` : '–'], ['Plan', planText], ['Wallet', entry.wallet]]) {
    const dt = document.createElement('dt'); dt.textContent = k;
    const dd = document.createElement('dd'); dd.textContent = v;
    dl.append(dt, dd);
  }
  const actions = document.createElement('div');
  actions.className = 'actions';
  const ens = document.createElement('a'); ens.href = `https://sepolia.app.ens.domains/${name}`; ens.textContent = 'Open in the ENS app ↗'; ens.target = '_blank'; ens.rel = 'noopener';
  const trade = document.createElement('a'); trade.href = './try.html'; trade.textContent = 'Trade as a guest →';
  actions.append(ens, trade);
  const source = document.createElement('p');
  source.className = 'hint';
  source.style.margin = '10px 0 0';
  source.innerHTML = '<span class="source live">Live</span> read from the ENSv2 resolver on Sepolia just now.';
  card.append(title, dl, actions, source);
}
$('inspect-form').onsubmit = event => {
  event.preventDefault();
  inspect($('inspect-name').value).catch(error => { $('inspect-card').textContent = `Could not read ENS: ${error.message.split('\n')[0]}`; });
};
for (const button of document.querySelectorAll('.hint [data-name]')) {
  button.onclick = () => { $('inspect-name').value = button.dataset.name; $('inspect-form').requestSubmit(); };
}

start().catch(() => {
  for (const name of ['block', 'price', 'ens', 'activity']) if (!(name in stages)) stage(name, false);
});
