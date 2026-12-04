import { decodeAbiParameters, encodeAbiParameters, encodeFunctionData, getAddress, keccak256, parseAbi, parseAbiParameters, toHex } from 'viem';
import { packetToBytes } from 'viem/ens';

const erc20 = parseAbi(['function approve(address spender,uint256 value) returns (bool)']);
const universalResolverAddress = '0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe';
const resolverAbi = parseAbi(['function setText(bytes name,string key,string value)']);
const publisherAbi = parseAbi(['function publish(string plan)']);
const planType = parseAbiParameters('(address trader,bytes32 poolId,bool zeroForOne,uint128 input,uint128 minOutput,uint64 opensAt,uint64 closesAt,uint256 nonce)');
const tradeStages = new Set(['publish', 'approveBond', 'commit', 'approveSwap', 'swap', 'settle']);

const depositAbi = parseAbi([
  'function checkInCost((address trader,bytes32 poolId,bool zeroForOne,uint128 input,uint128 minOutput,uint64 opensAt,uint64 closesAt,uint256 nonce) plan) view returns (uint256 bond,uint256 fee)',
  'function bondAmount() view returns (uint128)',
]);

/** Bond plus check-in fee for a v2 book; the fixed bond for a prototype (v1) book without checkInCost. */
export async function checkInDeposit(client, book, plan) {
  try {
    const [bond, fee] = await client.readContract({ address: book, abi: depositAbi, functionName: 'checkInCost', args: [plan] });
    return bond + fee;
  } catch (error) {
    const reason = error.shortMessage || error.message || '';
    if (/ReferenceStale|UnknownPool/.test(reason)) throw new Error(`Check-in is not possible yet: ${reason}`);
    return client.readContract({ address: book, abi: depositAbi, functionName: 'bondAmount' });
  }
}

export function selectTradeWindow(timestamp, notice, requestedWindow) {
  if (!requestedWindow) {
    const opensAt = timestamp + notice + 15n * 60n;
    return { opensAt, closesAt: opensAt + 30n * 60n };
  }
  const parseTime = value => {
    const milliseconds = typeof value === 'string' ? Date.parse(value) : NaN;
    if (!Number.isSafeInteger(milliseconds) || milliseconds < 0 || milliseconds % 1000 !== 0) {
      throw new Error('Enter a valid opening and closing time.');
    }
    return BigInt(milliseconds / 1000);
  };
  const opensAt = parseTime(requestedWindow.opensAt);
  const closesAt = parseTime(requestedWindow.closesAt);
  if (opensAt < timestamp + notice) throw new Error('The opening time must leave the required advance notice.');
  if (closesAt <= opensAt) throw new Error('The closing time must be after the opening time.');
  return { opensAt, closesAt };
}

export async function prepareTrade(stage, addresses, context) {
  const { client, agent, name, bookArtifact, routerArtifact, input, minOutput, expectedRecord, requestedWindow, planPublisher } = context;
  const get = (key) => getAddress(addresses[key] ?? '');
  const usd = get('usd');
  const weth = get('weth');
  const book = get('book');
  const router = get('router');
  const hook = get('hook');
  const zeroForOne = BigInt(usd) < BigInt(weth);
  const [currency0, currency1] = zeroForOne ? [usd, weth] : [weth, usd];
  const key = { currency0, currency1, fee: 0x800000, tickSpacing: 60, hooks: hook };
  const poolId = keccak256(encodeAbiParameters(parseAbiParameters('address,address,uint24,int24,address'),
    [currency0, currency1, key.fee, key.tickSpacing, hook]));
  const block = await client.getBlock();
  const read = (functionName, args = []) => client.readContract({ address: book, abi: bookArtifact.abi, functionName, args });
  const [bond, notice, activeHook, bondToken, resolver, resolvedAgent] = await Promise.all([
    read('bondAmount'), read('minimumNotice'), read('hook'), read('bondToken'), read('resolver'),
    client.getEnsAddress({ name, universalResolverAddress }),
  ]);
  if (activeHook.toLowerCase() !== hook.toLowerCase() || !resolvedAgent || resolvedAgent.toLowerCase() !== agent.toLowerCase()) {
    throw new Error('The hook or resolved agent does not match this deployment.');
  }
  const write = (to, abi, functionName, args) => ({ to, data: encodeFunctionData({ abi, functionName, args }) });
  let plan;
  let tx;
  let publishedRecord;
  if (stage === 'publish') {
    const { opensAt, closesAt } = selectTradeWindow(block.timestamp, notice, requestedWindow);
    plan = { trader: agent, poolId, zeroForOne, input, minOutput,
      opensAt, closesAt, nonce: block.timestamp };
    const value = await read('publishedPlan', [plan]);
    publishedRecord = value;
    tx = planPublisher ? write(planPublisher,publisherAbi,'publish',[value]) :
      write(resolver, resolverAbi, 'setText', [toHex(packetToBytes(name)), 'oath.plan', value]);
  } else {
    const record = await client.getEnsText({ name, key: 'oath.plan', universalResolverAddress });
    if (expectedRecord && record !== expectedRecord) throw new Error('ENS plan changed after the agent published it.');
    if (!record) throw new Error('Publish the ENS plan first.');
    [plan] = decodeAbiParameters(planType, record);
    if (plan.trader.toLowerCase() !== agent.toLowerCase() || plan.poolId !== poolId || plan.zeroForOne !== zeroForOne ||
        await read('publishedPlan', [plan]) !== record) {
      throw new Error('ENS contains a plan for a different agent or pool.');
    }
    if (stage === 'approveBond') tx = write(bondToken, erc20, 'approve', [book, await checkInDeposit(client, book, plan)]);
    if (stage === 'commit') {
      if (plan.opensAt < block.timestamp + notice) throw new Error('The commitment deadline passed. Republish the plan before committing.');
      tx = write(book, bookArtifact.abi, 'commit', [plan]);
    }
    if (stage === 'approveSwap') tx = write(usd, erc20, 'approve', [router, plan.input]);
    if (stage === 'swap') {
      if (block.timestamp < plan.opensAt) throw new Error(`The window opens at ${new Date(Number(plan.opensAt) * 1000).toISOString()}.`);
      if (block.timestamp >= plan.closesAt) throw new Error('The swap window has closed.');
      const limit = zeroForOne ? 4295128740n : 1461446703485210103287273052203988822378723970341n;
      tx = write(router, routerArtifact.abi, 'swapCommitted', [key, plan, limit]);
    }
    if (stage === 'settle') {
      if (block.timestamp < plan.closesAt) throw new Error(`Settlement opens at ${new Date(Number(plan.closesAt) * 1000).toISOString()}.`);
      tx = write(book, bookArtifact.abi, 'settle', [plan]);
    }
  }
  const gas = await client.estimateGas({ account: agent, ...tx });
  return { from: agent, ...tx, gas: toHex(gas), publishedRecord, tradeWindow: {
    opensAt: new Date(Number(plan.opensAt) * 1000).toISOString(),
    closesAt: new Date(Number(plan.closesAt) * 1000).toISOString(),
  } };
}
