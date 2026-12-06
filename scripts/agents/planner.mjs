// Plan drafting for the three Oathbook announcers. One model call drafts the trade plan; deterministic code
// then checks it against the owner policy and the book's rules before anything is published or bonded.
// The model is the first one with credentials: Claude (ANTHROPIC_API_KEY), then the free tiers of Google Gemini
// (GEMINI_API_KEY) or Groq (GROQ_API_KEY) through their OpenAI-compatible chat endpoints. Without credentials (or
// with OATHBOOK_PLANNER=rules) a labelled rule-based draft is used instead.
import Anthropic from '@anthropic-ai/sdk';

export const MODEL = 'claude-opus-5-5';

/** What each fleet agent is for. The planner may only choose the size, limit and window within policy. */
export const ROLES = {
  treasury: {
    label: 'treasury',
    goal: 'Rebalance the treasury by selling test USD for test WETH in one announced window.',
    context: '# Treasury agent\nRebalances the Oathbook test treasury. Announces every trade in oath.plan before it trades.',
  },
  payroll: {
    label: 'payroll',
    goal: 'Convert incoming test USD payroll into the asset the agent lists first in its ENSIP-31 payment-preference record.',
    context: '# Payroll agent\nConverts incoming payroll into its preferred asset (ENSIP-31 payment-preference).',
  },
  dca: {
    label: 'dca',
    goal: 'Buy a small fixed amount of test WETH with test USD each period (dollar-cost averaging).',
    context: '# DCA agent\nBuys test WETH in small, regular, pre-announced amounts.',
  },
};

const SCHEMA = {
  type: 'object',
  properties: {
    sizeUsd: { type: 'number', description: 'Test USD to sell in the window.' },
    minRateBps: {
      type: 'integer',
      description: 'Worst acceptable rate as basis points of the current reference rate (10000 = at the reference).',
    },
    windowMinutes: { type: 'integer', description: 'Length of the trading window in minutes.' },
    rationale: { type: 'string', description: 'One or two sentences explaining the choice.' },
  },
  required: ['sizeUsd', 'minRateBps', 'windowMinutes', 'rationale'],
  additionalProperties: false,
};

const SYSTEM = `You draft trade announcements for an AI treasury agent on Oathbook, a Uniswap v4 venue where agents announce trades in their ENS name ahead of time and post a bond.
Return only the JSON object the schema asks for.
Rules the book enforces (a plan that breaks them is rejected):
- minRateBps must leave at least dMinBps of distance below the reference rate (minRateBps <= 10000 - dMinBps).
- sizeUsd must not exceed the size cap or the owner's maximum.
- windowMinutes must be within the owner's window bounds.
Prefer the smallest size that meets the role's goal, and a limit far enough from the reference that a normal market move does not force a missed promise.`;

/** Rule-based draft: the role's default within policy. Used when no model is available or a draft fails checks. */
export function ruleDraft(roleName, market, policy) {
  const size = Math.min(policy.defaultSizeUsd ?? 2, policy.maxSizeUsd, market.sizeCapUsd);
  return {
    sizeUsd: size,
    minRateBps: Math.min(9000, 10_000 - market.dMinBps),
    windowMinutes: policy.minWindowMinutes,
    rationale: `Rule-based ${roleName} default: smallest standard size, 10% limit, shortest window.`,
  };
}

/** Deterministic checks. Returns the list of reasons the draft is unacceptable (empty when it passes). */
export function checkDraft(draft, market, policy) {
  const reasons = [];
  if (!draft || typeof draft !== 'object') return ['Draft is not an object.'];
  const { sizeUsd, minRateBps, windowMinutes } = draft;
  if (!Number.isFinite(sizeUsd) || sizeUsd <= 0) reasons.push('Size must be positive.');
  if (sizeUsd > policy.maxSizeUsd) reasons.push(`Size ${sizeUsd} exceeds the owner maximum ${policy.maxSizeUsd}.`);
  if (sizeUsd > market.sizeCapUsd) reasons.push(`Size ${sizeUsd} exceeds the tier and liquidity cap ${market.sizeCapUsd}.`);
  if (!Number.isInteger(minRateBps)) reasons.push('minRateBps must be an integer.');
  if (minRateBps > 10_000 - market.dMinBps) reasons.push(`Limit is closer than dMin (${market.dMinBps} bps) to the reference.`);
  if (minRateBps < policy.minRateFloorBps) reasons.push(`Limit is below the owner floor ${policy.minRateFloorBps} bps.`);
  if (!Number.isInteger(windowMinutes)) reasons.push('windowMinutes must be an integer.');
  if (windowMinutes < policy.minWindowMinutes || windowMinutes > policy.maxWindowMinutes) {
    reasons.push(`Window ${windowMinutes} min is outside ${policy.minWindowMinutes}-${policy.maxWindowMinutes} min.`);
  }
  const bond = Math.max(market.minimumBondUsd, (sizeUsd * market.bondBps) / 10_000);
  const fee = (sizeUsd * market.checkInFeeBps) / 10_000;
  if (sizeUsd + bond + fee > policy.maxReservedUsd) reasons.push('Size plus bond and fee exceeds the owner budget.');
  return reasons;
}

/**
 * Free-tier providers with an OpenAI-compatible chat endpoint (checked against their docs on 6 December 2026).
 * Override the model with OATHBOOK_LLM_MODEL.
 */
export const OPENAI_COMPATIBLE = {
  gemini: { env: 'GEMINI_API_KEY', url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', model: 'gemini-4-hydrogen' },
  groq: { env: 'GROQ_API_KEY', url: 'https://api.groq.com/openai/v1/chat/completions', model: 'openai/gpt-oss-20b' },
};

/** The first JSON object in a model's reply (some models wrap it in prose or a code fence). */
export function parseDraft(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('Planner reply had no JSON object.');
  return JSON.parse(text.slice(start, end + 1));
}

/** One chat call to an OpenAI-compatible endpoint, asking for JSON. Retries once without JSON mode if refused. */
export async function openAiCompatibleDraft(provider, roleName, market, policy, { fetchImpl = fetch, env = process.env } = {}) {
  const config = OPENAI_COMPATIBLE[provider];
  const key = env[config.env];
  if (!key) throw new Error(`${config.env} is not set.`);
  const model = env.OATHBOOK_LLM_MODEL || config.model;
  const role = ROLES[roleName];
  const body = {
    model,
    messages: [
      { role: 'system', content: `${SYSTEM}
Reply with one JSON object with exactly these fields: ${JSON.stringify(SCHEMA.properties)}` },
      { role: 'user', content: JSON.stringify({ role: role.label, goal: role.goal, market, policy }) },
    ],
  };
  const call = async withJsonMode => {
    const response = await fetchImpl(config.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify(withJsonMode ? { ...body, response_format: { type: 'json_object' } } : body),
      signal: AbortSignal.timeout(60_000),
    });
    return response;
  };
  let response = await call(true);
  if (response.status === 400) response = await call(false);
  if (!response.ok) throw new Error(`${provider} returned HTTP ${response.status}.`);
  const json = await response.json();
  const text = json.choices?.[0]?.message?.content;
  if (!text) throw new Error(`${provider} returned no text.`);
  return { draft: parseDraft(text), model: json.model || model, source: provider };
}

/** Marks the planner's verdict appended to a publishPlan transaction: "OATHAI1:" then compact JSON. */
export const NOTE_MARKER = 'OATHAI1:';
/** Hex suffix naming who drafted a plan, the model and its reason (trimmed), for its publishPlan transaction. */
export function plannerNote({ source, model, draft }) {
  const why = String(draft?.rationale ?? '').replace(/\s+/g, ' ').trim().slice(0, 280);
  const note = NOTE_MARKER + JSON.stringify({ by: source, model: source === 'rules' ? null : model ?? null, why });
  return '0x' + Buffer.from(note, 'utf8').toString('hex');
}
/** Reads a planner note back out of a transaction's input, or null when there is none. */
export function readPlannerNote(input) {
  const hex = String(input).toLowerCase().replace(/^0x/, '');
  const at = hex.indexOf(Buffer.from(NOTE_MARKER, 'utf8').toString('hex'));
  if (at < 0 || at % 2) return null;
  try { return JSON.parse(Buffer.from(hex.slice(at), 'hex').toString('utf8').slice(NOTE_MARKER.length)); } catch { return null; }
}

/** The planner to use: the first provider with credentials, or null for the rule-based draft. */
export function selectPlanner(env = process.env) {
  if (env.OATHBOOK_PLANNER === 'rules') return null;
  if (env.ANTHROPIC_API_KEY) return { source: 'claude', llm: claudeDraft };
  for (const provider of Object.keys(OPENAI_COMPATIBLE)) {
    if (env[OPENAI_COMPATIBLE[provider].env]) return { source: provider, llm: (...args) => openAiCompatibleDraft(provider, ...args) };
  }
  return null;
}

/** One Claude call with a JSON-schema output. Refusals fall back server-side to another model. */
export async function claudeDraft(roleName, market, policy, client = new Anthropic()) {
  const role = ROLES[roleName];
  const response = await client.beta.messages.create({
    model: MODEL,
    max_tokens: 16_000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
    system: SYSTEM,
    messages: [{
      role: 'user',
      content: JSON.stringify({ role: role.label, goal: role.goal, market, policy }),
    }],
  });
  if (response.stop_reason === 'refusal') throw new Error(`Planner declined: ${response.stop_details?.category ?? 'unknown'}`);
  const text = response.content.find(block => block.type === 'text')?.text;
  if (!text) throw new Error(`Planner returned no text (stop reason ${response.stop_reason}).`);
  return { draft: JSON.parse(text), model: response.model, source: 'claude' };
}

/**
 * Drafts a plan for a role and checks it. Returns { draft, source, model, rejected }:
 * source names the model's provider ("claude", "gemini", "groq") when its draft passed the checks, otherwise "rules"
 * (with the reasons the draft was rejected, if one came back).
 */
export async function draftPlan(roleName, market, policy, { llm, log = () => {} } = {}) {
  if (!ROLES[roleName]) throw new Error(`Unknown role ${roleName}.`);
  const planner = llm ? { source: 'claude', llm } : selectPlanner();
  if (planner && process.env.OATHBOOK_PLANNER !== 'rules') {
    try {
      const { draft, model, source = planner.source } = await planner.llm(roleName, market, policy);
      const reasons = checkDraft(draft, market, policy);
      if (reasons.length === 0) return { draft, source, model, rejected: [] };
      log(`Planner draft rejected by deterministic checks: ${reasons.join(' ')}`);
      return { draft: ruleDraft(roleName, market, policy), source: 'rules', model, rejected: reasons };
    } catch (error) {
      log(`Planner unavailable, using the rule-based draft: ${error.message}`);
    }
  }
  return { draft: ruleDraft(roleName, market, policy), source: 'rules', model: null, rejected: [] };
}
