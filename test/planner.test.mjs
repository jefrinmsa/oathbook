import assert from 'node:assert/strict';
import test from 'node:test';
import { checkDraft, draftPlan, openAiCompatibleDraft, parseDraft, ruleDraft, selectPlanner } from '../scripts/agents/planner.mjs';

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

test('the planner picks Claude, then Gemini, then Groq, and rules without credentials', () => {
  assert.equal(selectPlanner({ ANTHROPIC_API_KEY: 'a', GEMINI_API_KEY: 'g', GROQ_API_KEY: 'q' }).source, 'claude');
  assert.equal(selectPlanner({ GEMINI_API_KEY: 'g', GROQ_API_KEY: 'q' }).source, 'gemini');
  assert.equal(selectPlanner({ GROQ_API_KEY: 'q' }).source, 'groq');
  assert.equal(selectPlanner({}), null);
  assert.equal(selectPlanner({ GEMINI_API_KEY: 'g', OATHBOOK_PLANNER: 'rules' }), null);
});

test('a free-tier OpenAI-compatible reply becomes a checked draft labelled with its provider', async () => {
  const draft = { sizeUsd: 3, minRateBps: 9200, windowMinutes: 10, rationale: 'small and patient' };
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init: { ...init, body: JSON.parse(init.body) } });
    return { ok: true, status: 200, json: async () => ({ model: 'gemini-4-hydrogen', choices: [{ message: { content: JSON.stringify(draft) } }] }) };
  };
  const result = await openAiCompatibleDraft('gemini', 'treasury', market, policy, { fetchImpl, env: { GEMINI_API_KEY: 'test-key' } });
  assert.deepEqual(result, { draft, model: 'gemini-4-hydrogen', source: 'gemini' });
  assert.equal(calls[0].url, 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
  assert.equal(calls[0].init.headers.authorization, 'Bearer test-key');
  assert.deepEqual(calls[0].init.body.response_format, { type: 'json_object' });
  const checked = await draftPlan('treasury', market, policy, { llm: async () => result });
  assert.equal(checked.source, 'gemini');
});

test('JSON mode refused (HTTP 400) is retried without it; other HTTP errors fall back to rules', async () => {
  const draft = { sizeUsd: 2, minRateBps: 9000, windowMinutes: 5, rationale: 'r' };
  let attempt = 0;
  const fetchImpl = async (url, init) => {
    attempt += 1;
    if (JSON.parse(init.body).response_format) return { ok: false, status: 400, json: async () => ({}) };
    const fenced = ['Here is the plan:', '```json', JSON.stringify(draft), '```'].join('\n');
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: fenced } }] }) };
  };
  const result = await openAiCompatibleDraft('groq', 'dca', market, policy, { fetchImpl, env: { GROQ_API_KEY: 'k' } });
  assert.equal(attempt, 2);
  assert.deepEqual(result.draft, draft);
  assert.equal(result.model, 'openai/gpt-oss-20b');
  const failing = async () => ({ ok: false, status: 429, json: async () => ({}) });
  const fallback = await draftPlan('dca', market, policy, { llm: (...args) => openAiCompatibleDraft('groq', ...args, { fetchImpl: failing, env: { GROQ_API_KEY: 'k' } }) });
  assert.equal(fallback.source, 'rules');
  assert.throws(() => parseDraft('no json here'), /no JSON/);
});

test('the planner note appended to publishPlan round-trips, and plain calls carry none', async () => {
  const { plannerNote, readPlannerNote } = await import('../scripts/agents/planner.mjs');
  const { encodeFunctionData, parseAbi } = await import('viem');
  const call = encodeFunctionData({ abi: parseAbi(['function publishPlan(bytes32 node,string plan)']), functionName: 'publishPlan',
    args: ['0x' + '11'.repeat(32), 'oath plan v1'] });
  const suffix = plannerNote({ source: 'groq', model: 'openai/gpt-oss-20b', draft: { rationale: '  Small size,\n wide limit. ' + 'x'.repeat(400) } });
  const note = readPlannerNote(call + suffix.slice(2));
  assert.equal(note.by, 'groq');
  assert.equal(note.model, 'openai/gpt-oss-20b');
  assert.ok(note.why.startsWith('Small size, wide limit.') && note.why.length === 280);
  assert.deepEqual(readPlannerNote(call + plannerNote({ source: 'rules', model: 'm', draft: { rationale: 'r' } }).slice(2)), { by: 'rules', model: null, why: 'r' });
  assert.equal(readPlannerNote(call), null);
});
