import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { concatHex, createPublicClient, encodeAbiParameters, encodeDeployData, encodeFunctionData, http,
  getAddress, keccak256, parseAbi, parseAbiParameters, toHex } from 'viem';
import { prepareTrade } from './trade-steps.mjs';
import { linkedBytecode } from './link.mjs';
import { namehash, packetToBytes } from 'viem/ens';
import { sepolia } from 'viem/chains';

const manager = '0xE03A1074c86CFeDd5C142C4F04F1a1536e203543';
const owner = '0x571d2B2d3568B9D25c629c0C223a15fEC31b9756';
const agent = '0x598Cf78919B91D8A9A67E67206AC430769190EE9';
const rehearsalTrader = '0x7a7054498711e0E821C7DD8382F558Ea25671f81';
const judgeName = 'judge.oathbook-agents.eth';
const liveBook = '0x1010253fC9D4496BE4327cf386353806294092B5';
const judgeDeployment = {
  book:liveBook,usd:'0x21e7ab57c431bb307240a1c98ad00c1b2e3f2748',weth:'0x4bd32f03171c7f8abcb3465ee1cc63f696694f56',
  hook:'0x4C973072aE6048e17a2B747fEe8eb45669C140c0',router:'0x5b1b14a756854764ba408b6a74db4cccd1c1f232',
};
const port = Number(process.env.OATHBOOK_SETUP_PORT || 4179);
const name = 'oathbook-agents.eth';
const client = createPublicClient({ chain: sepolia, transport: http(process.env.SEPOLIA_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com') });
const readArtifact = async (name) => JSON.parse(await readFile(new URL(`../out/${name}.sol/${name}.json`, import.meta.url)));
const [bookArtifact, routerArtifact, factoryArtifact, hookArtifact, tokenArtifact] = await Promise.all([
  readArtifact('OathBook'), readArtifact('OathRouter'), readArtifact('OathHookFactory'), readArtifact('OathHook'),
  JSON.parse(await readFile(new URL('../out/PrototypeOneSetup.sol/PrototypeToken.json', import.meta.url), 'utf8')),
]);
const [feedArtifact, lpArtifact] = await Promise.all(['ScriptedReferenceFeed','ReactiveLiquidity'].map(readArtifact));
const html = await readFile(new URL('./sepolia-wallet.html', import.meta.url), 'utf8');

const liquidityRouter = '0x0C478023803a644c94c4CE1C1e7b9A087e411B0A';
const erc20 = parseAbi(['function approve(address spender,uint256 value) returns (bool)','function transfer(address to,uint256 amount) returns (bool)',
  'function allowance(address holder,address spender) view returns(uint256)']);
const poolAbi = parseAbi(['function initialize((address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks) key,uint160 sqrtPriceX96) returns (int24)']);
const liquidityAbi = parseAbi(['function modifyLiquidity((address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks) key,(int24 tickLower,int24 tickUpper,int256 liquidityDelta,bytes32 salt) params,bytes hookData) returns (int256)']);
const judgeResolverAbi = parseAbi([
  'function setAddress(bytes name,uint256 coinType,bytes value)',
  'function setText(bytes name,string key,string value)',
  'function grantSetterRoles(bytes setter,address account)',
]);

const tradeStages = new Set(['publish', 'approveBond', 'commit', 'approveSwap', 'swap', 'settle']);

async function prepare(stage, addresses) {
  if (await client.getChainId() !== sepolia.id) throw new Error('RPC is not Ethereum Sepolia.');
  const judgeStage = { judgePublish:'publish',judgeApproveBond:'approveBond',verifyJudgeBond:'commit' }[stage];
  if (judgeStage) {
    const [node] = await client.readContract({address:liveBook,abi:bookArtifact.abi,
      functionName:'traderName',args:[rehearsalTrader]});
    if (node !== namehash(judgeName)) throw new Error('Register the judge ENS name first.');
    if (stage === 'verifyJudgeBond') {
      const [allowance,bond] = await Promise.all([
        client.readContract({address:judgeDeployment.usd,abi:erc20,functionName:'allowance',args:[rehearsalTrader,liveBook]}),
        client.readContract({address:liveBook,abi:bookArtifact.abi,functionName:'bondAmount'}),
      ]);
      if (allowance < bond) throw new Error('Confirm the judge’s test USD approval for the bond book before simulating.');
    }
    const {publishedRecord, ...transaction} = await prepareTrade(judgeStage, judgeDeployment, {
      client,agent:rehearsalTrader,name:judgeName,bookArtifact,routerArtifact,
      planPublisher:getAddress(addresses.judgePublisher),input:10n**19n,minOutput:9n*10n**18n,
    });
    if (stage === 'verifyJudgeBond') return {verified:true,tradeWindow:transaction.tradeWindow};
    return transaction;
  }
  if (tradeStages.has(stage)) {
    const { publishedRecord, ...transaction } = await prepareTrade(stage, addresses, {
      client, agent, name, bookArtifact, routerArtifact, input: 10n ** 19n, minOutput: 9n * 10n ** 18n,
    });
    return transaction;
  }
  const deploy = (artifact, args, libraries = {}) => ({ data: encodeDeployData({ abi: artifact.abi,
    bytecode: linkedBytecode(artifact, libraries), args }) });
  const write = (to, abi, functionName, args) => ({ to, data: encodeFunctionData({ abi, functionName, args }) });
  const get = (key) => getAddress(addresses[key] ?? '');
  let tx;
  let from = owner;
  let predictedHook;
  switch (stage) {
    case 'setJudgeAddress':
    case 'judgePublisher':
    case 'grantJudgePublisher':
    case 'registerJudge': {
      const resolver = await client.readContract({address:liveBook,abi:bookArtifact.abi,functionName:'resolver'});
      const dns = toHex(packetToBytes(judgeName));
      if (stage === 'setJudgeAddress') {
        tx = write(resolver,judgeResolverAbi,'setAddress',[dns,60n,rehearsalTrader]);
      } else if (stage === 'judgePublisher') {
        tx = deploy(await readArtifact('JudgePlanPublisher'),[resolver,rehearsalTrader,dns]);
      } else if (stage === 'grantJudgePublisher') {
        const publisher=get('judgePublisher');
        const artifact=await readArtifact('JudgePlanPublisher');
        const read = functionName => client.readContract({address:publisher,abi:artifact.abi,functionName});
        const [target,trader,publisherName,bytecode]=await Promise.all([
          read('resolver'),read('judge'),read('dnsName'),client.getCode({address:publisher}),
        ]);
        const deployed=artifact.deployedBytecode.object;
        const normalize=(code)=> {
          const positions=Object.values(artifact.deployedBytecode.immutableReferences || {}).flat();
          let body=code.slice(2).toLowerCase();
          for (const {start,length} of positions) {
            body=body.slice(0,start*2)+'0'.repeat(length*2)+body.slice((start+length)*2);
          }
          return body;
        };
        if (!bytecode || normalize(bytecode)!==normalize(deployed) ||
            getAddress(target)!==getAddress(resolver) || getAddress(trader)!==getAddress(rehearsalTrader) || publisherName!==dns) {
          throw new Error('Publisher must match the reviewed contract and judge wallet.');
        }
        const setter=encodeFunctionData({abi:judgeResolverAbi,functionName:'setText',args:[dns,'oath.plan','']});
        tx = write(resolver,judgeResolverAbi,'grantSetterRoles',[setter,publisher]);
      } else {
        tx = write(liveBook,bookArtifact.abi,'registerTrader',[rehearsalTrader,namehash(judgeName),dns]);
      }
      break;
    }
    case 'registerFastJudge': {
      const book=get('book');
      const notice=await client.readContract({address:book,abi:bookArtifact.abi,functionName:'minimumNotice'});
      if (notice!==120n) throw new Error('Expected the two-minute judge bond book.');
      tx=write(book,bookArtifact.abi,'registerTrader',[rehearsalTrader,namehash(judgeName),toHex(packetToBytes(judgeName))]);
      break;
    }
    case 'usd': tx = deploy(tokenArtifact, ['OathTestUSD', agent]); break;
    case 'weth': tx = deploy(tokenArtifact, ['OathTestWETH', agent]); break;
    case 'bookLogic': tx = deploy(await readArtifact('OathBookLogic'), []); break;
    case 'book':
    case 'fastJudgeBook': {
      const resolver = await client.getEnsResolver({ name, universalResolverAddress: '0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe' });
      tx = deploy(bookArtifact, [get('usd'), 10n ** 18n, stage==='fastJudgeBook' || addresses.notice==='120' ? 120n : 3600n,
        resolver, namehash(name), toHex(packetToBytes(name))], { OathBookLogic: get('bookLogic') });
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
    case 'feed': tx = deploy(feedArtifact, [owner]); break;
    // v2 profile: score contract, pool registration, reference price and the score's ENS records.
    case 'score':
      tx = deploy(await readArtifact('OathScore'), [get('book'), {
        t1Kept: 3, t2Kept: 10, t1Value: 5n * 10n ** 18n, t2Value: 50n * 10n ** 18n, maxMarkoutBps: 30,
        markoutDelay: 600n, markoutGrace: 900n, baseCap: 50n * 10n ** 18n,
      }]);
      break;
    case 'configureScore': tx = write(get('book'), bookArtifact.abi, 'configureScore', [get('score')]); break;
    case 'registerPool':
    case 'referenceZeroForOne':
    case 'referenceOneForZero': {
      const [usd, weth] = [get('usd'), get('weth')];
      const [currency0, currency1] = BigInt(usd) < BigInt(weth) ? [usd, weth] : [weth, usd];
      const poolId = keccak256(encodeAbiParameters(parseAbiParameters('address,address,uint24,int24,address'),
        [currency0, currency1, 0x800000, 60, get('hook')]));
      if (stage === 'registerPool') {
        tx = write(get('book'), bookArtifact.abi, 'configurePool', [poolId, BigInt(currency0) === BigInt(usd)]);
      } else {
        // The pool starts at 1:1; check-in needs a reference no older than an hour.
        const { timestamp } = await client.getBlock();
        tx = write(get('feed'), feedArtifact.abi, 'publish', [poolId, stage === 'referenceZeroForOne', timestamp, 10n ** 18n]);
      }
      break;
    }
    case 'grantScoreRecord:oath.score':
    case 'grantScoreRecord:oath.tier':
    case 'grantScoreRecord:oath.markout': {
      const resolver = await client.getEnsResolver({ name, universalResolverAddress: '0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe' });
      const record = stage.split(':')[1];
      if (!['oath.score', 'oath.tier', 'oath.markout'].includes(record)) throw new Error('Unknown score record.');
      const setter = encodeFunctionData({ abi: judgeResolverAbi, functionName: 'setText', args: [toHex(packetToBytes(name)), record, ''] });
      tx = write(resolver, judgeResolverAbi, 'grantSetterRoles', [setter, get('score')]);
      break;
    }
    case 'configureSettlement':
      tx = write(get('book'), bookArtifact.abi, 'configureSettlement', [get('feed'), owner, 900]);
      break;
    case 'fundLpUsd':
    case 'fundLpWeth': tx = write(get(stage === 'fundLpUsd' ? 'usd' : 'weth'), erc20, 'transfer', [get('lp'), 50n * 10n ** 18n]); break;
    case 'fundJudge':
      tx = write(get('usd'), erc20, 'transfer', [rehearsalTrader, 12n * 10n ** 18n]);
      break;
    case 'seedLp':
      from = get('lpOwner');
      tx = write(get('lp'), lpArtifact.abi, 'seed', [1000n * 10n ** 18n]);
      break;
    case 'configure': tx = write(get('book'), bookArtifact.abi, 'configureHook', [get('hook')]); break;
    case 'approveUsd':
    case 'approveWeth': tx = write(get(stage === 'approveUsd' ? 'usd' : 'weth'), erc20, 'approve', [liquidityRouter, 100n * 10n ** 18n]); break;
    case 'pool':
    case 'liquidity':
    case 'lp': {
      const usd = get('usd');
      const weth = get('weth');
      if (usd === weth) throw new Error('Token addresses must differ.');
      const [currency0, currency1] = BigInt(usd) < BigInt(weth) ? [usd, weth] : [weth, usd];
      const key = { currency0, currency1, fee: 0x800000, tickSpacing: 60, hooks: get('hook') };
      if (stage === 'lp') {
        from = get('lpOwner');
        tx = deploy(lpArtifact, [manager, get('book'), key]);
        break;
      }
      tx = stage === 'pool'
        ? write(manager, poolAbi, 'initialize', [key, 1n << 96n])
        : write(liquidityRouter, liquidityAbi, 'modifyLiquidity', [key, { tickLower: -600, tickUpper: 600,
          liquidityDelta: 1000n * 10n ** 18n, salt: toHex(0, { size: 32 }) }, '0x']);
      break;
    }
    default: throw new Error('Unknown deployment step.');
  }
  const call = { account: from, ...tx };
  const gas = await client.estimateGas(call);
  // Sepolia caps a transaction at 2^24 gas (EIP-7825); leave headroom for the wallet's own margin.
  if (gas > 16_200_000n) throw new Error(`Estimated gas (${gas}) exceeds the safe limit for this deployment step.`);
  return { from, ...tx, gas: toHex(gas), predictedHook };
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://127.0.0.1');
    if (request.method !== 'GET' || request.headers.host !== `localhost:${port}`) {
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
server.listen(port, '127.0.0.1', () => console.log(`Open http://localhost:${port} in the browser that has MetaMask.`));
