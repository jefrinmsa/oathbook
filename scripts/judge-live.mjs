import lpPolicy from './lp-live-judge-policy.json' with { type: 'json' };
import {
  createPublicClient, encodeAbiParameters, encodeFunctionData, formatEther, getAddress, http,
  isAddressEqual, keccak256, parseAbi, parseAbiParameters, parseEventLogs, parseUnits, toHex,
} from 'viem';
import { namehash, packetToBytes } from 'viem/ens';
import { sepolia } from 'viem/chains';
import { checkInDeposit, selectTradeWindow } from './trade-steps.mjs';

const name = 'judge.oathbook-agents.eth';
const trader = '0x7a7054498711e0E821C7DD8382F558Ea25671f81';
export const book = getAddress(process.env.OATHBOOK_LIVE_BOOK || '0x84A819d5C07644E02b2aB1d916F02732690add9A');
const usd = '0x21E7Ab57C431bB307240a1c98ad00C1B2E3F2748'.toLowerCase();
const weth = '0x4bd32f03171c7f8abcb3465ee1cc63f696694f56';
const router = '0x5b1b14a756854764ba408b6a74db4cccd1c1f232';
const publisher = '0xAE42A1D66Cd24b1D41B0769b65700123f1f224c7';
const universalResolverAddress = '0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe';
const dns = toHex(packetToBytes(name));
const node = namehash(name);
const abi = parseAbi([
  'function traderName(address) view returns(bytes32,bytes)',
  'function minimumNotice() view returns(uint64)',
  'function bondAmount() view returns(uint128)',
  'function resolver() view returns(address)',
  'function hook() view returns(address)',
  'function bondToken() view returns(address)',
  'function balanceOf(address) view returns(uint256)',
  'function allowance(address,address) view returns(uint256)',
  'function approve(address,uint256) returns(bool)',
  'function publish(string)',
  'event TextUpdated(uint256 indexed recordId,string indexed keyHash,string key,string value)',
  'event Approval(address indexed owner,address indexed spender,uint256 value)',
  'event Transfer(address indexed from,address indexed to,uint256 value)',
  'function forfeitureRecipient() view returns(address)',
  'event Filled(bytes32 indexed id,uint128 input,uint128 output)',
  'event Settled(bytes32 indexed id,address indexed trader,uint8 outcome,uint128 bond)',
  'event Committed(bytes32 indexed id,address indexed trader,uint128 bond)',
]);
const planType = parseAbiParameters('(address trader,bytes32 poolId,bool zeroForOne,uint128 input,uint128 minOutput,uint64 opensAt,uint64 closesAt,uint256 nonce)');
export const commitAbi = parseAbi(['function commit((address trader,bytes32 poolId,bool zeroForOne,uint128 input,uint128 minOutput,uint64 opensAt,uint64 closesAt,uint256 nonce)) returns(bytes32)']);
export const settlementAbi = parseAbi(['function settle((address trader,bytes32 poolId,bool zeroForOne,uint128 input,uint128 minOutput,uint64 opensAt,uint64 closesAt,uint256 nonce))']);
const swapAbi = parseAbi(['function swapCommitted((address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks),(address trader,bytes32 poolId,bool zeroForOne,uint128 input,uint128 minOutput,uint64 opensAt,uint64 closesAt,uint256 nonce),uint160 priceLimit)']);
const outcomes = ['Pending','Filled','Excused','Forfeited','Neutral refund'];
const client = createPublicClient({chain:sepolia,transport:http(
  process.env.SEPOLIA_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com',{timeout:10000,retryCount:1})});
const read = (address,functionName,args) => client.readContract({address,abi,functionName,args});
const iso = seconds => new Date(Number(seconds)*1000).toISOString();
const amount = input => {
  if (typeof input !== 'string' || !/^\d{1,8}(?:\.\d{1,18})?$/.test(input)) throw Error('Enter a valid token amount.');
  const units = parseUnits(input,18);
  if (units <= 0n) throw Error('Token amounts must be positive.');
  return units;
};
function evidence(receipt, block) {
  return {hash:receipt.transactionHash,block:String(receipt.blockNumber),timestamp:iso(block.timestamp)};
}

export async function judgeLive(params) {
  const action=params.get('action');
  if (!isAddressEqual(getAddress(params.get('wallet') || ''),trader)) throw Error('Connect the registered Oathbook Judge wallet.');
  if (await client.getChainId()!==sepolia.id) throw Error('Expected Ethereum Sepolia.');
  const [[registeredNode,registeredDns],resolved,bond,notice,block,hook,bondToken]=await Promise.all([
    read(book,'traderName',[trader]),client.getEnsAddress({name,universalResolverAddress}),
    read(book,'bondAmount'),read(book,'minimumNotice'),client.getBlock(),read(book,'hook'),read(book,'bondToken'),
  ]);
  if (registeredNode!==node || registeredDns!==dns || !resolved || !isAddressEqual(resolved,trader)) {
    throw Error('The connected wallet does not match the registered ENS identity.');
  }
  if (!isAddressEqual(bondToken,usd) || BigInt(hook)===0n) throw Error('The selected judge pool is not configured.');
  const key={currency0:usd,currency1:weth,fee:0x800000,tickSpacing:60,hooks:hook};
  const poolId=keccak256(encodeAbiParameters(parseAbiParameters('address,address,uint24,int24,address'),
    [usd,weth,0x800000,60,hook]));
  if (action==='connect') {
    const opensAt=notice===120n ? ((block.timestamp+359n)/60n)*60n : selectTradeWindow(block.timestamp,notice).opensAt;
    return {name,book,balance:formatEther(await read(usd,'balanceOf',[trader])),bond:formatEther(bond),noticeSeconds:Number(notice),opensAt:iso(opensAt),closesAt:iso(opensAt+1800n)};
  }
  const requestedWindow={opensAt:params.get('opensAt'),closesAt:params.get('closesAt')};
  const {opensAt,closesAt}=selectTradeWindow(action==='publish'||action==='bond' ? block.timestamp : 0n,
    action==='publish'||action==='bond' ? notice : 0n,requestedWindow);
  const nonce=params.get('nonce');
  if (!/^\d{1,24}$/.test(nonce || '')) throw Error('The plan nonce is invalid.');
  const plan={trader,poolId,zeroForOne:true,input:amount(params.get('input')),minOutput:amount(params.get('minimum')),
    opensAt,closesAt,nonce:BigInt(nonce)};
  const record=encodeAbiParameters(planType,[plan]);
  const commitment=keccak256(encodeAbiParameters(
    [{type:'uint256'},{type:'address'},...planType],[BigInt(sepolia.id),book,plan]));
  if (action==='lp-status') {
    if (!isAddressEqual(book,lpPolicy.book) || poolId!==lpPolicy.poolId) return {pending:true};
    const fromBlock=params.get('fromBlock') || '';
    if (!/^\d{1,12}$/.test(fromBlock)) throw Error('Invalid commitment block.');
    const start=BigInt(fromBlock);
    if (start>block.number || block.number-start>5000n) return {pending:true};
    const [[amount],[event]]=await Promise.all([
      client.readContract({address:book,abi:parseAbi(['function commitments(bytes32) view returns(uint128,bool,bool)']),
        functionName:'commitments',args:[commitment]}),
      client.getLogs({address:lpPolicy.lp,event:parseAbi(['event Prepared(bytes32 indexed commitment,int24 lower,int24 upper,uint128 liquidity)'])[0],
        args:{commitment},fromBlock:start,toBlock:block.number,strict:true}),
    ]);
    if (!event) return {pending:true,bondChecked:amount===bond};
    const at=await client.getBlock({blockHash:event.blockHash});
    return {commitment,hash:event.transactionHash,block:String(event.blockNumber),timestamp:iso(at.timestamp),
      detail:'Ticks '+event.args.lower+' to '+event.args.upper+' � '+(at.timestamp<opensAt?'Prepared before the swap window':'Prepared after the window opened')};
  }
  if (action.startsWith('verify-') || action==='settlement-status') {
    let hash=params.get('hash') || '';
    if (action==='settlement-status') {
      const fromBlock=params.get('fromBlock') || '';
      if (!/^\d{1,12}$/.test(fromBlock)) throw Error('Invalid commitment block.');
      const start=BigInt(fromBlock);
      if (start>block.number || block.number-start>5000n) return {pending:true};
      const [event]=await client.getLogs({address:book,event:abi.find(item=>item.name==='Settled'),
        args:{id:commitment,trader},fromBlock:start,toBlock:block.number,strict:true});
      if (!event) return {pending:true};
      hash=event.transactionHash;
    }
    if (!/^0x[0-9a-f]{64}$/i.test(hash)) throw Error('Invalid transaction hash.');
    const receipt=await client.getTransactionReceipt({hash});
    if (receipt.status!=='success' || (action!=='verify-settle' && action!=='settlement-status' && !isAddressEqual(receipt.from,trader))) throw Error('The transaction did not succeed from the judge wallet.');
    const at=await client.getBlock({blockHash:receipt.blockHash});
    const logs=(address,eventName)=>parseEventLogs({abi,eventName,logs:receipt.logs.filter(log=>isAddressEqual(log.address,address))});
    if (action==='verify-publish') {
      const resolver=await read(book,'resolver');
      const current=await client.getEnsText({name,key:'oath.plan',universalResolverAddress});
      if (current!==record || !logs(resolver,'TextUpdated').some(log=>log.args.key==='oath.plan'&&log.args.value===record)) {
        throw Error('The confirmed ENS publication does not match these terms.');
      }
    } else if (action==='verify-approve') {
      if (!logs(usd,'Approval').some(log=>isAddressEqual(log.args.owner,trader)&&isAddressEqual(log.args.spender,book)&&log.args.value===bond)) {
        throw Error('The receipt does not approve this bond.');
      }
    } else if (action==='verify-bond') {
      if (!logs(book,'Committed').some(log=>log.args.id===commitment&&isAddressEqual(log.args.trader,trader)&&log.args.bond===bond)) {
        throw Error('The receipt does not contain the matching judge commitment.');
      }
      if (!logs(usd,'Transfer').some(log=>isAddressEqual(log.args.from,trader)&&isAddressEqual(log.args.to,book)&&log.args.value===bond)) {
        throw Error('The receipt does not contain the matching test USD deposit.');
      }
    } else if (action==='verify-swapApproval') {
      if (!logs(usd,'Approval').some(({args})=>isAddressEqual(args.owner,trader)&&isAddressEqual(args.spender,router)&&args.value===plan.input)) {
        throw Error('The receipt does not approve the committed swap input.');
      }
    } else if (action==='verify-swap') {
      const fill=logs(book,'Filled').find(({args})=>args.id===commitment&&args.input===plan.input&&args.output>=plan.minOutput);
      if (!fill || !logs(usd,'Transfer').some(({args})=>isAddressEqual(args.from,trader)&&args.value===fill.args.input) ||
          !logs(weth,'Transfer').some(({args})=>isAddressEqual(args.to,trader)&&args.value===fill.args.output)) {
        throw Error('The receipt does not reconcile the committed fill and token transfers.');
      }
      return {commitment,...evidence(receipt,at),detail:formatEther(fill.args.input)+' test USD paid · '+formatEther(fill.args.output)+' test WETH received'};
    } else if ((action==='verify-settle' || action==='settlement-status')) {
      const settlement=logs(book,'Settled').find(({args})=>args.id===commitment&&isAddressEqual(args.trader,trader)&&args.bond===bond);
      const outcome=settlement?.args.outcome;
      if (!outcome || !outcomes[outcome]) throw Error('The receipt does not settle this commitment.');
      const forfeited=outcome===3;
      const recipient=forfeited ? await read(book,'forfeitureRecipient') : trader;
      if (!logs(usd,'Transfer').some(({args})=>isAddressEqual(args.from,book)&&isAddressEqual(args.to,recipient)&&args.value===bond)) {
        throw Error('The receipt does not contain the matching bond payout.');
      }
      return {commitment,...evidence(receipt,at),detail:outcomes[outcome]+' · '+formatEther(bond)+' test USD '+(forfeited?'forfeited to ':'returned to ')+recipient};
    } else throw Error('Unknown receipt check.');
    return {commitment,...evidence(receipt,at)};
  }
  if (action==='publish' || action==='bond') {
    const balance=await read(usd,'balanceOf',[trader]);
    if (balance<plan.input+bond) {
      throw Error('This plan needs '+formatEther(plan.input+bond)+' test USD including the bond. Your wallet has '+formatEther(balance)+'. Lower the spend or fund the wallet.');
    }
  }
  let to,data;
  if (action==='publish') {
    to=publisher;
    data=encodeFunctionData({abi,functionName:'publish',args:[record]});
  } else if (action==='approve') {
    to=usd;
    data=encodeFunctionData({abi,functionName:'approve',args:[book,await checkInDeposit(client,book,plan)]});
  } else if (action==='bond') {
    const [current,allowance]=await Promise.all([
      client.getEnsText({name,key:'oath.plan',universalResolverAddress}),read(usd,'allowance',[trader,book]),
    ]);
    if (current!==record) throw Error('Publish these exact terms before posting the bond.');
    if (allowance<await checkInDeposit(client,book,plan)) return {approvalRequired:true};
    to=book;
    data=encodeFunctionData({abi:commitAbi,functionName:'commit',args:[plan]});
  } else if (action==='swapApproval') {
    to=usd;
    data=encodeFunctionData({abi,functionName:'approve',args:[router,plan.input]});
  } else if (action==='swap') {
    if (block.timestamp<opensAt) throw Error('The swap window has not opened.');
    if (block.timestamp>=closesAt) throw Error('The swap window has closed.');
    if (await read(usd,'allowance',[trader,router])<plan.input) return {approvalRequired:true};
    to=router;
    data=encodeFunctionData({abi:swapAbi,functionName:'swapCommitted',args:[key,plan,4295128740n]});
  } else if (action==='settle') {
    if (block.timestamp<closesAt) throw Error('Settlement opens when the trade window closes.');
    to=book;
    data=encodeFunctionData({abi:settlementAbi,functionName:'settle',args:[plan]});
  } else throw Error('Unknown transaction step.');
  await client.estimateGas({account:trader,to,data});
  return {transaction:{from:trader,to,data},commitment};
}
