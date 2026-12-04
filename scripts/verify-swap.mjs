import { createPublicClient, encodeAbiParameters, http, isAddressEqual, keccak256, parseAbi, parseAbiParameters, parseEventLogs } from 'viem';
import { sepolia } from 'viem/chains';

const { SEPOLIA_RPC_URL, OATH_BOOK, OATH_HOOK, OATH_ROUTER, OATH_SWAP_TX, OATH_TOKEN0, OATH_TOKEN1 } = process.env;
if (![SEPOLIA_RPC_URL, OATH_BOOK, OATH_HOOK, OATH_ROUTER, OATH_SWAP_TX, OATH_TOKEN0, OATH_TOKEN1].every(Boolean)) {
  console.error('Set SEPOLIA_RPC_URL, OATH_BOOK, OATH_HOOK, OATH_ROUTER, OATH_SWAP_TX, OATH_TOKEN0, and OATH_TOKEN1.');
  process.exit(2);
}

const manager = '0xE03A1074c86CFeDd5C142C4F04F1a1536e203543';
const client = createPublicClient({ chain: sepolia, transport: http(SEPOLIA_RPC_URL) });
const abi = parseAbi([
  'function hook() view returns (address)',
  'function book() view returns (address)',
  'function router() view returns (address)',
  'function manager() view returns (address)',
  'event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)',
  'event Filled(bytes32 indexed id, uint128 input, uint128 output)',
]);
if (await client.getChainId() !== sepolia.id) throw new Error('RPC is not Sepolia.');
const read = (address, functionName) => client.readContract({ address, abi, functionName });
const [receipt, hook, book, router, hookManager] = await Promise.all([
  client.getTransactionReceipt({ hash: OATH_SWAP_TX }),
  read(OATH_BOOK, 'hook'),
  read(OATH_HOOK, 'book'),
  read(OATH_HOOK, 'router'),
  read(OATH_HOOK, 'manager'),
]);
if (
  receipt.status !== 'success' || !isAddressEqual(hook, OATH_HOOK) || !isAddressEqual(book, OATH_BOOK)
  || !isAddressEqual(router, OATH_ROUTER) || !isAddressEqual(hookManager, manager)
) throw new Error('Transaction or Oathbook deployment wiring did not match.');
const poolId = keccak256(encodeAbiParameters(
  parseAbiParameters('address, address, uint24, int24, address'),
  [OATH_TOKEN0, OATH_TOKEN1, 0x800000, 60, OATH_HOOK],
));
const logsFrom = (address) => receipt.logs.filter((log) => isAddressEqual(log.address, address));
const swaps = parseEventLogs({ abi, eventName: 'Swap', logs: logsFrom(manager) }).filter(
  ({ args }) => args.id === poolId && isAddressEqual(args.sender, OATH_ROUTER),
);
const fills = parseEventLogs({ abi, eventName: 'Filled', logs: logsFrom(OATH_BOOK) });
if (swaps.length !== 1 || swaps[0].args.fee !== 1500 || fills.length !== 1) {
  throw new Error('Expected one 15 bps PoolManager swap and one matching OathBook fill.');
}
const { amount0, amount1 } = swaps[0].args;
const paid = amount0 < 0n ? -amount0 : -amount1;
const received = amount0 > 0n ? amount0 : amount1;
if (paid !== fills[0].args.input || received !== fills[0].args.output) {
  throw new Error('PoolManager amounts do not match the recorded fill.');
}
console.log(`Verified Sepolia swap ${receipt.transactionHash}: 15 bps, commitment ${fills[0].args.id}.`);
