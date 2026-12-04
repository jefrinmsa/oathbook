import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { concatHex, createPublicClient, decodeAbiParameters, encodeAbiParameters, encodeDeployData, encodeFunctionData, http,
  getAddress, keccak256, parseAbi, parseAbiParameters, toHex } from 'viem';
import { namehash, packetToBytes } from 'viem/ens';
import { sepolia } from 'viem/chains';

const manager = '0xE03A1074c86CFeDd5C142C4F04F1a1536e203543';
const owner = '0x571d2B2d3568B9D25c629c0C223a15fEC31b9756';
const agent = '0x598Cf78919B91D8A9A67E67206AC430769190EE9';
const name = 'oathbook-agents.eth';
const client = createPublicClient({ chain: sepolia, transport: http(process.env.SEPOLIA_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com') });
const readArtifact = async (name) => JSON.parse(await readFile(new URL(`../out/${name}.sol/${name}.json`, import.meta.url)));
const [bookArtifact, routerArtifact, factoryArtifact, hookArtifact, tokenArtifact] = await Promise.all([
  readArtifact('OathBook'), readArtifact('OathRouter'), readArtifact('OathHookFactory'), readArtifact('OathHook'),
  JSON.parse(await readFile(new URL('../out/PrototypeOneSetup.sol/PrototypeToken.json', import.meta.url), 'utf8')),
]);
const html = await readFile(new URL('./sepolia-wallet.html', import.meta.url), 'utf8');

const liquidityRouter = '0x0C478023803a644c94c4CE1C1e7b9A087e411B0A';
const erc20 = parseAbi(['function approve(address spender,uint256 value) returns (bool)']);
const poolAbi = parseAbi(['function initialize((address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks) key,uint160 sqrtPriceX96) returns (int24)']);
const liquidityAbi = parseAbi(['function modifyLiquidity((address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks) key,(int24 tickLower,int24 tickUpper,int256 liquidityDelta,bytes32 salt) params,bytes hookData) returns (int256)']);

const universalResolverAddress = '0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe';
const resolverAbi = parseAbi(['function setText(bytes name,string key,string value)']);
const planType = parseAbiParameters('(address trader,bytes32 poolId,bool zeroForOne,uint128 input,uint128 minOutput,uint64 opensAt,uint64 closesAt,uint256 nonce)');
const tradeStages = new Set(['publish', 'approveBond', 'commit', 'approveSwap', 'swap', 'settle']);

async function prepareTrade(stage, addresses) {
  const get = (key) => getAddress(addresses[key] ?? '');
  const usd = get('usd');
  const weth = get('weth');
  const book = get('book');
  const router = get('router');
  const hook = get('hook');
  const zeroForOne = BigInt(usd) < BigInt(weth);
  const [currency0, currency1] = zeroForOne ? [usd, weth] : [weth, usd];
  const key = { currency0, currency1, fee: 0x800000, tickSpacing: 60, hooks: hook };
  const poolId = keccak256(encodeAbiParameters(parseAbiParameters('address,address,uint24,int24,address'),
    [currency0, currency1, key.fee, key.tickSpacing, hook]));
  const block = await client.getBlock();
  const read = (functionName, args = []) => client.readContract({ address: book, abi: bookArtifact.abi, functionName, args });
  const [bond, notice, activeHook, bondToken, resolver, resolvedAgent] = await Promise.all([
    read('bondAmount'), read('minimumNotice'), read('hook'), read('bondToken'), read('resolver'),
    client.getEnsAddress({ name, universalResolverAddress }),
  ]);
  if (activeHook.toLowerCase() !== hook.toLowerCase() || !resolvedAgent || resolvedAgent.toLowerCase() !== agent.toLowerCase()) {
    throw new Error('The hook or resolved agent does not match this deployment.');
  }
  const write = (to, abi, functionName, args) => ({ to, data: encodeFunctionData({ abi, functionName, args }) });
  let plan;
  let tx;
  if (stage === 'publish') {
    const opensAt = block.timestamp + notice + 15n * 60n;
    plan = { trader: agent, poolId, zeroForOne, input: 10n * 10n ** 18n, minOutput: 9n * 10n ** 18n,
      opensAt, closesAt: opensAt + 30n * 60n, nonce: block.timestamp };
    const value = await read('publishedPlan', [plan]);
    tx = write(resolver, resolverAbi, 'setText', [toHex(packetToBytes(name)), 'oath.plan', value]);
  } else {
    const record = await client.getEnsText({ name, key: 'oath.plan', universalResolverAddress });
    if (!record) throw new Error('Publish the ENS plan first.');
    [plan] = decodeAbiParameters(planType, record);
    if (plan.trader.toLowerCase() !== agent.toLowerCase() || plan.poolId !== poolId || plan.zeroForOne !== zeroForOne ||
        await read('publishedPlan', [plan]) !== record) {
      throw new Error('ENS contains a plan for a different agent or pool.');
    }
    if (stage === 'approveBond') tx = write(bondToken, erc20, 'approve', [book, bond]);
    if (stage === 'commit') {
      if (plan.opensAt < block.timestamp + notice) throw new Error('The commitment deadline passed. Republish the plan before committing.');
      tx = write(book, bookArtifact.abi, 'commit', [plan]);
    }
    if (stage === 'approveSwap') tx = write(usd, erc20, 'approve', [router, plan.input]);
    if (stage === 'swap') {
      if (block.timestamp < plan.opensAt) throw new Error(`The window opens at ${new Date(Number(plan.opensAt) * 1000).toISOString()}.`);
      if (block.timestamp >= plan.closesAt) throw new Error('The swap window has closed.');
      const limit = zeroForOne ? 4295128740n : 1461446703485210103287273052203988822378723970341n;
      tx = write(router, routerArtifact.abi, 'swapCommitted', [key, plan, limit]);
    }
    if (stage === 'settle') {
      if (block.timestamp < plan.closesAt) throw new Error(`Settlement opens at ${new Date(Number(plan.closesAt) * 1000).toISOString()}.`);
      tx = write(book, bookArtifact.abi, 'settle', [plan]);
    }
  }
  const gas = await client.estimateGas({ account: agent, ...tx });
  return { from: agent, ...tx, gas: toHex(gas), tradeWindow: {
    opensAt: new Date(Number(plan.opensAt) * 1000).toISOString(),
    closesAt: new Date(Number(plan.closesAt) * 1000).toISOString(),
  } };
}

async function prepare(stage, addresses) {
  if (await client.getChainId() !== sepolia.id) throw new Error('RPC is not Ethereum Sepolia.');
  if (tradeStages.has(stage)) return prepareTrade(stage, addresses);
  const deploy = (artifact, args) => ({ data: encodeDeployData({ abi: artifact.abi, bytecode: artifact.bytecode.object, args }) });
  const write = (to, abi, functionName, args) => ({ to, data: encodeFunctionData({ abi, functionName, args }) });
  const get = (key) => getAddress(addresses[key] ?? '');
  let tx;
  let predictedHook;
  switch (stage) {
    case 'usd': tx = deploy(tokenArtifact, ['OathTestUSD', agent]); break;
    case 'weth': tx = deploy(tokenArtifact, ['OathTestWETH', agent]); break;
    case 'book': {
      const resolver = await client.getEnsResolver({ name, universalResolverAddress: '0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe' });
      tx = deploy(bookArtifact, [get('usd'), 10n ** 18n, 3600n, resolver, namehash(name), toHex(packetToBytes(name))]);
      break;
    }
    case 'router': tx = deploy(routerArtifact, [manager]); break;
    case 'factory': tx = deploy(factoryArtifact, []); break;
    case 'hook': {
      const [factory, book, router] = ['factory', 'book', 'router'].map(get);
      const args = encodeAbiParameters(parseAbiParameters('address,address,address'), [manager, book, router]);
      const initHash = keccak256(concatHex([hookArtifact.bytecode.object, args]));
      for (let i = 0; i < 200_000; i++) {
        const salt = toHex(i, { size: 32 });
        const digest = keccak256(concatHex(['0xff', factory, salt, initHash]));
        const hook = getAddress(`0x${digest.slice(-40)}`);
        if ((BigInt(hook) & 0x3fffn) !== 0xc0n) continue;
        predictedHook = hook;
        tx = write(factory, factoryArtifact.abi, 'deploy', [salt, manager, book, router]);
        break;
      }
      if (!tx) throw new Error('No valid hook address found.');
      break;
    }
    case 'configure': tx = write(get('book'), bookArtifact.abi, 'configureHook', [get('hook')]); break;
    case 'approveUsd':
    case 'approveWeth': tx = write(get(stage === 'approveUsd' ? 'usd' : 'weth'), erc20, 'approve', [liquidityRouter, 100n * 10n ** 18n]); break;
    case 'pool':
    case 'liquidity': {
      const usd = get('usd');
      const weth = get('weth');
      if (usd === weth) throw new Error('Token addresses must differ.');
      const [currency0, currency1] = BigInt(usd) < BigInt(weth) ? [usd, weth] : [weth, usd];
      const key = { currency0, currency1, fee: 0x800000, tickSpacing: 60, hooks: get('hook') };
      tx = stage === 'pool'
        ? write(manager, poolAbi, 'initialize', [key, 1n << 96n])
        : write(liquidityRouter, liquidityAbi, 'modifyLiquidity', [key, { tickLower: -600, tickUpper: 600,
          liquidityDelta: 1000n * 10n ** 18n, salt: toHex(0, { size: 32 }) }, '0x']);
      break;
    }
    default: throw new Error('Unknown deployment step.');
  }
  const call = { account: owner, ...tx };
  const gas = await client.estimateGas(call);
  if (gas > 15_000_000n) throw new Error('Estimated gas exceeds the safe limit for this deployment step.');
  return { from: owner, ...tx, gas: toHex(gas), predictedHook };
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://127.0.0.1');
    if (request.method !== 'GET' || request.headers.host !== 'localhost:4179') {
      response.writeHead(403).end();
    } else if (url.pathname === '/') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html);
    } else if (url.pathname === '/prepare') {
      const tx = await prepare(url.searchParams.get('stage'), Object.fromEntries(url.searchParams));
      response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(tx));
    } else {
      response.writeHead(404).end();
    }
  } catch (error) {
    response.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: error.shortMessage || error.message }));
  }
});
server.listen(4179, '127.0.0.1', () => console.log('Open http://localhost:4179 in the browser that has MetaMask.'));
