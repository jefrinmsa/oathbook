// Plan drafting for the three Oathbook announcers. One Claude call drafts the trade plan; deterministic code
// then checks it against the owner policy and the book's rules before anything is published or bonded.
// Without API credentials (or with OATHBOOK_PLANNER=rules) a labelled rule-based draft is used instead.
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
  return { draft: JSON.parse(text), model: response.model };
}

/**
 * Drafts a plan for a role and checks it. Returns { draft, source, model, rejected }:
 * source is "claude" when the model's draft passed the checks, otherwise "rules" (with the reasons it was rejected).
 */
export async function draftPlan(roleName, market, policy, { llm = claudeDraft, log = () => {} } = {}) {
  if (!ROLES[roleName]) throw new Error(`Unknown role ${roleName}.`);
  if (process.env.OATHBOOK_PLANNER !== 'rules') {
    try {
      const { draft, model } = await llm(roleName, market, policy);
      const reasons = checkDraft(draft, market, policy);
      if (reasons.length === 0) return { draft, source: 'claude', model, rejected: [] };
      log(`Planner draft rejected by deterministic checks: ${reasons.join(' ')}`);
      return { draft: ruleDraft(roleName, market, policy), source: 'rules', model, rejected: reasons };
    } catch (error) {
      log(`Planner unavailable, using the rule-based draft: ${error.message}`);
    }
  }
  return { draft: ruleDraft(roleName, market, policy), source: 'rules', model: null, rejected: [] };
}
