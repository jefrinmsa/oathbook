// "Who benefits": every figure is read from results.json (npm run results), so the panel never drifts from the data.
const set = (key, text) => { for (const el of document.querySelectorAll(`[data-b="${key}"]`)) el.textContent = text; };
const pct = bps => `${(bps / 100).toFixed(2)}%`;
const num = (value, digits = 2) => Number(value).toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits });
const signed = (value, digits = 2) => `${value > 0 ? '+' : value < 0 ? '−' : ''}${num(Math.abs(value), digits)}`;

fetch('./results.json').then(response => {
  if (!response.ok) throw Error(`results.json returned HTTP ${response.status}`);
  return response.json();
}).then(results => {
  const c = results.controlled;
  const fees = c.frontRunFees;
  set('tierFee', `${pct(fees.withoutAgentBps)} → ${pct(fees.withAgentBps)}`);

  const thin = c.frontRun.find(row => row.depth === 1);
  const flip = c.frontRun.find(row => row.withProfitBps < 0 && row.withoutProfitBps > 0);
  set('frontRunCut', `A copier's profit on a pool the trade moves ~2%: ${num(thin.withoutProfitBps)} bps without Oathbook, ${num(thin.withProfitBps)} bps with it.`);
  set('frontRunFlip', flip
    ? `With a ${flip.depth}× deeper pool, copying stops paying: ${signed(flip.withoutProfitBps)} bps becomes ${signed(flip.withProfitBps)} bps.`
    : 'In these runs the surcharge never turned copying into a loss.');

  const tiers = c.breakEven.filter(row => row.controlledWithLeak);
  set('breakEven', tiers.length
    ? `Worth announcing above about ${tiers.map(row => `${Math.round(row.controlledWithLeak)} USD at ${row.tier}`).join(', ')}. Smaller trades pay more in gas than the discount saves.`
    : 'No break-even size in these runs.');

  const lp = results.live?.lp;
  if (lp) {
    set('lpNet', `${signed(lp.bondedNetUsd)} test USD`);
    set('lpParts', `Made of ${num(lp.donatedUsd)} in forfeited bonds, ${num(lp.oathLaneFeesUsd)} in Oath-lane fees and ${signed(-lp.bondedMarkoutCostUsd)} from price moves after bonded trades.`);
    set('lpWarning', `For scale: all swaps on the live pool paid LPs ${num(lp.allFeesUsd)} in fees, most of it from arbitrage at the normal 0.30%.`);
  } else {
    for (const key of ['lpNet', 'lpParts', 'lpWarning']) set(key, 'No live figures in this results file.');
  }
  const discount = c.paired.discount;
  set('lpDiscount', `The cost, measured: at the ${pct(discount.feeBps)} discount, LP net on the controlled trade is ${signed(discount.lpNetBps)} bps (${signed(c.paired.none.lpNetBps)} bps without an announcement). Bonds and surcharges pay for the discount.`);

  const laneFee = name => Math.max(...(results.drills?.v3?.lanes?.find(row => row.lane === name)?.feeBps ?? [NaN]));
  const breaker = laneFee('Promise-breaker');
  set('penaltyFees', `${pct(fees.withFrontBps)} and ${Number.isFinite(breaker) ? pct(breaker) : '1.00%'}`);
  const plans = results.live?.plans;
  set('forfeits', plans
    ? `On the live market, ${plans.Forfeited} of ${plans.total} bonded plans were forfeited to LPs and ${plans.Kept} were kept.`
    : 'No live plan counts in this results file.');

  const asOf = results.live?.asOf;
  document.getElementById('benefits-asof').textContent = `Controlled runs generated ${new Date(results.generatedAt).toUTCString()}.` +
    (asOf ? ` Live figures as of Sepolia block ${Number(asOf.block).toLocaleString('en-US')} (${new Date(asOf.time).toUTCString()}).` : '');
}).catch(error => {
  document.getElementById('benefits-asof').textContent = `Could not load results.json: ${error.message}`;
});
