// Verifies the live Sepolia contracts on Etherscan, so judges can read the source behind every address.
//   node --env-file=.env scripts/verify-etherscan.mjs            (needs ETHERSCAN_API_KEY; sends no transactions)
// Addresses come from deployments/sepolia-live.json. src/ and foundry.toml are unchanged since that deployment, so
// the local build matches the deployed bytecode. Constructor arguments are read from each creation transaction,
// except the hook's (it was deployed through the CREATE2 factory), which are passed explicitly.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { encodeAbiParameters, parseAbiParameters } from 'viem';

const key = process.env.ETHERSCAN_API_KEY;
if (!key) throw Error('Set ETHERSCAN_API_KEY in .env first.');
const d = JSON.parse(readFileSync('deployments/sepolia-live.json', 'utf8'));
const RPC = process.env.SEPOLIA_RPC_URL || 'https://sepolia.gateway.tenderly.co';
const arch = process.arch === 'x64' ? 'amd64' : process.arch;
const forge = fileURLToPath(new URL(`../node_modules/@foundry-rs/forge-${process.platform}-${arch}/bin/forge${process.platform === 'win32' ? '.exe' : ''}`, import.meta.url));

const lib = (name, address) => ['--libraries', `src/${name}.sol:${name}:${address}`];
const targets = [
  { name: 'OathBookLogic', address: d.bookLogic },
  { name: 'OathHookLogic', address: d.hookLogic },
  { name: 'OathFleetLogic', address: d.fleetLogic },
  { name: 'OathBook', address: d.book, extra: lib('OathBookLogic', d.bookLogic), fromCreation: true },
  { name: 'OathHook', address: d.hook, extra: lib('OathHookLogic', d.hookLogic),
    args: encodeAbiParameters(parseAbiParameters('address,address,address'), [d.poolManager, d.book, d.router]) },
  { name: 'OathScore', address: d.score },
  { name: 'OathScoreSync', address: d.sync },
  { name: 'OathFleet', address: d.fleet, extra: lib('OathFleetLogic', d.fleetLogic), fromCreation: true },
  { name: 'ChainlinkReferenceFeed', address: d.feed },
  { name: 'OathRouter', address: d.router },
  { name: 'ReactiveLiquidity', address: d.lp },
  { name: 'FaucetToken', address: d.usd, label: 'oUSD' },
  { name: 'FaucetToken', address: d.weth, label: 'oWETH' },
];
// Contracts that link a library: forge's --guess-constructor-args compares unlinked bytecode and fails, so the
// arguments are cut from the creation transaction (linked and unlinked bytecode have the same length).
async function creationArgs(name, address) {
  const found = await (await fetch(`https://api.etherscan.io/v2/api?chainid=11155111&module=contract&action=getcontractcreation&contractaddresses=${address}&apikey=${key}`)).json();
  const hash = found.result?.[0]?.txHash;
  if (!hash) throw Error(`no creation transaction for ${name}`);
  const tx = await (await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getTransactionByHash', params: [hash] }) })).json();
  const code = JSON.parse(readFileSync(`out/${name}.sol/${name}.json`, 'utf8')).bytecode.object.replace(/^0x/, '');
  const input = tx.result.input.replace(/^0x/, '');
  if (input.slice(0, 200) !== code.slice(0, 200)) throw Error(`${name}: the creation code does not start with the local bytecode`);
  return `0x${input.slice(code.length)}`;
}
const only = process.argv.slice(2).filter(arg => !arg.startsWith('-'));
const results = [];
for (const t of targets.filter(t => !only.length || only.includes(t.name))) {
  if (t.fromCreation) t.args = await creationArgs(t.name, t.address);
  const label = t.label ? `${t.name} (${t.label})` : t.name;
  const argv = ['verify-contract', t.address, t.name, '--chain', 'sepolia', '--watch', '--rpc-url', RPC,
    ...(t.args ? ['--constructor-args', t.args] : ['--guess-constructor-args']), ...(t.extra ?? [])];
  console.log(`\n== ${label} ${t.address}`);
  // The key goes in through the environment, never on the command line or in the log.
  const run = spawnSync(forge, argv, { encoding: 'utf8', env: { ...process.env, ETHERSCAN_API_KEY: key } });
  const out = `${run.stdout ?? ''}${run.stderr ?? ''}`.split(key).join('[key]');
  const already = /already verified/i.test(out);
  const ok = run.status === 0 && (/Pass - Verified|successfully verified|Contract successfully verified/i.test(out) || already);
  console.log(out.trim().split('\n').slice(-6).join('\n'));
  results.push({ contract: label, address: t.address, verified: ok || already, url: `https://sepolia.etherscan.io/address/${t.address}#code` });
}
writeFileSync('deployments/etherscan-verification.json', `${JSON.stringify({ checkedAt: new Date().toISOString(), results }, null, 2)}\n`);
console.log('\n' + results.map(r => `${r.verified ? 'verified' : 'FAILED  '}  ${r.contract.padEnd(30)} ${r.url}`).join('\n'));
process.exitCode = results.every(r => r.verified) ? 0 : 1;
