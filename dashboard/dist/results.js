// Renders the measured results (scripts/results.mjs -> results.json): each number labelled by its source.
const root = document.getElementById('results-body');
const el = (tag, attrs = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === 'class') node.className = value; else node.setAttribute(key, value);
  }
  for (const child of children.flat()) if (child != null) node.append(child);
  return node;
};
const n = (value, digits = 2) => (value === null || value === undefined ? '—'
  : Number(value).toLocaleString('en-US', { maximumFractionDigits: digits }));
const signed = value => (value > 0 ? `+${n(value)}` : n(value));
const table = (caption, head, rows) => el('div', { class: 'table-scroll' }, el('table', {},
  el('caption', { class: 'sr-only' }, caption),
  el('thead', {}, el('tr', {}, head.map(text => el('th', { scope: 'col' }, text)))),
  el('tbody', {}, rows.map(row => el('tr', {}, row.map(cell => el('td', {}, cell)))))));

function render(r) {
  const { frontRun, paired, leakBps, breakEven } = r.controlled;
  const thin = frontRun.find(x => x.depth === 1);
  const deeper = frontRun.find(x => x.depth === 3);
  const live = r.live;
  const summary = [
    ['Front-runner profit, announced trade moves the pool ~2%', `${signed(thin.withoutProfitBps)} bps`, `${signed(thin.withProfitBps)} bps`, 'Controlled'],
    ['Front-runner profit, pool 3x deeper', `${signed(deeper.withoutProfitBps)} bps`, `${signed(deeper.withProfitBps)} bps`, 'Controlled'],
    ['Honest execution cost vs reference', `${n(paired.none.executionCostBps)} bps`, `${n(paired.discount.executionCostBps)} bps`, 'Controlled'],
    ['Honest total cost with modelled gas', `${n(paired.none.traderCostBps)} bps`, `${n(paired.discount.traderCostBps)} bps`, 'Controlled'],
    ['LP net after markout, before gas', `${n(paired.none.lpNetBeforeGasBps)} bps`, `${n(paired.discount.lpNetBeforeGasBps)} bps`, 'Controlled'],
    ['Pre-window drift on an unhooked pool', '—', `${n(leakBps, 3)} bps`, 'Controlled'],
    ...(live ? [
      ['Live bonded plans', '—', `${live.plans.total}: ${live.plans.Kept} kept, ${live.plans.Forfeited} forfeited, ${live.plans['Neutral refund']} neutral, ${live.plans.Pending} pending`, 'Live Sepolia'],
      ...(live.honestCost.sinceArbitrageFix?.n ? [['Live kept plans since the arbitrage fixes: cost vs Chainlink at fill', '—', `mean ${n(live.honestCost.sinceArbitrageFix.meanBps)} bps over ${live.honestCost.sinceArbitrageFix.n} (the T0 fee is 30 bps)`, 'Live Sepolia']] : []),
      ...(live.honestCost.n ? [['Live kept plans: cost vs Chainlink at each fill', '—', `mean ${n(live.honestCost.atFill.meanBps)} bps over ${live.honestCost.n} (high values: the pool had not yet followed a Chainlink move; see the full tables)`, 'Live Sepolia']] : []),
      ['Live bonded flow to LPs: fees + donations - markout cost', '—', `${n(live.lp.bondedNetUsd, 4)} oUSD`, 'Live Sepolia'],
    ] : []),
  ];
  root.replaceChildren(
    table('Results with and without Oathbook', ['Measure', 'Without Oathbook', 'With Oathbook', 'Source'], summary),
    el('div', { class: 'terminal-head' }, el('span', {}, 'Front-runner profit by pool depth'), el('span', {}, 'controlled, bps of its trade')),
    table('Front-runner profit by pool depth', ['Pool depth', 'Plain 0.3% pool', 'Oathbook', 'Honest agent, plain', 'Honest agent, Oathbook'],
      frontRun.map(x => [`${x.depth}x`, signed(x.withoutProfitBps), signed(x.withProfitBps), n(x.withoutAgentCostBps), n(x.withAgentCostBps)])),
    el('div', { class: 'terminal-head' }, el('span', {}, 'Break-even trade size'), el('span', {}, 'S* with measured leak')),
    table('Break-even trade size', ['Tier', 'Controlled (tokens)', 'Live gas at 20 gwei (USD)', 'Live gas at 0.01 gwei (USD)'],
      breakEven.map(x => [x.tier, x.controlledWithLeak ? n(x.controlledWithLeak, 0) : 'never', x.l1WithLeakUsd ? n(x.l1WithLeakUsd, 0) : (live ? 'never' : '—'),
        x.l2WithLeakUsd ? n(x.l2WithLeakUsd, 2) : (live ? 'never' : '—')])),
    el('details', {}, el('summary', {}, 'Assumptions'), el('ul', {}, r.assumptions.map(text => el('li', {}, text)))),
    el('p', { class: 'caption' }, `Generated ${r.generatedAt}${live ? ` (live data as of Sepolia block ${live.asOf.block})` : ''} by `, el('code', {}, r.reproduce), '. ',
      el('a', { href: 'https://github.com/jefrinmsa/oathbook/blob/main/docs/results.md' }, 'Full tables, lanes and outcomes'), '.'),
  );
}

fetch('./results.json').then(response => {
  if (!response.ok) throw Error(`HTTP ${response.status}`);
  return response.json();
}).then(render).catch(error => { root.textContent = `Results are unavailable (${error.message}).`; });
