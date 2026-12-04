import { isAddressEqual } from 'viem';

const stages = ['publish', 'approveBond', 'commit', 'approveSwap', 'swap', 'settle'];
const boundary = { swap: 'opensAt', settle: 'closesAt' };

export async function runTreasury({ client, wallet, policy, input, minOutput, prepare, wait, recovery, onSwapRejected, report = () => {} }) {
  const { agent, poolId, maxInput, maxReserved, minOutputNumerator, minOutputDenominator,
    maxGasPerTransaction, maxFeePerGas, maxTotalGasCost } = policy;
  const cap = maxGasPerTransaction * maxFeePerGas;
  if (input <= 0n || input > maxInput || minOutput <= 0n ||
      minOutput * minOutputDenominator < input * minOutputNumerator) {
    throw new Error('Requested input or minimum output is outside the owner policy.');
  }
  if (!isAddressEqual(wallet.account.address, agent)) throw new Error('Signer does not match the agent policy.');
  const { activePool, bond, available, nativeBalance } = await client.readPolicyState();
  if (activePool !== poolId) throw new Error('Trade pool is outside the owner policy.');
  if (input + bond > maxReserved || available < (recovery ? (recovery.swap ? input : 0n) : input + bond)) {
    throw new Error('Input plus bond exceeds the owner budget or available balance.');
  }
  const reserve = cap * BigInt(stages.length);
  if (reserve > maxTotalGasCost || nativeBalance < reserve) throw new Error('Gas reserve exceeds the owner budget or available balance.');

  let expectedRecord = recovery?.record;
  let window = recovery?.window;
  const receipts = {};
  const remaining = recovery ? (recovery.swap ? ['swap', 'settle'] : ['settle']) : stages;
  let missed = false;
  for (const stage of remaining) {
    if (boundary[stage]) await wait(window[boundary[stage]], { missed });
    let step;
    try {
      step = await prepare(stage, { input, minOutput, expectedRecord });
    } catch (error) {
      if (stage !== 'swap' || !onSwapRejected?.(error)) throw error;
      missed = true;
      continue;
    }
    if (!isAddressEqual(step.from, agent)) throw new Error('Prepared transaction has an unexpected signer.');
    const gas = BigInt(step.gas);
    // Include headroom in the wallet transaction while retaining the owner's absolute cap.
    const limit = gas + gas / 5n;
    if (limit > maxGasPerTransaction) throw new Error(`Gas estimate exceeds the owner limit for ${stage}.`);
    const fee = await client.estimateFeesPerGas();
    if (fee.maxFeePerGas > maxFeePerGas || fee.maxPriorityFeePerGas > fee.maxFeePerGas) {
      throw new Error(`Current fees exceed the owner limit for ${stage}.`);
    }
    if (stage === 'publish') {
      if (!step.publishedRecord || !step.tradeWindow) throw new Error('Published plan details are missing.');
      expectedRecord = step.publishedRecord;
      window = step.tradeWindow;
    }
    const hash = await wallet.sendTransaction({
      ...(step.to ? { to: step.to } : {}), data: step.data, gas: limit,
      maxFeePerGas: fee.maxFeePerGas, maxPriorityFeePerGas: fee.maxPriorityFeePerGas,
    });
    report({ stage, hash, state: 'submitted', window });
    const receipt = await client.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw new Error(`${stage} reverted: ${hash}`);
    receipts[stage] = hash;
    report({ stage, hash, state: 'confirmed', window });
  }
  return receipts;
}
