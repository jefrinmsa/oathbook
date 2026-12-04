import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { createPublicClient, createWalletClient, decodeAbiParameters, getAddress, http, isAddressEqual,
  parseAbi, parseAbiParameters, parseUnits } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { normalize } from 'viem/ens';
import { sepolia } from 'viem/chains';

const planType = '(address trader,bytes32 poolId,bool zeroForOne,uint128 input,uint128 minOutput,uint64 opensAt,uint64 closesAt,uint256 nonce)';
const lpAbi = parseAbi(['function owner() view returns(address)', 'function book() view returns(address)',
  'function prepared(bytes32) view returns(bool)', `function react(${planType} plan,uint128 amount)`]);
const bookAbi = parseAbi([`function planId(${planType} plan) view returns(bytes32)`,
  'function commitments(bytes32) view returns(uint128 bond,bool filled,bool refunded)']);

async function main() {
  const [configPath, mode] = process.argv.slice(2);
  if (!configPath || !['--check', '--broadcast'].includes(mode)) {
    throw new Error('Usage: npm run lp:sepolia -- <lp-policy.json> --check|--broadcast');
  }
  const policy = JSON.parse(await readFile(configPath, 'utf8'));
  const name = normalize(policy.name);
  const lp = getAddress(policy.lp);
  const book = getAddress(policy.book);
  const amount = parseUnits(policy.liquidity, 18);
  const gasCap = BigInt(policy.maxGas);
  const feeCap = parseUnits(policy.maxFeeGwei, 9);
  if (amount <= 0n || gasCap <= 0n || feeCap <= 0n) throw new Error('Liquidity and gas limits must be positive.');
  const rpc = process.env.SEPOLIA_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com';
  const forkTest = process.env.OATHBOOK_FORK_TEST === 'true';
  if (forkTest && !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(rpc)) throw new Error('Fork tests require local Anvil.');
  const transport = http(rpc);
  const client = createPublicClient({ chain: sepolia, transport });
  if (await client.getChainId() !== sepolia.id) throw new Error('RPC is not Ethereum Sepolia.');
  const readLp = (functionName, args = []) => client.readContract({ address: lp, abi: lpAbi, functionName, args });
  const [owner, deployedBook] = await Promise.all([readLp('owner'), readLp('book')]);
  if (!isAddressEqual(deployedBook, book)) throw new Error('LP does not use the approved commitment book.');

  let wallet;
  if (mode === '--broadcast' && forkTest) {
    await client.request({ method:'anvil_impersonateAccount', params:[owner] });
    wallet = createWalletClient({ account:owner, chain:sepolia, transport });
  } else if (mode === '--broadcast') {
    const key = process.env.OATHBOOK_LP_PRIVATE_KEY;
    if (!key) throw new Error('Configure the LP owner signer locally in OATHBOOK_LP_PRIVATE_KEY.');
    wallet = createWalletClient({ account: privateKeyToAccount(key), chain: sepolia, transport });
    if (!isAddressEqual(wallet.account.address, owner)) throw new Error('Signer does not own the LP position.');
  }
  const universalResolverAddress = '0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe';
  const readBook = (functionName, args) => client.readContract({ address: book, abi: bookAbi, functionName, args });
  if (wallet) console.log('Watching Sepolia for a bonded announcement for', name);
  for (;;) {
    const [value, trader, block] = await Promise.all([
      client.getEnsText({ name, key: 'oath.plan', universalResolverAddress }),
      client.getEnsAddress({ name, universalResolverAddress }),
      client.getBlock(),
    ]);
    if (value && trader) {
      const [plan] = decodeAbiParameters(parseAbiParameters(planType), value);
      if (isAddressEqual(plan.trader, trader) && plan.poolId === policy.poolId && block.timestamp < plan.opensAt) {
        const id = await readBook('planId', [plan]);
        const [[bond], prepared] = await Promise.all([readBook('commitments', [id]), readLp('prepared', [id])]);
        if (bond > 0n && !prepared) {
          console.log("LP verified the posted bond for commitment", id);
          const args = [plan, amount];
          const gas = await client.estimateContractGas({ address: lp, abi: lpAbi, functionName: 'react', args, account: owner });
          const limit = gas + gas / 5n;
          const fees = await client.estimateFeesPerGas();
          if (limit > gasCap || fees.maxFeePerGas > feeCap) throw new Error('LP transaction exceeds owner gas limits.');
          if (!wallet) {
            console.log('Eligible bonded commitment', id, 'estimated gas', String(gas));
            return;
          }
          const hash = await wallet.writeContract({ address: lp, abi: lpAbi, functionName: 'react', args,
            gas: limit, maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas });
          console.log('LP submitted', hash);
          const receipt = await client.waitForTransactionReceipt({ hash });
          if (receipt.status !== 'success') throw new Error(`LP reaction reverted: ${hash}`);
          console.log('LP prepared for commitment', id, hash);
          if (process.env.OATHBOOK_LP_CONTINUOUS !== 'true') return;
        }
      }
    }
    if (!wallet) {
      console.log('No unhandled bonded plan for the approved pool before its window.');
      return;
    }
    await delay(forkTest ? 500 : 12_000);
  }
}

main().catch((error) => {
  console.error(error.shortMessage || error.message);
  process.exitCode = 1;
});
