import { setTimeout as delay } from 'node:timers/promises';
import { createPublicClient, createWalletClient, decodeFunctionData, http, isAddressEqual, parseAbi, parseAbiItem, parseGwei, toFunctionSelector } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { book, commitAbi, settlementAbi } from './judge-live.mjs';

const committed = parseAbiItem('event Committed(bytes32 indexed id,address indexed trader,uint128 bond)');
const commitAbiSelector = toFunctionSelector(commitAbi[0]).slice(2);
const outcomes = parseAbi([
  'function outcomes(bytes32) view returns(uint8)',
  'function planId((address trader,bytes32 poolId,bool zeroForOne,uint128 input,uint128 minOutput,uint64 opensAt,uint64 closesAt,uint256 nonce)) view returns(bytes32)',
]);

async function recoverPlan(client, input, id, trader) {
  // A wallet may wrap the static commit calldata inside a batch.
  for (let offset=input.indexOf(commitAbiSelector,2); offset!==-1; offset=input.indexOf(commitAbiSelector,offset+1)) {
    if (offset%2 || input.length<offset+8+8*64) continue;
    let plan;
    try {
      ({args:[plan]}=decodeFunctionData({abi:commitAbi,data:'0x'+input.slice(offset,offset+8+8*64)}));
    } catch {
      continue;
    }
    if (!isAddressEqual(plan.trader,trader)) continue;
    const candidate=await client.readContract({address:book,abi:outcomes,functionName:'planId',args:[plan]});
    if (candidate===id) return plan;
  }
}

async function main() {
  const [mode, start = '12270972'] = process.argv.slice(2);
  if (!['--check','--broadcast'].includes(mode) || !/^\d+$/.test(start)) {
    throw Error('Usage: node scripts/run-judge-settlement.mjs --check|--broadcast [first commitment block]');
  }
  const transport = http(process.env.SEPOLIA_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com', {timeout:10000});
  const client = createPublicClient({chain:sepolia,transport});
  if (await client.getChainId()!==sepolia.id) throw Error('Expected Ethereum Sepolia.');
  const wallet = mode==='--broadcast' ? createWalletClient({
    account:privateKeyToAccount(process.env.OATHBOOK_SETTLEMENT_PRIVATE_KEY || '0x'),chain:sepolia,transport,
  }) : null;
  const feeCap = parseGwei(process.env.OATHBOOK_SETTLEMENT_MAX_FEE_GWEI || '10');
  const gasCap = BigInt(process.env.OATHBOOK_SETTLEMENT_MAX_GAS || '350000');
  if (gasCap<=0n || feeCap<=0n) throw Error("Settlement gas and fee caps must be positive.");
  const pending = new Map();
  let cursor = BigInt(start);
  console.log('Checking commitments on',book,'from block',start);
  do {
    try {
      const block=await client.getBlock();
      while (cursor<=block.number) {
        const end=cursor+999n<block.number ? cursor+999n : block.number;
        const logs=await client.getLogs({address:book,event:committed,fromBlock:cursor,toBlock:end,strict:true});
        for (const log of logs) pending.set(log.args.id,log);
        cursor=end+1n;
      }
      for (const [id,log] of pending) {
        try {
          const outcome=await client.readContract({address:book,abi:outcomes,functionName:'outcomes',args:[id]});
          if (outcome!==0) {
            if (!wallet) console.log(id,'already settled, outcome',outcome);
            pending.delete(id);
            continue;
          }
          const tx=await client.getTransaction({hash:log.transactionHash});
          const plan=await recoverPlan(client,tx.input,id,log.args.trader);
          if (!plan) throw Error('Could not recover the plan matching this commitment.');
          if (!wallet) console.log(id,'window closes',new Date(Number(plan.closesAt)*1000).toISOString());
          if (block.timestamp<plan.closesAt) continue;
          const call={address:book,abi:settlementAbi,functionName:'settle',args:[plan],account:wallet?.account || log.args.trader};
          const gas=(await client.estimateContractGas(call))*120n/100n;
          if (!wallet) { console.log(id,'can settle, estimated gas limit',String(gas)); continue; }
          const fees=await client.estimateFeesPerGas();
          if (gas>gasCap) throw Error(`Settlement needs ${gas} gas with buffer, above the configured ${gasCap} cap.`);
          if (fees.maxFeePerGas>feeCap) throw Error("Settlement fee estimate exceeds the configured fee cap.");
          const hash=await wallet.writeContract({...call,...fees,gas});
          console.log('Settlement submitted',id,hash);
          const receipt=await client.waitForTransactionReceipt({hash,timeout:30000});
          if (receipt.status==='success') { console.log('Settlement confirmed',id,hash); pending.delete(id); }
        } catch(error) {
          console.error(id,error.shortMessage || error.message);
          if (!wallet) process.exitCode=1;
        }
      }
    } catch(error) {
      console.error(error.shortMessage || error.message);
      if (!wallet) process.exitCode=1;
    }
    if (wallet) await delay(12000);
  } while(wallet);
}
main().catch(error=>{console.error(error.shortMessage || error.message);process.exitCode=1;});

