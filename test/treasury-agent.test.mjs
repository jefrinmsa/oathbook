import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runTreasury } from '../scripts/treasury-agent.mjs';

const agent = '0x0000000000000000000000000000000000000001';
function fixture() {
  const sent = [];
  const waited = [];
  const prepared = [];
  const policy = { agent, poolId: 'pool', maxInput: 10n, maxReserved: 11n, minOutputNumerator: 9n,
    minOutputDenominator: 10n, maxGasPerTransaction: 100n, maxFeePerGas: 3n, maxTotalGasCost: 1800n };
  const context = {
    policy, input: 10n, minOutput: 9n,
    client: {
      async readPolicyState() { return { activePool: 'pool', bond: 1n, available: 20n, nativeBalance: 1800n }; },
      async estimateFeesPerGas() { return { maxFeePerGas: 3n, maxPriorityFeePerGas: 1n }; },
      async waitForTransactionReceipt() { return { status: 'success' }; },
    },
    wallet: {
      account: { address: agent },
      async sendTransaction(tx) { sent.push(tx); return `hash-${sent.length}`; },
    },
    async wait(timestamp) { waited.push(timestamp); },
    async prepare(stage, { expectedRecord }) {
      prepared.push(stage);
      if (stage !== 'publish') assert.equal(expectedRecord, '0x01');
      return { from: agent, to: agent, data: '0x', gas: '0x40', publishedRecord: '0x01',
        tradeWindow: { opensAt: 'open', closesAt: 'close' } };
    },
  };
  return { sent, waited, prepared, context };
}

test('one request executes all six steps and waits for both chain windows', async () => {
  const { context, sent, waited, prepared } = fixture();
  const r = await runTreasury(context);
  assert.deepEqual(prepared, ['publish', 'approveBond', 'commit', 'approveSwap', 'swap', 'settle']);
  assert.deepEqual(waited, ['open', 'close']);
  assert.equal(sent.length, 6);
  assert.equal(r.settle, 'hash-6');
});

test('reserving input and bond beyond the owner limit sends no transactions', async () => {
  const { context, sent, prepared } = fixture();
  context.policy.maxReserved = 10n;
  await assert.rejects(runTreasury(context), /Input plus bond/);
  assert.deepEqual(sent, []);
  assert.deepEqual(prepared, []);
});

test('a raised gas price stops before signing', async () => {
  const { context, sent } = fixture();
  context.client.estimateFeesPerGas = async () => ({ maxFeePerGas: 4n, maxPriorityFeePerGas: 1n });
  await assert.rejects(runTreasury(context), /Current fees/);
  assert.deepEqual(sent, []);
});
