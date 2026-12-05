import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { concatHex, createPublicClient, createWalletClient, encodeAbiParameters, getAddress, http,
  keccak256, parseAbi, parseAbiParameters, parseEventLogs, toHex } from 'viem';
import { namehash, packetToBytes } from 'viem/ens';
import { sepolia } from 'viem/chains';
import { linkedBytecode } from './link.mjs';

const rpc = process.env.OATHBOOK_REHEARSAL_RPC || 'http://127.0.0.1:8545';
if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(rpc)) throw Error('Rehearsal requires loopback Anvil.');
const [input = '10', minimum = '9'] = process.argv.slice(2);
const transport = http(rpc);
const client = createPublicClient({ chain: sepolia, transport });
await client.request({ method: 'anvil_nodeInfo' });
if (await client.getChainId() !== sepolia.id) throw Error('Start a local Sepolia fork on port 8545.');
const name = 'oathbook-agents.eth';
const agent = '0x598Cf78919B91D8A9A67E67206AC430769190EE9';
const owner = '0x571d2B2d3568B9D25c629c0C223a15fEC31b9756';
const manager = '0xE03A1074c86CFeDd5C142C4F04F1a1536e203543';
const resolver = await client.getEnsResolver({name,universalResolverAddress:'0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe'});
await client.request({method:'anvil_impersonateAccount',params:[owner]});
await client.request({method:'anvil_impersonateAccount',params:[agent]});
// Fork-only gas top-up so the rehearsal does not depend on the live wallets' Sepolia balances.
for (const account of [owner,agent]) await client.request({method:'anvil_setBalance',params:[account,'0x56BC75E2D63100000']});
const ownerWallet = createWalletClient({account:owner,chain:sepolia,transport});
const agentWallet = createWalletClient({account:agent,chain:sepolia,transport});
const artifact = async (contract, file = contract) =>
  JSON.parse(await readFile(new URL(`../out/${file}.sol/${contract}.json`, import.meta.url)));
async function confirm(hash) {
  const receipt = await client.waitForTransactionReceipt({hash});
  if (receipt.status !== 'success') throw Error(`Transaction reverted: ${hash}`);
  return receipt;
}
async function deploy(contract, args, file, libraries = {}) {
  const a = await artifact(contract,file);
  const receipt = await confirm(await ownerWallet.deployContract({abi:a.abi,bytecode:linkedBytecode(a,libraries),args}));
  const {abi} = a;
  console.log(contract,receipt.contractAddress);
  return {address:receipt.contractAddress,abi};
}
const tx = async (wallet, contract, functionName, args) => confirm(await wallet.writeContract({
  ...contract,functionName,args,
}));
const usd = await deploy('PrototypeToken',['OathTestUSD',agent],'PrototypeOneSetup');
const weth = await deploy('PrototypeToken',['OathTestWETH',agent],'PrototypeOneSetup');
const bookLogic = await deploy('OathBookLogic',[]);
const book = await deploy('OathBook',[usd.address,10n**18n,3600n,resolver,namehash(name),toHex(packetToBytes(name))],
  'OathBook',{OathBookLogic:bookLogic.address});
const router = await deploy('OathRouter',[manager]);
const hookLogic = await deploy('OathHookLogic',[]);
const factory = await deploy('OathHookFactory',[],'OathHookFactory',{OathHookLogic:hookLogic.address});
const feed = await deploy('ScriptedReferenceFeed',[owner]);
await tx(ownerWallet,book,'configureSettlement',[feed.address,owner,900]);
const hookCode = linkedBytecode(await artifact('OathHook'),{OathHookLogic:hookLogic.address});
const initHash = keccak256(concatHex([hookCode,encodeAbiParameters(parseAbiParameters('address,address,address'),
  [manager,book.address,router.address])]));
let hook;
for(let i=0;i<200000;i++){
  const salt=toHex(i,{size:32});
  const candidate=getAddress(`0x${keccak256(concatHex(['0xff',factory.address,salt,initHash])).slice(-40)}`);
  if((BigInt(candidate)&0x3fffn)!==0xc0n) continue;
  await tx(ownerWallet,factory,'deploy',[salt,manager,book.address,router.address]);
  hook=candidate;
  break;
}
if(!hook) throw Error('No hook address found');
await tx(ownerWallet,book,'configureHook',[hook]);
const [currency0,currency1] = [usd.address,weth.address].sort((a,b)=>BigInt(a)<BigInt(b)?-1:1);
const key={currency0,currency1,fee:0x800000,tickSpacing:60,hooks:hook};
const poolId=keccak256(encodeAbiParameters(parseAbiParameters('address,address,uint24,int24,address'),
  [currency0,currency1,key.fee,key.tickSpacing,hook]));
await tx(ownerWallet,{address:manager,abi:parseAbi(['function initialize((address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks) key,uint160 sqrtPriceX96) returns(int24)'])},'initialize',[key,1n<<96n]);
// v2 book: register the pool and publish the outside reference price (1:1) before check-in.
await tx(ownerWallet,book,'configurePool',[poolId,BigInt(currency0)===BigInt(usd.address)]);
const observedAt=(await client.getBlock()).timestamp;
for (const direction of [true,false]) await tx(ownerWallet,feed,'publish',[poolId,direction,observedAt,10n**18n]);
const lp=await deploy('ReactiveLiquidity',[manager,book.address,key]);
for(const token of [usd,weth]) await tx(agentWallet,token,'transfer',[lp.address,50n*10n**18n]);
await tx(ownerWallet,lp,'seed',[1000n*10n**18n]);
const dir=await mkdtemp(join(tmpdir(),'oathbook-rehearsal-'));
const agentPath=join(dir,'agent.json'),lpPath=join(dir,'lp.json');
const agentPolicy=JSON.parse(await readFile(new URL('./sepolia-policy.example.json',import.meta.url),'utf8'));
await writeFile(agentPath,JSON.stringify({...agentPolicy,poolId,rehearsalLp:lp.address,
  addresses:{usd:usd.address,weth:weth.address,book:book.address,router:router.address,hook}}));
await writeFile(lpPath,JSON.stringify({name,lp:lp.address,book:book.address,poolId,
  liquidity:'2000', maxGas:'1600000',maxFeeGwei:'2'}));
const logs=[];
const children=[];
let markWatching;
const watching = new Promise(resolve => { markWatching = resolve; });
function stopChildren() {
  for (const child of children) child.kill();
  process.exit(1);
}
process.once('disconnect', stopChildren);
function launch(file,args){
  const child=spawn(process.execPath,[file,...args],{env:{...process.env,SEPOLIA_RPC_URL:rpc,OATHBOOK_FORK_TEST:'true'},
    stdio:['ignore','pipe','inherit'],windowsHide:true});
  children.push(child);
  let pending = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    logs.push(chunk);
    process.stdout.write(chunk);
    pending += chunk;
    const lines = pending.split(/\r?\n/);
    pending = lines.pop();
    for (const line of lines) {
      if (line.startsWith('Watching Sepolia')) markWatching();
      const tx = line.match(/^(publish|commit|swap|settle) confirmed (0x[0-9a-f]{64})$/);
      const lpEvent = line.match(/^LP prepared for commitment (0x[0-9a-f]{64}) (0x[0-9a-f]{64})$/);
      if (tx) process.send?.({ stage: tx[1], hash: tx[2] });
      if (lpEvent) process.send?.({ stage: 'lp', commitment: lpEvent[1], hash: lpEvent[2] });
    }
  });
  return new Promise((resolve,reject)=>{
    child.once('error',reject);
    child.once('exit',code=>code===0 ? resolve() : reject(Error(`${file} exited ${code}`)));
  });
}
try {
  const lpRun = launch('scripts/run-lp-sepolia.mjs',[lpPath,'--broadcast']);
  await Promise.race([watching,lpRun.then(() => { throw Error('LP exited before watching.'); })]);
  await Promise.all([lpRun,launch('scripts/run-agent-sepolia.mjs',[agentPath,input,minimum,'--broadcast'])]);
} finally {
  for(const child of children) if(child.exitCode===null) child.kill();
}
const log=logs.join('');
const hashes=Object.fromEntries(['publish','commit','settle'].map(stage=>
  [stage,log.match(new RegExp(`${stage} confirmed (0x[0-9a-f]{64})`))?.[1]]));
hashes.lp=log.match(/LP prepared for commitment 0x[0-9a-f]{64} (0x[0-9a-f]{64})/)?.[1];
if(Object.values(hashes).some(value=>!value)) throw Error('Missing rehearsal receipts');
hashes.swap=log.match(/swap confirmed (0x[0-9a-f]{64})/)?.[1];
if (!hashes.swap && !log.includes('swap skipped:')) throw Error('Missing swap receipt');
const receipts=join(dir,'receipts.json');
await writeFile(receipts,JSON.stringify({name,resolver,book:book.address,router:router.address,poolManager:manager,
  usd:usd.address,weth:weth.address,lpContract:lp.address,forkMiss:!hashes.swap,...hashes},null,2));
await new Promise((resolve,reject)=>{
  const child=spawn(process.execPath,['scripts/export-replay.mjs',receipts,join(dir,'replay.json')],
    {env:{...process.env,SEPOLIA_RPC_URL:rpc},stdio:'inherit',windowsHide:true});
  child.once('error',reject);
  child.once('exit',code=>code===0?resolve():reject(Error('Rehearsal receipts did not verify')));
});
if (process.send) {
  process.send({ replay:JSON.parse(await readFile(join(dir,'replay.json'),'utf8')) });
  process.off('disconnect', stopChildren);
  process.disconnect();
} else {
  console.log('Fork rehearsal evidence:',receipts);
}
