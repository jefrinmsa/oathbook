import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selectTradeWindow } from '../scripts/trade-steps.mjs';

const now = 1_800_000_000n;
const notice = 3_600n;
const iso = seconds => new Date(Number(seconds) * 1000).toISOString();

test('the suggested window leaves signing time and stays open for 30 minutes', () => {
  assert.deepEqual(selectTradeWindow(now, notice), {
    opensAt: now + notice + 900n,
    closesAt: now + notice + 2700n,
  });
});

test('a judge can choose both opening and closing times', () => {
  const opensAt = now + notice + 240n;
  const closesAt = opensAt + 720n;
  assert.deepEqual(selectTradeWindow(now, notice, {
    opensAt: iso(opensAt), closesAt: iso(closesAt),
  }), { opensAt, closesAt });
});

test('invalid, early and reversed windows are rejected', () => {
  assert.throws(() => selectTradeWindow(now, notice, {
    opensAt: 'invalid', closesAt: iso(now + 10_000n),
  }), /valid opening/);
  assert.throws(() => selectTradeWindow(now, notice, {
    opensAt: iso(now + notice - 1n), closesAt: iso(now + 10_000n),
  }), /advance notice/);
  assert.throws(() => selectTradeWindow(now, notice, {
    opensAt: iso(now + notice), closesAt: iso(now + notice),
  }), /after the opening/);
});
