// Shared plumbing for the v3 deploy and drill scripts: mode, clients, signers, sending with receipts.
import { readFile } from 'node:fs/promises';
import {
  ContractFunctionRevertedError, createPublicClient, createWalletClient, fallback, getAddress, http, parseEventLogs,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';

export const E = 10n ** 18n;
export const PARENT = 'oathbook-agents.eth';
export const OWNER = getAddress('0x571d2B2d3568B9D25c629c0C223a15fEC31b9756');
export const AGENT = getAddress('0x598Cf78919B91D8A9A67E67206AC430769190EE9');
export const MANAGER = getAddress('0xE03A1074c86CFeDd5C142C4F04F1a1536e203543');
export const CREATE2_DEPLOYER = getAddress('0x4e59b44847b379578588920cA78FbF26c0B4956C');
export const UNIVERSAL_RESOLVER = '0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe';
export const MIN_SQRT = 4295128740n;
export const MAX_SQRT = 1461446703485210103287273052203988822378723970341n;
/** Public Sepolia endpoints tried after SEPOLIA_RPC_URL (both checked on 6 December). */
export const LIVE_FALLBACKS = ['https://ethereum-sepolia-rpc.publicnode.com', 'https://sepolia.gateway.tenderly.co'];

/** --live (real Sepolia, local keys) or --fork (loopback Anvil, impersonated). */
export async function connect(mode) {
  const live = mode === 'live';
  const rpc = live ? process.env.SEPOLIA_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com'
    : process.env.OATHBOOK_DRILL_RPC || 'http://127.0.0.1:8545';
  if (!live && !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(rpc)) throw Error('Fork mode only runs against a loopback Anvil fork.');
  // Live: the configured endpoint first, then a second public one, so a connect timeout or rate limit on one
  // (nothing was sent) moves the request instead of failing a long run part-way.
  const transport = live
    ? fallback([rpc, ...LIVE_FALLBACKS.filter(url => url !== rpc)].map(url => http(url, { timeout: 60_000, retryCount: 3 })))
    : http(rpc, { timeout: 60_000, retryCount: 3 });
  const client = createPublicClient({ chain: sepolia, transport, pollingInterval: live ? 4_000 : 200 });
  if (!live) await client.request({ method: 'anvil_nodeInfo' });
  if (await client.getChainId() !== sepolia.id) throw Error('Expected Ethereum Sepolia (chain ID 11155111).');
  return { live, client, transport };
}

export function normalizeKey(raw, name) {
  const hex = String(raw ?? '').trim().replace(/^['"]|['"]$/g, '').replace(/^0x/i, '');
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw Error(`${name} is not a private key (expected 64 hex characters).`);
  return `0x${hex}`;
}

/** A wallet from a key (live) or an impersonated address (fork). */
export async function signer(ctx, { key, keyName, address }) {
  if (ctx.live || key) {
    const account = privateKeyToAccount(normalizeKey(key ?? process.env[keyName], keyName));
    if (address && getAddress(account.address) !== getAddress(address)) throw Error(`${keyName} is not ${address}.`);
    return createWalletClient({ account, chain: sepolia, transport: ctx.transport });
  }
  await ctx.client.request({ method: 'anvil_impersonateAccount', params: [address] });
  await ctx.client.request({ method: 'anvil_setBalance', params: [address, '0x56BC75E2D63100000'] });
  return createWalletClient({ account: address, chain: sepolia, transport: ctx.transport });
}

export const artifact = async (contract, file = contract) =>
  JSON.parse(await readFile(new URL(`../out/${file}.sol/${contract}.json`, import.meta.url)));

export async function confirm(ctx, hash) {
  const deadline = Date.now() + (ctx.live ? 15 * 60_000 : 120_000);
  for (;;) {
    const receipt = await ctx.client.getTransactionReceipt({ hash }).catch(() => null);
    if (receipt) return receipt;
    if (Date.now() > deadline) throw Error(`No receipt for ${hash}`);
    await new Promise(resolve => setTimeout(resolve, ctx.live ? 4_000 : 100));
  }
}

/** Sends one transaction per wallet at a time, so concurrent callers never reuse a nonce. */
const queues = new Map();
export function serial(wallet, task) {
  const key = wallet.account.address;
  const next = (queues.get(key) ?? Promise.resolve()).then(task, task);
  queues.set(key, next.catch(() => {}));
  return next;
}

/** Simulates first to surface the custom error, then sends. With expectRevert, mines the failing call as evidence. */
export async function sendTx(ctx, wallet, contract, functionName, args, { gas, expectRevert, value, dataSuffix } = {}) {
  let reason;
  try {
    await ctx.client.simulateContract({ ...contract, functionName, args, account: wallet.account.address, value, dataSuffix });
  } catch (error) {
    reason = error.walk?.(cause => cause instanceof ContractFunctionRevertedError)?.data?.errorName ?? error.shortMessage;
    if (!expectRevert) throw Error(`${functionName} would revert: ${reason}`);
  }
  if (expectRevert && reason !== expectRevert) throw Error(`${functionName}: expected ${expectRevert}, simulation gave ${reason ?? 'success'}`);
  // Headroom over the estimate: the hook's guarded payout makes tight estimates fragile.
  const limit = expectRevert ? 1_500_000n : gas ?? (await ctx.client.estimateContractGas({
    ...contract, functionName, args, value, dataSuffix, account: wallet.account.address,
  })) * 13n / 10n + 50_000n;
  return serial(wallet, async () => {
    const hash = await wallet.writeContract({ ...contract, functionName, args, value, dataSuffix, gas: limit });
    const receipt = await confirm(ctx, hash);
    if (receipt.status !== (expectRevert ? 'reverted' : 'success')) throw Error(`${functionName} ${receipt.status}: ${hash}`);
    return receipt;
  });
}

export function decodeEvents(abi, receipt, names) {
  return parseEventLogs({ abi, logs: receipt.logs, strict: false })
    .filter(event => !names || names.has(event.eventName))
    .map(event => ({ name: event.eventName, address: event.address, args: jsonable(event.args) }));
}

export const jsonable = value => typeof value === 'bigint' ? value.toString() : Array.isArray(value) ? value.map(jsonable)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, jsonable(v)])) : value;
