import assert from 'node:assert/strict';
import test from 'node:test';
import { checkDraft, draftPlan, ruleDraft } from '../scripts/agents/planner.mjs';

const market = { referenceRate: 1, dMinBps: 150, sizeCapUsd: 20, minimumBondUsd: 1, bondBps: 200, checkInFeeBps: 2 };
const policy = { maxSizeUsd: 5, defaultSizeUsd: 2, minRateFloorBps: 8000, minWindowMinutes: 5, maxWindowMinutes: 60, maxReservedUsd: 7 };

test('a draft inside policy and the book rules is accepted as the model drafted it', async () => {
  const draft = { sizeUsd: 3, minRateBps: 9200, windowMinutes: 10, rationale: 'ok' };
  const result = await draftPlan('treasury', market, policy, { llm: async () => ({ draft, model: 'claude-opus-5-5' }) });
  assert.equal(result.source, 'claude');
  assert.equal(result.model, 'claude-opus-5-5');
  assert.deepEqual(result.draft, draft);
});

test('a tight limit (inside dMin), an oversized trade or a long window is rejected and replaced by the rule draft', async () => {
  const bad = { sizeUsd: 30, minRateBps: 9990, windowMinutes: 600, rationale: 'aggressive' };
  const reasons = checkDraft(bad, market, policy);
  assert.ok(reasons.some(r => r.includes('dMin')));
  assert.ok(reasons.some(r => r.includes('owner maximum')));
  assert.ok(reasons.some(r => r.includes('cap')));
  assert.ok(reasons.some(r => r.includes('Window')));
  const result = await draftPlan('payroll', market, policy, { llm: async () => ({ draft: bad, model: 'claude-opus-5-5' }) });
  assert.equal(result.source, 'rules');
  assert.equal(result.rejected.length, reasons.length);
  assert.deepEqual(checkDraft(result.draft, market, policy), []);
});

test('a refusal, a network error or missing credentials falls back to the labelled rule draft', async () => {
  const result = await draftPlan('dca', market, policy, { llm: async () => { throw new Error('Planner declined: cyber'); } });
  assert.equal(result.source, 'rules');
  assert.equal(result.model, null);
  assert.match(result.draft.rationale, /Rule-based dca/);
});

test('the rule draft always passes the deterministic checks', () => {
  for (const role of ['treasury', 'payroll', 'dca']) assert.deepEqual(checkDraft(ruleDraft(role, market, policy), market, policy), []);
});
