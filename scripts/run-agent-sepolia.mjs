import { readFile } from 'node:fs/promises';
import { createPublicClient, createWalletClient, decodeAbiParameters, encodeAbiParameters, http, isAddressEqual, parseEventLogs,
  keccak256, parseAbi, parseAbiParameters, parseUnits } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { prepareTrade } from './trade-steps.mjs';
import { runTreasury } from './treasury-agent.mjs';

async function main() {
  const [configPath, requestedInput, requestedMinimum, mode, commitmentHash] = process.argv.slice(2);
  if (!configPath || !requestedInput || !requestedMinimum || !['--broadcast', '--check'].includes(mode)) {
    throw new Error('Usage: npm run agent:sepolia -- <owner-policy.json> <input> <minimum-output> --check|--broadcast');
  }
  const config = JSON.parse(await readFile(configPath, 'utf8'));
  const { addresses, name, agent } = config;
  const input = parseUnits(requestedInput, 18);
  const minOutput = parseUnits(requestedMinimum, 18);
  const policy = {
    agent, poolId: config.poolId, maxInput: parseUnits(config.maxInput, 18),
    maxReserved: parseUnits(config.maxReserved, 18),
    minOutputNumerator: BigInt(config.minOutputNumerator), minOutputDenominator: BigInt(config.minOutputDenominator),
    maxGasPerTransaction: BigInt(config.maxGasPerTransaction), maxFeePerGas: parseUnits(config.maxFeeGwei, 9),
    maxTotalGasCost: parseUnits(config.maxTotalGasEth, 18),
  };
  const rpc = process.env.SEPOLIA_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com';
  const forkTest = process.env.OATHBOOK_FORK_TEST === 'true';
  if (forkTest && !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(rpc)) throw new Error('Fork tests require the local Anvil RPC.');
  const transport = http(rpc);
  const publicClient = createPublicClient({ chain: sepolia, transport });
  if (await publicClient.getChainId() !== sepolia.id) throw new Error('RPC is not Ethereum Sepolia.');
  const artifact = async (contract) => JSON.parse(await readFile(new URL(`../out/${contract}.sol/${contract}.json`, import.meta.url)));
  const [bookArtifact, routerArtifact] = await Promise.all(['OathBook', 'OathRouter'].map(artifact));
  const { usd, weth, book, hook, router } = addresses;
  const [token0, token1] = BigInt(usd) < BigInt(weth) ? [usd, weth] : [weth, usd];
  const poolId = keccak256(encodeAbiParameters(parseAbiParameters('address,address,uint24,int24,address'),
    [token0, token1, 0x800000, 60, hook]));
  const erc20 = parseAbi(['function balanceOf(address) view returns(uint256)']);
  const readBook = (functionName) => publicClient.readContract({ address: book, abi: bookArtifact.abi, functionName });
  const client = {
    estimateFeesPerGas: () => publicClient.estimateFeesPerGas(),
    waitForTransactionReceipt: (params) => publicClient.waitForTransactionReceipt(params),
    async readPolicyState() {
      const [bond, bondToken, configuredHook, available, nativeBalance, configuredManager] = await Promise.all([
        readBook('bondAmount'), readBook('bondToken'), readBook('hook'),
        publicClient.readContract({ address: usd, abi: erc20, functionName: 'balanceOf', args: [agent] }),
        publicClient.getBalance({ address: agent }),
        publicClient.readContract({ address: router, abi: routerArtifact.abi, functionName: 'manager' }),
      ]);
      if (!isAddressEqual(bondToken, usd) || !isAddressEqual(configuredHook, hook) ||
          !isAddressEqual(configuredManager, '0xE03A1074c86CFeDd5C142C4F04F1a1536e203543')) {
        throw new Error('Deployment does not match the approved bond token, hook, and Sepolia PoolManager.');
      }
      // v2 books size the bond (2% of value, prototype minimum) and add a non-refundable check-in fee.
      let reserved = bond;
      try {
        const [, feeBps, bondBps] = await readBook('rules');
        const scaled = (input * BigInt(bondBps)) / 10_000n;
        reserved = (scaled > bond ? scaled : bond) + (input * BigInt(feeBps)) / 10_000n;
      } catch {}
      return { activePool: poolId, bond: reserved, available, nativeBalance };
    },
  };
  const prepare = (stage, options) => prepareTrade(stage, addresses, {
    client: publicClient, agent, name, bookArtifact, routerArtifact, ...options,
  });
  const checkComplete = Symbol('check complete');
  let recovery;
  if (commitmentHash) {
    if (!/^0x[0-9a-f]{64}$/i.test(commitmentHash)) throw new Error('Expected the original commitment transaction hash.');
    const universalResolverAddress = '0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe';
    const [receipt, record, block, latest, pending] = await Promise.all([
      publicClient.getTransactionReceipt({ hash: commitmentHash }),
      publicClient.getEnsText({ name, key: 'oath.plan', universalResolverAddress }),
      publicClient.getBlock(),
      publicClient.getTransactionCount({ address: agent }),
      publicClient.getTransactionCount({ address: agent, blockTag: 'pending' }),
    ]);
    if (pending !== latest) throw new Error('Wait for the pending treasury transaction before resuming.');
    if (!record || receipt.status !== 'success') throw new Error('Original commitment or ENS record is unavailable.');
    const [plan] = decodeAbiParameters(parseAbiParameters('(address trader,bytes32 poolId,bool zeroForOne,uint128 input,uint128 minOutput,uint64 opensAt,uint64 closesAt,uint256 nonce)'), record);
    const read = (functionName, args) => publicClient.readContract({ address: book, abi: bookArtifact.abi, functionName, args });
    const id = await read('planId', [plan]);
    const matchingCommit = parseEventLogs({ abi: bookArtifact.abi, eventName: 'Committed', logs: receipt.logs })
      .some(log => isAddressEqual(log.address, book) && log.args.id === id && isAddressEqual(log.args.trader, agent));
    if (!matchingCommit || plan.poolId !== poolId || plan.input !== input || plan.minOutput !== minOutput) {
      throw new Error('Current ENS plan does not match the original commitment and owner policy.');
    }
    const [bond, filled, refunded] = await publicClient.readContract({ address: book, functionName: 'commitments', args: [id],
      abi: parseAbi(['function commitments(bytes32) view returns(uint128 bond,bool filled,bool refunded)']) });
    if (refunded || !bond) throw new Error('This commitment is already closed or has no active bond.');
    const iso = timestamp => new Date(Number(timestamp) * 1000).toISOString();
    recovery = { record, swap: !filled && block.timestamp < plan.closesAt,
      window: { opensAt: iso(plan.opensAt), closesAt: iso(plan.closesAt) } };
    console.log('Original commitment verified.', recovery.swap ? 'Next step: swap.' : 'Next step: settlement.');
    if (mode === '--check') return;
  }
  let wallet = { account: { address: agent }, sendTransaction() { throw Error('check mode'); } };
  if (mode === '--broadcast' && forkTest) {
    await publicClient.request({ method: 'anvil_impersonateAccount', params: [agent] });
    wallet = createWalletClient({ account: agent, chain: sepolia, transport });
  } else if (mode === '--broadcast') {
    const key = process.env.OATHBOOK_AGENT_PRIVATE_KEY;
    if (!key) throw new Error('Configure the dedicated testnet signer locally in OATHBOOK_AGENT_PRIVATE_KEY.');
    wallet = createWalletClient({ account: privateKeyToAccount(key), chain: sepolia, transport });
  }
  try {
    await runTreasury({ client, wallet, policy, input, minOutput, recovery,
      prepare: async (stage, options) => {
        const tx = await prepare(stage, options);
        if (mode === '--check') {
          console.log('Policy and live publication gas simulation passed. No transaction sent.');
          throw checkComplete;
        }
        return tx;
      },
      onSwapRejected: forkTest ? error => {
        const reverted = /execution reverted/i.test(error.shortMessage || error.message);
        if (reverted) console.log('swap skipped: the committed swap reverted during simulation');
        return reverted;
      } : undefined,
      wait: async (timestamp, { missed = false } = {}) => {
        if (forkTest && config.rehearsalLp && !config.lpChecked) {
          const value = await publicClient.getEnsText({ name, key: 'oath.plan',
            universalResolverAddress:'0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe' });
          const [plan] = decodeAbiParameters(parseAbiParameters('(address trader,bytes32 poolId,bool zeroForOne,uint128 input,uint128 minOutput,uint64 opensAt,uint64 closesAt,uint256 nonce)'), value);
          const id = await publicClient.readContract({address:book,abi:bookArtifact.abi,functionName:'planId',args:[plan]});
          const started = Date.now();
          while (!await publicClient.readContract({address:config.rehearsalLp,abi:parseAbi(['function prepared(bytes32) view returns(bool)']),functionName:'prepared',args:[id]})) {
            if (Date.now()-started>90_000) throw new Error('LP did not prepare during the fork rehearsal.');
            await new Promise(resolve=>setTimeout(resolve,500));
          }
          config.lpChecked = true;
        }
        const target = Math.floor(Date.parse(timestamp) / 1000) + (forkTest && missed ? 901 : 0);
        if (forkTest) {
          await publicClient.request({ method: 'evm_setNextBlockTimestamp', params: [target] });
          await publicClient.request({ method: 'evm_mine' });
        }
        while ((await publicClient.getBlock()).timestamp < BigInt(target)) {
          await new Promise((resolve) => setTimeout(resolve, 12_000));
        }
      },
      report: ({ stage, hash, state }) => console.log(stage, state, hash),
    });
  } catch (error) {
    if (error !== checkComplete) throw error;
  }
}
main().catch((error) => {
  console.error(error.shortMessage || error.message);
  process.exitCode = 1;
});
