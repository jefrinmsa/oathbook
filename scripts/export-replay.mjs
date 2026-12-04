import { readFile, writeFile } from 'node:fs/promises';
import { createPublicClient, decodeAbiParameters, encodeAbiParameters, encodeFunctionData, formatEther, http,
  isAddressEqual, keccak256, parseAbi, parseAbiParameters, parseEventLogs, toHex } from 'viem';
import { namehash, packetToBytes } from 'viem/ens';
import { sepolia } from 'viem/chains';

const [source = 'dashboard/prototype-1-receipts.json', destination = 'dashboard/dist/replay.json'] = process.argv.slice(2);
const c = JSON.parse(await readFile(source, 'utf8'));
const client = createPublicClient({ chain: sepolia,
  transport: http(process.env.SEPOLIA_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com') });
const manager = '0xE03A1074c86CFeDd5C142C4F04F1a1536e203543';
const universalResolverAddress = '0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe';
const planType = parseAbiParameters('(address trader,bytes32 poolId,bool zeroForOne,uint128 input,uint128 minOutput,uint64 opensAt,uint64 closesAt,uint256 nonce)');
const abi = parseAbi([
  'event TextUpdated(uint256 indexed recordId,string indexed keyHash,string key,string value)',
  'event Committed(bytes32 indexed id,address indexed trader,uint128 bond)',
  'event Prepared(bytes32 indexed commitment,int24 lower,int24 upper,uint128 liquidity)',
  'event Filled(bytes32 indexed id,uint128 input,uint128 output)',
  'event Refunded(bytes32 indexed id,address indexed trader,uint128 bond)',
  'event Settled(bytes32 indexed id,address indexed trader,uint8 outcome,uint128 bond)',
  'event Transfer(address indexed from,address indexed to,uint256 value)',
  'event Swap(bytes32 indexed id,address indexed sender,int128 amount0,int128 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick,uint24 fee)',
  'function commitments(bytes32) view returns(uint128 bond,bool filled,bool refunded)',
  'function resolve(bytes name,bytes data) view returns(bytes,address)',
  'function text(bytes32 node,string key) view returns(string)',
  'function addr(bytes32 node) view returns(address)',
]);
const requireThat = (ok, message) => { if (!ok) throw new Error(message); };
requireThat(await client.getChainId() === sepolia.id, 'Expected Ethereum Sepolia');
const forkMiss = c.forkMiss === true;
if (forkMiss) requireThat(/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(process.env.SEPOLIA_RPC_URL || '') &&
  Boolean(await client.request({method:'anvil_nodeInfo'})), 'Missed demo verification requires local Anvil');
const steps = ['publish', 'commit', ...(c.lp ? ['lp'] : []), ...(forkMiss ? [] : ['swap']), 'settle'];
const data = {};
await Promise.all(steps.map(async (step) => {
  const receipt = await client.getTransactionReceipt({ hash: c[step] });
  requireThat(receipt.status === 'success', `Unsuccessful ${step} transaction`);
  const { timestamp } = await client.getBlock({ blockHash: receipt.blockHash });
  data[step] = { receipt, timestamp };
}));
for (let i = 1; i < steps.length; i++) {
  const prev = data[steps[i - 1]].receipt, next = data[steps[i]].receipt;
  requireThat(prev.blockNumber < next.blockNumber ||
    (prev.blockNumber === next.blockNumber && prev.transactionIndex < next.transactionIndex), 'Invalid event order');
}
const event = (step, address, eventName) => {
  const logs = data[step].receipt.logs.filter((log) => isAddressEqual(address, log.address));
  const matches = parseEventLogs({ abi, eventName, logs });
  requireThat(matches.length === 1, `Expected one ${eventName} for ${step}`);
  return matches[0].args;
};
const committed = event('commit', c.book, 'Committed');
const fill = forkMiss ? null : event('swap', c.book, 'Filled');
const swap = forkMiss ? null : event('swap', manager, 'Swap');
const refund = event('settle', c.book, 'Refunded');
const transfer = event('settle', c.usd, 'Transfer');
const publication = event('publish', c.resolver, 'TextUpdated');
requireThat(publication.key === 'oath.plan', 'Unexpected ENS record key');
const record = publication.value;
const [plan] = decodeAbiParameters(planType, record);
const id = keccak256(encodeAbiParameters(
  [{type:'uint256'},{type:'address'},...planType], [BigInt(sepolia.id),c.book,plan],
));
requireThat(id === committed.id && (forkMiss || id === fill.id) && id === refund.id, 'Commitment mismatch');
requireThat(isAddressEqual(plan.trader, committed.trader) && isAddressEqual(plan.trader, refund.trader), 'Trader mismatch');
let received;
if (forkMiss) {
  const settled = event('settle', c.book, 'Settled');
  requireThat(settled.id === id && settled.outcome === 4 && settled.bond === committed.bond &&
    isAddressEqual(settled.trader,plan.trader), 'Expected the neutral refund outcome');
} else {
  requireThat(plan.poolId === swap.id && isAddressEqual(swap.sender,c.router),'Pool/router mismatch');
  const paid = plan.zeroForOne ? -swap.amount0 : -swap.amount1;
  received = plan.zeroForOne ? swap.amount1 : swap.amount0;
  requireThat(paid === fill.input && paid === plan.input && received === fill.output && received >= plan.minOutput &&
    swap.fee === 1500,'Unexpected fill or fee');
  requireThat(data.swap.timestamp >= plan.opensAt && data.swap.timestamp < plan.closesAt,'Invalid swap window');
}
requireThat(data.commit.timestamp < plan.opensAt && data.settle.timestamp >= plan.closesAt,'Invalid trading window');
requireThat(committed.bond === refund.bond && refund.bond === transfer.value &&
  isAddressEqual(transfer.from, c.book) && isAddressEqual(transfer.to, plan.trader), 'Refund transfer mismatch');
const [bond, filled, refunded] = await client.readContract({ address: c.book, abi, functionName:'commitments', args:[id] });
requireThat(bond === committed.bond && filled === !forkMiss && refunded, 'Unexpected final bond state');
if (c.lp) {
  const prepared = event('lp', c.lpContract, 'Prepared');
  requireThat(prepared.commitment === id && data.lp.timestamp < plan.opensAt, 'LP action must precede the trade window');
}
const dns = toHex(packetToBytes(c.name));
const currentCall = (functionName, args) => encodeFunctionData({ abi, functionName:'resolve', args:[dns,
  encodeFunctionData({ abi, functionName, args }),
]});
const replay = {
  name: c.name, commitment: id, mode: c.lp ? 'Reactive LP receipts' : 'Manual setup and trade',
  input: formatEther(plan.input), output: forkMiss ? null : formatEther(received), minimum: formatEther(plan.minOutput),
  fee: swap ? swap.fee / 100 : null, ...(forkMiss ? {outcome:'neutral-refund'} : {}),
  bond: formatEther(bond), opensAt: Number(plan.opensAt), closesAt: Number(plan.closesAt),
  currentEns: { address: universalResolverAddress, textData: currentCall('text',[namehash(c.name),'oath.plan']),
    addressData: currentCall('addr',[namehash(c.name)]), historicalPlan: record },
  timeline: steps.map(step => ({ step, hash: c[step], timestamp: Number(data[step].timestamp),
    block: Number(data[step].receipt.blockNumber) })),
};
await writeFile(destination, JSON.stringify(replay, null, 2) + '\n');
console.log('Verified and exported', id, replay.mode);
