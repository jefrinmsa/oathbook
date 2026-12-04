import { readFile, writeFile } from 'node:fs/promises';
import { createPublicClient, encodeAbiParameters, getAddress, http, isAddressEqual, keccak256, parseAbi,
  parseAbiParameters } from 'viem';
import { sepolia } from 'viem/chains';

const [input] = process.argv.slice(2);
if (!input) throw new Error('Usage: node scripts/prepare-p5-operators.mjs <deployment-state.json>');
const state = JSON.parse(await readFile(input,'utf8'));
const [usd,weth,book,router,hook,lp,lpOwner,feed] = ['usd','weth','book','router','hook','lp','lpOwner','feed']
  .map(key => getAddress(state[key] ?? ''));
const manager = '0xE03A1074c86CFeDd5C142C4F04F1a1536e203543';
const agent = '0x598Cf78919B91D8A9A67E67206AC430769190EE9';
const name = 'oathbook-agents.eth';
const client = createPublicClient({ chain:sepolia,
  transport:http(process.env.SEPOLIA_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com') });
if (await client.getChainId() !== sepolia.id) throw new Error('Expected Ethereum Sepolia.');
const abi = parseAbi([
  'function owner() view returns(address)', 'function manager() view returns(address)',
  'function hook() view returns(address)', 'function router() view returns(address)',
  'function book() view returns(address)', 'function bondToken() view returns(address)',
  'function referenceFeed() view returns(address)', 'function liquidity() view returns(uint128)',
  'function getLiquidity(bytes32) view returns(uint128)',
  'function balanceOf(address) view returns(uint256)',
  'function bondAmount() view returns(uint128)',
]);
const read = (address,functionName,args) => client.readContract({address,abi,functionName,args});
const [token0,token1] = BigInt(usd)<BigInt(weth) ? [usd,weth] : [weth,usd];
if (isAddressEqual(usd,weth)) throw new Error('The two assets must differ.');
const poolId = keccak256(encodeAbiParameters(parseAbiParameters('address,address,uint24,int24,address'),
  [token0,token1,0x800000,60,hook]));
const checks = [
  [book,'hook',hook], [book,'bondToken',usd], [book,'referenceFeed',feed],
  [router,'manager',manager], [hook,'manager',manager], [hook,'book',book], [hook,'router',router],
  [lp,'manager',manager], [lp,'book',book], [lp,'owner',lpOwner],
];
await Promise.all(checks.map(async ([address,fn,expected])=>{
  if (!isAddressEqual(await read(address,fn),expected)) throw new Error(`Deployment mismatch: ${address} ${fn}`);
}));
const [position,activeLiquidity,resolved,agentEth,lpEth,agentUsd,bond] = await Promise.all([
  read(lp,'liquidity'),
  read('0xe1dd9c3fa50edb962e442f60dfbc432e24537e4c','getLiquidity',[poolId]),
  client.getEnsAddress({name,universalResolverAddress:'0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe'}),
  client.getBalance({address:agent}), client.getBalance({address:lpOwner}),
  read(usd,'balanceOf',[agent]),
  read(book,'bondAmount'),
]);
if (!position || activeLiquidity < position || !resolved || !isAddressEqual(resolved,agent) ||
    agentEth < 10n**16n || lpEth === 0n) throw new Error('Check the seeded pool, ENS address, and operator funding.');
if (agentUsd < 10n * 10n**18n + bond) throw new Error('The treasury agent needs enough test USD for the demo swap and bond.');
const policy = JSON.parse(await readFile(new URL('./sepolia-policy.example.json',import.meta.url),'utf8'));
const outputs = [
  ['agent-p5.local.json',{...policy,name,agent,poolId,addresses:{usd,weth,book,router,hook}}],
  ['lp-p5.local.json',{name,lp,book,poolId,liquidity:'2000',maxGas:'1600000',maxFeeGwei:'2'}],
];
for (const [path, data] of outputs) {
  await writeFile(path,JSON.stringify(data,null,2)+'\n',{flag:'wx'});
  console.log('Created',path);
}
console.log('Verified pool',poolId);
