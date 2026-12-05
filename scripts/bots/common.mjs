// Shared pieces for the live deployment and its bots.
import { existsSync, readFileSync } from 'node:fs';
import { getAddress, parseAbi } from 'viem';

/** Chainlink ETH/USD on Ethereum Sepolia. */
export const AGGREGATOR = '0x694AA1769357215DE4FAC081bf1f309aDC325306';
/** One generated wallet per actor. The sandbox wallet may only spawn subnames for new wallets. */
export const BOT_ROLES = ['treasury', 'payroll', 'dca', 'consent', 'keeper', 'arb', 'lp', 'sandbox'];
export const AGENT_ROLES = ['treasury', 'payroll', 'dca'];

export const PLAN = '(address trader,bytes32 poolId,bool zeroForOne,uint128 input,uint128 minOutput,uint64 opensAt,uint64 closesAt,uint256 nonce)';
export const aggregatorAbi = parseAbi([
  'function latestRoundData() view returns (uint80 roundId,int256 answer,uint256 startedAt,uint256 updatedAt,uint80 answeredInRound)',
  'function getRoundData(uint80 roundId) view returns (uint80,int256 answer,uint256 startedAt,uint256 updatedAt,uint80)',
]);

export function isqrt(value) {
  if (value < 2n) return value;
  let x = value;
  let y = (x + 1n) / 2n;
  while (y < x) { x = y; y = (x + value / x) / 2n; }
  return x;
}

/** Tick at a sqrtPriceX96 (floating point is fine: only used to centre liquidity ranges). */
export const tickAt = sqrtPriceX96 => Math.floor(Math.log((Number(sqrtPriceX96) / 2 ** 96) ** 2) / Math.log(1.0001));

/** sqrtPriceX96 for a price of token1 per token0 given as a 1e18-scaled rate. */
export const sqrtFor = price1Per0 => isqrt(price1Per0 * 2n ** 192n / 10n ** 18n);

/**
 * The first Chainlink round updated at or after `time`, or null if none exists yet. Walks back from the latest
 * round; rounds on Sepolia are about an hour apart, so this is a few reads.
 */
export async function firstRoundAtOrAfter(client, aggregator, time) {
  const [latestId, , , latestUpdated] = await client.readContract({ address: aggregator, abi: aggregatorAbi, functionName: 'latestRoundData' });
  if (latestUpdated < BigInt(time)) return null;
  let id = latestId;
  for (let i = 0; i < 500; i++) {
    if ((id & 0xffffffffffffffffn) <= 1n) return null;
    const [, , , previousUpdated] = await client.readContract({ address: aggregator, abi: aggregatorAbi, functionName: 'getRoundData', args: [id - 1n] });
    if (previousUpdated < BigInt(time)) return id;
    id -= 1n;
  }
  return null;
}

/** Bot keys: OATHBOOK_BOT_WALLETS (JSON, from a GitHub secret) or the local git-ignored file. */
export function loadWallets(file = 'bot-wallets.local.json') {
  if (process.env.OATHBOOK_BOT_WALLETS) return JSON.parse(process.env.OATHBOOK_BOT_WALLETS);
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
  throw Error(`No bot wallets: set OATHBOOK_BOT_WALLETS or create ${file} with deploy-live.mjs.`);
}

export function loadDeployment(file) {
  const d = JSON.parse(readFileSync(file, 'utf8'));
  if (!d.complete) throw Error(`${file} is not a complete deployment.`);
  for (const key of ['book', 'hook', 'score', 'sync', 'fleet', 'feed', 'router', 'swapRouter', 'usd', 'weth', 'lp']) d[key] = getAddress(d[key]);
  return d;
}

/** Reads logs in chunks (public RPCs cap the block range). */
export async function getLogsChunked(client, params, fromBlock, toBlock, chunk = 5_000n) {
  const logs = [];
  for (let from = BigInt(fromBlock); from <= toBlock; from += chunk) {
    const to = from + chunk - 1n > toBlock ? toBlock : from + chunk - 1n;
    logs.push(...await client.getLogs({ ...params, fromBlock: from, toBlock: to }));
  }
  return logs;
}
