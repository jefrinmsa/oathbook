// Renders the v2 fork drill (scripts/drill-v2.mjs) from drill.json.
const LANES = ['Normal', 'Oath', 'Promise-breaker', 'Front-run'];
const root = document.getElementById('drill-body');
const short = hash => `${hash.slice(0, 10)}…${hash.slice(-6)}`;
const el = (tag, attrs = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === 'class') node.className = value; else node.setAttribute(key, value);
  }
  for (const child of children.flat()) if (child != null) node.append(child);
  return node;
};

function table(caption, head, rows) {
  return el('div', { class: 'table-scroll' }, el('table', {}, el('caption', { class: 'sr-only' }, caption),
    el('thead', {}, el('tr', {}, head.map(text => el('th', { scope: 'col' }, text)))),
    el('tbody', {}, rows.map(row => el('tr', {}, row.map(cell => el('td', {}, cell)))))));
}

function render(drill) {
  const { summary } = drill;
  const eyebrow = document.getElementById('drill-eyebrow');
  if (eyebrow) eyebrow.textContent = `V${drill.version ?? 2} DRILL · ${drill.network === 'sepolia' ? 'ETHEREUM SEPOLIA' : 'SEPOLIA FORK'}`;
  const fee = lane => summary.laneTable.find(row => row.lane === lane)?.feeBps.join(' / ') ?? '–';
  const ens = summary.ensSnapshots;
  root.replaceChildren(...[
    el('div', { class: 'metrics' },
      el('div', {}, el('strong', {}, `${fee('Oath')} bps`), el('span', {}, 'Oath lane by tier')),
      el('div', {}, el('strong', {}, `${summary.payouts.donatedUsd} USD`), el('span', {}, 'Forfeits and fees donated to LPs')),
      el('div', {}, el('strong', {}, ens.map(snapshot => snapshot.records['oath.tier']).join(' → ')),
        el('span', {}, 'oath.tier read back from ENS'))),
    el('div', { class: 'terminal-head' }, el('span', {}, 'Fee lanes'), el('span', {}, 'gas includes router overhead')),
    table('Fee lane results', ['Lane', 'Swaps', 'Fee (bps)', 'Average gas'],
      summary.laneTable.map(row => [row.lane, String(row.swaps), row.feeBps.join(' / '), row.averageGas.toLocaleString()])),
    el('div', { class: 'terminal-head' }, el('span', {}, 'Bond outcomes')),
    table('Settlement outcomes', ['Scenario', 'Outcome', 'Bond (USD)'],
      summary.outcomes.map(row => [row.scenario, row.outcome, row.bond])),
    summary.fleet ? [
      el('div', { class: 'terminal-head' }, el('span', {}, 'Agent fleet on ENS'), el('span', {}, 'one agent per subname')),
      table('Agent fleet', ['Name', 'Resolves to', 'Status', 'Tier', 'Locked'],
        summary.fleet.map(row => [row.name, row.address ? short(row.address) : '—', row.status || '—', `T${row.tier}`,
          row.locked ? `${row.locked} more` : '—'])),
    ] : null,
    el('div', { class: 'terminal-head' }, el('span', {}, 'Tier after each scenario')),
    table('Tier history', ['After', ...(summary.tiers[0]?.agent ? ['Agent'] : []), 'Tier', 'Rolling markout (bps)'],
      summary.tiers.map(row => [row.after, ...(row.agent ? [row.agent.split('.')[0]] : []), `T${row.tier}`, String(row.rollingMarkoutBps)])),
    el('div', { class: 'terminal-head' }, el('span', {}, 'ENS records written by the protocol')),
    table('ENS snapshots', ['After', ...Object.keys(ens[0]?.records ?? {})],
      ens.map(row => [row.after, ...Object.values(row.records).map(value => value ?? '—')])),
    summary.planner ? [
      el('div', { class: 'terminal-head' }, el('span', {}, 'Plans drafted by the agents'),
        el('span', {}, 'checked in code before publishing')),
      table('Planner drafts', ['Agent', 'Drafted by', 'Size (USD)', 'Limit (bps of R)', 'Window (min)'],
        summary.planner.map(row => [row.role, row.source === 'claude' ? `Claude (${row.model})` : 'Rule-based fallback',
          String(row.sizeUsd), String(row.minRateBps), String(row.windowMinutes)])),
    ] : null,
    el('details', {}, el('summary', {}, `All ${drill.steps.length} ${drill.network === 'sepolia' ? 'Sepolia' : 'fork'} transactions`),
      el('ol', { 'aria-label': 'Drill transactions' }, drill.steps.map(step => {
        const lane = step.events.find(event => event.name === 'LaneCharged');
        const outcome = step.revert ? `reverted: ${step.revert}`
          : lane ? `${LANES[lane.args.lane]} · ${Number(lane.args.fee) / 100} bps` : step.status;
        return el('li', {}, el('span', {}, el('strong', {}, step.scenario), ` · ${step.label}`),
          el('span', { class: 'timeline-time' }, outcome),
          drill.network === 'sepolia'
            ? el('a', { href: `https://sepolia.etherscan.io/tx/${step.hash}`, 'aria-label': `View ${step.label} on Etherscan` }, `${short(step.hash)} ↗`)
            : el('code', { title: step.hash }, short(step.hash)));
      }))),
    el('p', { class: 'caption' }, `${drill.disclosure} ${drill.network === 'sepolia' ? 'From' : 'Fork of'} Sepolia block ${drill.startBlock ?? drill.forkBlock}; generated ${drill.generatedAt}.`),
  ].flat().filter(Boolean));
}

fetch('./drill.json').then(response => {
  if (!response.ok) throw Error(`HTTP ${response.status}`);
  return response.json();
}).then(render).catch(error => {
  root.textContent = `Drill evidence is unavailable (${error.message}).`;
});
