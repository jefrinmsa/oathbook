// Renders protocol drills: every element with data-drill="<file>.json" gets that drill (scripts/drill-v2.mjs,
// scripts/drill-v3.mjs). Fork runs are labelled as such; Sepolia runs link each step to Etherscan.
const LANES = ['Normal', 'Oath', 'Promise-breaker', 'Front-run'];
const OUTCOMES = ['Pending', 'Kept', 'Excused', 'Forfeited', 'Neutral refund'];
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

/** The pitch scenes, each with the evidence the drill recorded for it (fleet drills only). */
function scenes(drill) {
  const steps = drill.steps;
  const events = (scenario, name) => steps.filter(step => step.scenario.startsWith(scenario))
    .flatMap(step => step.events.filter(event => event.name === name).map(event => ({ step, args: event.args })));
  const laneOf = scenario => events(scenario, 'LaneCharged').map(({ args }) => `${LANES[args.lane]} lane, ${Number(args.fee) / 100} bps`);
  const outcome = scenario => events(scenario, 'Settled').map(({ args }) => OUTCOMES[args.outcome]).join(', ');
  const rejected = steps.find(step => step.revert === 'LimitTooClose');
  const toxic = events('Cheater: informed agent', 'ToxicFlow')[0];
  const drop = events('Cheater: informed agent', 'TierChanged')[0];
  const pruned = events('Prune', 'Pruned');
  const spawned = events('Respawn', 'Spawned')[0];
  const locked = events('Respawn', 'Locked')[0];
  const poolB = laneOf('Treasury trade 4 on pool B');
  const rows = [
    ['Limit too close to the price', rejected ? `Check-in reverted with ${rejected.revert}` : null, rejected ? 'Rejected' : null],
    ['Split copycat', laneOf('Cheater: split copycat').join('; '), 'Surcharged'],
    ['Arbitrage toward the reference', laneOf('Arbitrage toward the reference').join('; '), 'Normal fee'],
    ['Pool pusher fakes an excuse', events('Cheater: pool pusher', 'PayoutDonated').length ? 'Pushed pool B 15% past its limit; the reference did not move; the bond was donated to LPs' : null,
      outcome('Cheater: pool pusher')],
    ['Informed agent keeps its word', toxic && drop ? `Kept every promise, rolling markout ${toxic.args.rollingBps} bps: ToxicFlow, tier T${drop.args.fromTier} to T${drop.args.toTier}` : null,
      outcome('Cheater: informed agent')],
    ['Two breaks in ten', pruned.length ? pruned.map(({ args }) => `${args.label} pruned after ${args.breaks} breaks`).join('; ') : null, pruned.length ? 'Subname pruned' : null],
    ['Respawn after prunes', spawned ? `${spawned.args.label} spawned locked at T0${locked ? ` for ${locked.args.announcements} announcements` : ''}` : null,
      outcome('Respawned payroll trades while locked') ? `Locked child traded: ${outcome('Respawned payroll trades while locked')}` : null],
    ['Second pool reads the ENS tier', poolB.length ? `Treasury's pool B swap: ${poolB.join('; ')} (fee from its oath.tier in ENS)` : null, outcome('Treasury trade 4 on pool B')],
  ];
  return rows.filter(([, evidence]) => evidence).map(([scene, evidence, result]) => [scene, evidence, result || '—']);
}

function render(drill, root, eyebrow) {
  const { summary } = drill;
  if (eyebrow) eyebrow.textContent = `V${drill.version ?? 2} DRILL · ${drill.network === 'sepolia' ? 'ETHEREUM SEPOLIA' : 'SEPOLIA FORK'}`;
  const fee = lane => summary.laneTable.find(row => row.lane === lane)?.feeBps.join(' / ') ?? '–';
  const ens = summary.ensSnapshots;
  root.replaceChildren(...[
    el('div', { class: 'metrics' },
      el('div', {}, el('strong', {}, `${fee('Oath')} bps`), el('span', {}, 'Oath lane by tier')),
      el('div', {}, el('strong', {}, `${summary.payouts.donatedUsd} USD`), el('span', {}, 'Forfeits and fees donated to LPs')),
      el('div', {}, el('strong', {}, ens.map(snapshot => snapshot.records['oath.tier']).join(' → ')),
        el('span', {}, 'oath.tier read back from ENS'))),
    summary.fleet ? [
      el('div', { class: 'terminal-head' }, el('span', {}, 'Scenes'), el('span', {}, 'evidence recorded by this run')),
      el('div', { class: 'scenes' }, table('Drill scenes', ['Scene', 'What the contracts did', 'Result'], scenes(drill))),
    ] : null,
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
        summary.planner.map(row => [row.role, row.source === 'rules' ? 'Rule-based fallback' : `${row.source === 'claude' ? 'Claude' : row.source[0].toUpperCase() + row.source.slice(1)} (${row.model})`,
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

for (const root of document.querySelectorAll('[data-drill]')) {
  const eyebrow = root.closest('section')?.querySelector('.drill-eyebrow');
  fetch(`./${root.dataset.drill}`).then(response => {
    if (!response.ok) throw Error(`HTTP ${response.status}`);
    return response.json();
  }).then(drill => render(drill, root, eyebrow)).catch(error => {
    root.textContent = `Drill evidence is unavailable (${error.message}).`;
  });
}
