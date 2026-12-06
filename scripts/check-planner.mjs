// Drafts one plan per agent with whichever AI provider has a key, and prints who drafted it.
// Reads nothing from chain and sends no transactions. Usage: node --env-file=.env scripts/check-planner.mjs
import { draftPlan, selectPlanner } from './agents/planner.mjs';

// The same limits the bots use (scripts/bots/tick.mjs), and a typical market.
const POLICY = { maxSizeUsd: 50, defaultSizeUsd: 10, minRateFloorBps: 8000, minWindowMinutes: 60, maxWindowMinutes: 120, maxReservedUsd: 100 };
const market = { referenceRate: 1300, dMinBps: 150, sizeCapUsd: 50, minimumBondUsd: 1, bondBps: 200, checkInFeeBps: 2 };

const chosen = selectPlanner();
console.log(`Provider with a key: ${chosen ? chosen.source : 'none (rule-based fallback only)'}`);
let ok = Boolean(chosen);
for (const role of ['treasury', 'payroll', 'dca']) {
  const result = await draftPlan(role, market, POLICY, { log: message => console.log(`  ${role}: ${message}`) });
  const by = result.source === 'rules' ? 'rule-based fallback' : `${result.source} (${result.model})`;
  console.log(`${role}: drafted by ${by}: ${result.draft.sizeUsd} USD, limit ${result.draft.minRateBps} bps, ${result.draft.windowMinutes} min`);
  if (result.rejected?.length) console.log(`  rejected AI draft: ${result.rejected.join('; ')}`);
  if (result.source === 'rules') ok = false;
}
console.log(ok ? 'PASS: the AI provider drafted every plan.' : 'FAIL: at least one plan fell back to rules (see the messages above).');
process.exitCode = ok ? 0 : 1;
