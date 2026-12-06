import { fork, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as createSocket } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createPublicClient, decodeAbiParameters, http, parseAbiParameters, parseUnits } from 'viem';
import { sepolia } from 'viem/chains';
import { judgeLive } from './judge-live.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const arch = process.arch === 'x64' ? 'amd64' : process.arch;
const binary = process.env.OATHBOOK_ANVIL || fileURLToPath(new URL(
  `../node_modules/@foundry-rs/anvil-${process.platform}-${arch}/bin/anvil${process.platform === 'win32' ? '.exe' : ''}`, import.meta.url));
const upstream = process.env.SEPOLIA_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com';
const limit = Number(process.env.OATHBOOK_RUN_TIMEOUT_MS || 180000);
const runs = new Map();
const publicAssets = new Map([
  // The container runs the fork demo behind /api, so its home is the evidence page with the demo trade button.
  ['/', ['evidence.html','text/html']], ['/evidence.html', ['evidence.html','text/html']], ['/style.css',['style.css','text/css']], ['/theme.css',['theme.css','text/css']], ['/favicon.svg',['favicon.svg','image/svg+xml']],
  ['/results.js',['results.js','text/javascript']], ['/benefits.js',['benefits.js','text/javascript']], ['/rpc.js',['rpc.js','text/javascript']], ['/results.json',['results.json','application/json']],
  ['/drill-v3.json',['drill-v3.json','application/json']],
  ['/replay.js',['replay.js','text/javascript']], ['/replay.json',['replay.json','application/json']],
  ['/judge-live.js',['judge-live.js','text/javascript']],
  ['/drill.js',['drill.js','text/javascript']], ['/drill.json',['drill.json','application/json']],
  ['/try.html',['try.html','text/html']], ['/try.js',['try.js','text/javascript']], ['/live.json',['live.json','application/json']],
]);

async function freePort() {
  const socket = createSocket();
  await new Promise((resolve,reject) => socket.once('error',reject).listen(0,'127.0.0.1',resolve));
  const { port } = socket.address();
  await new Promise((resolve,reject) => socket.close(error => error ? reject(error) : resolve()));
  return port;
}

async function execute(run, input, minimum) {
  let anvil;
  let worker;
  let stopped = false;
  let reason;
  const deadline = setTimeout(() => {
    stopped = true;
    reason = 'The fork run exceeded its time limit.';
    if (worker?.connected) worker.disconnect();
    anvil?.kill();
  },limit);
  try {
    const port = await freePort();
    if (stopped) throw Error(reason);
    const rpc = `http://127.0.0.1:${port}`;
    anvil = spawn(binary,['--fork-url',upstream,'--chain-id','11155111','--host','127.0.0.1','--port',String(port),'--silent'],
      {cwd:root,stdio:'ignore',windowsHide:true});
    anvil.once('error',error => { reason = error.message; });
    const client = createPublicClient({ chain:sepolia, transport:http(rpc,{retryCount:0,timeout:2000}) });
    for (;;) {
      if (stopped || reason || anvil.exitCode !== null) throw Error(reason || 'Anvil exited during startup.');
      try { await client.request({method:'anvil_nodeInfo'}); break; } catch { await delay(250); }
    }
    worker = fork(new URL('./rehearse-prototype-5.mjs',import.meta.url),[input,minimum],{
      cwd:root, env:{PATH:process.env.PATH, SystemRoot:process.env.SystemRoot,
        TEMP:process.env.TEMP,TMP:process.env.TMP,OATHBOOK_REHEARSAL_RPC:rpc},
      stdio:['ignore','ignore','pipe','ipc'],windowsHide:true,
    });
    let stderr = '';
    let updates = Promise.resolve();
    let replay;
    worker.stderr.setEncoding('utf8');
    worker.stderr.on('data',chunk => { stderr = (stderr + chunk).slice(-2000); });
    worker.on('message',message => {
      if (message.replay) { replay = message.replay; return; }
      updates = updates.then(async () => {
        const receipt = await client.getTransactionReceipt({hash:message.hash});
        if (receipt.status !== 'success') throw Error('Unsuccessful fork receipt.');
        const {timestamp} = await client.getBlock({blockHash:receipt.blockHash});
        if (message.stage === 'publish') {
          const value = await client.getEnsText({name:'oathbook-agents.eth',key:'oath.plan',
            universalResolverAddress:'0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe'});
          const [plan] = decodeAbiParameters(parseAbiParameters('(address trader,bytes32 poolId,bool zeroForOne,uint128 input,uint128 minOutput,uint64 opensAt,uint64 closesAt,uint256 nonce)'),value);
          run.window = {opensAt:Number(plan.opensAt),closesAt:Number(plan.closesAt)};
        }
        run.events.push({step:message.stage,hash:message.hash,commitment:message.commitment,
          block:Number(receipt.blockNumber),timestamp:Number(timestamp)});
      });
      void updates.catch(() => {});
    });
    const code = await new Promise((resolve,reject) => {
      worker.once('error',reject);
      worker.once('close',resolve);
    });
    await updates;
    if (stopped || code !== 0 || !replay) throw Error(reason || stderr.trim() || 'Fork trade did not finish.');
    if (parseUnits(replay.input,18) !== parseUnits(input,18) || parseUnits(replay.minimum,18) !== parseUnits(minimum,18)) {
      throw Error('The verified trade differs from the requested terms.');
    }
    run.replay = replay;
    run.status = 'complete';
  } catch (error) {
    console.error('Fork demo:',error.message);
    run.status = 'failed';
    run.error = stopped ? reason : 'The fork could not complete this trade. Check the last confirmed step.';
  } finally {
    clearTimeout(deadline);
    if (worker?.connected) worker.disconnect();
    anvil?.kill();
    setTimeout(() => runs.delete(run.id),600000).unref();
  }
}

const server = createServer(async (request,response) => {
  const json = (code,data) => {
    response.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'});
    response.end(JSON.stringify(data));
  };
  try {
    const url = new URL(request.url,'http://localhost');
    const path = url.pathname;
    // Lets the evidence page know the fork demo server is here (the public static site has none).
    if (request.method === 'GET' && path === '/api/ping') return json(200, { ok: true });
    if (request.method==='GET' && path==='/api/live-judge') {
      try {
        return json(200,await judgeLive(url.searchParams));
      } catch (error) {
        return json(400,{error:error.shortMessage || error.message});
      }
    }
    if (request.method === 'GET' && publicAssets.has(path)) {
      const [file,type] = publicAssets.get(path);
      const content = await readFile(new URL(`../dashboard/dist/${file}`,import.meta.url));
      response.writeHead(200,{'Content-Type':`${type}; charset=utf-8`});
      return response.end(content);
    }
    if (request.method === 'GET' && path.startsWith('/api/runs/')) {
      const run = runs.get(path.slice('/api/runs/'.length));
      return run ? json(200,run) : json(404,{error:'This fork session is unavailable.'});
    }
    if (request.method !== 'POST' || path !== '/api/runs') return json(404,{error:'Not found.'});
    if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] || '')) {
      return json(415,{error:'Expected JSON trade terms.'});
    }
    let body = '';
    for await (const chunk of request) {
      body += chunk;
      if (body.length > 1024) return json(413,{error:'Trade request is too large.'});
    }
    const {input,minimum} = JSON.parse(body) ?? {};
    const decimal = value => typeof value === 'string' && /^\d{1,2}(?:\.\d{1,6})?$/.test(value);
    if (!decimal(input) || !decimal(minimum) || Number(input) <= 0 || Number(input) > 10 ||
        Number(minimum) <= 0 || Number(minimum) > 20 || parseUnits(minimum,18)*10n < parseUnits(input,18)*9n) {
      return json(400,{error:'Enter up to 10 test USD and a minimum from 90% of the spend amount to 20 test WETH.'});
    }
    if ([...runs.values()].filter(run => run.status === 'running').length >= 2) {
      return json(429,{error:'Both fork slots are busy. Try again shortly.'});
    }
    const run = {id:randomUUID(),status:'running',input,minimum,events:[]};
    runs.set(run.id,run);
    void execute(run,input,minimum);
    return json(202,run);
  } catch (error) {
    if (error instanceof SyntaxError) return json(400,{error:'Invalid trade request.'});
    console.error(error.message);
    return json(500,{error:'The demo service is unavailable.'});
  }
});
server.listen(Number(process.env.PORT || 4186),process.env.OATHBOOK_LISTEN_HOST || '127.0.0.1',() =>
  console.log('Judge dashboard listening on',server.address().port));
