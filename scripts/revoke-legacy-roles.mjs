// Revokes ENS resolver roles left over from earlier prototypes. The live ENSv2 resolver for oathbook-agents.eth has
// no per-name scoping, so any holder of the oath.plan role can write every name's plan, guests included; the old v2
// score contract can still write oath.score/oath.tier/oath.markout on the parent name. The live fleet (which only
// writes a subname's plan for its own agent) and the live score sync keep their roles; the owner keeps admin.
//   node scripts/revoke-legacy-roles.mjs --fork             rehearse on a loopback Anvil fork (impersonates the owner)
//   node --env-file=.env scripts/revoke-legacy-roles.mjs --live   real Sepolia, signed with OATHBOOK_OWNER_PRIVATE_KEY
// The holders are rebuilt from the resolver's EACRolesChanged events, so nothing is assumed: every remaining role of
// any other account is revoked, then each is checked with roles(). In fork mode the script also checks that the
// legacy holders can no longer write oath.plan and that the fleet still can.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { decodeFunctionResult, encodeFunctionData, getAddress, parseAbi, toHex } from 'viem';
import { packetToBytes } from 'viem/ens';
import { OWNER, connect, sendTx, signer } from './v3-common.mjs';

const mode = process.argv.includes('--live') ? 'live' : process.argv.includes('--fork') ? 'fork' : null;
if (!mode) throw Error('Usage: revoke-legacy-roles.mjs --fork | --live');
const ctx = await connect(mode);
const { client } = ctx;
const d = JSON.parse(readFileSync('deployments/sepolia-live.json', 'utf8'));
const RESOLVER = getAddress(d.resolver);
const resolverAbi = parseAbi([
  'event EACRolesChanged(uint256 indexed resource,address indexed account,uint256 oldRoleBitmap,uint256 newRoleBitmap)',
  'function roles(uint256 resource,address account) view returns (uint256)',
  'function revokeRoles(uint256 resource,uint256 roleBitmap,address account)',
  'function revokeRootRoles(uint256 roleBitmap,address account)',
  'function setText(bytes name,string key,string value)',
  'function resolve(bytes name,bytes data) view returns (bytes)',
  'function text(bytes32 node,string key) view returns (string)',
]);
const resolver = { address: RESOLVER, abi: resolverAbi };
const KEEP = new Map([[getAddress(d.owner), 'owner (admin)'], [getAddress(d.fleet), 'live fleet'], [getAddress(d.sync), 'live score sync']]);
const FIRST_BLOCK = 12_200_000n; // before the project's first resolver grant (Prototype 1, block 12266505)

const head = await client.getBlockNumber();
const logs = [];
for (let from = FIRST_BLOCK; from <= head; from += 5000n) {
  logs.push(...await client.getLogs({ address: RESOLVER, event: resolverAbi[0], fromBlock: from, toBlock: from + 4999n > head ? head : from + 4999n }));
}
const pairs = new Map();
for (const log of logs) pairs.set(`${log.args.resource}|${getAddress(log.args.account)}`, { resource: log.args.resource, account: getAddress(log.args.account) });
const toRevoke = [];
for (const { resource, account } of pairs.values()) {
  const bitmap = await client.readContract({ ...resolver, functionName: 'roles', args: [resource, account] });
  const label = `${account} on ${resource === 0n ? 'ROOT' : `resource 0x${resource.toString(16).slice(0, 12)}…`} roles 0x${bitmap.toString(16)}`;
  if (bitmap === 0n) continue;
  if (KEEP.has(account)) { console.log(`keep    ${KEEP.get(account)}: ${label}`); continue; }
  console.log(`revoke  ${label}`);
  toRevoke.push({ resource, account, bitmap });
}
if (!toRevoke.length) { console.log('Nothing left to revoke.'); process.exit(0); }

// Before: the legacy oath.plan holders can write a guest's plan (fork mode checks this by simulation).
const guestDns = toHex(packetToBytes('treasury.oathbook-agents.eth'));
const canWritePlan = async account => client.simulateContract({ ...resolver, functionName: 'setText', args: [guestDns, 'oath.plan', 'forged'], account })
  .then(() => true, () => false);
const legacyPlanWriters = [...new Set(toRevoke.map(r => r.account))];
const before = mode === 'fork' ? await Promise.all(legacyPlanWriters.map(canWritePlan)) : [];

const owner = await signer(ctx, { keyName: 'OATHBOOK_OWNER_PRIVATE_KEY', address: OWNER });
const receipts = [];
for (const { resource, account, bitmap } of toRevoke) {
  const receipt = resource === 0n
    ? await sendTx(ctx, owner, resolver, 'revokeRootRoles', [bitmap, account])
    : await sendTx(ctx, owner, resolver, 'revokeRoles', [resource, bitmap, account]);
  const after = await client.readContract({ ...resolver, functionName: 'roles', args: [resource, account] });
  assert.equal(after, 0n, `${account} still holds roles 0x${after.toString(16)} on ${resource}`);
  console.log(`revoked ${account} on ${resource === 0n ? 'ROOT' : `0x${resource.toString(16).slice(0, 12)}…`}: ${receipt.transactionHash}`);
  receipts.push({ account, resource: `0x${resource.toString(16)}`, revokedRoles: `0x${bitmap.toString(16)}`, tx: receipt.transactionHash });
}
// The roles that must stay.
for (const [account, label] of KEEP) {
  const kept = [...pairs.values()].filter(p => p.account === account);
  for (const { resource } of kept) {
    const bitmap = await client.readContract({ ...resolver, functionName: 'roles', args: [resource, account] });
    if (label !== 'owner (admin)') assert.ok(bitmap > 0n, `${label} lost its roles on ${resource}`);
  }
}
if (mode === 'fork') {
  const after = await Promise.all(legacyPlanWriters.map(canWritePlan));
  legacyPlanWriters.forEach((account, i) => console.log(`${account}: could write a plan before ${before[i]}, after ${after[i]}`));
  assert.ok(after.every(can => !can), 'no legacy holder may write oath.plan after the revocation');
  // The fleet still writes plans: a fresh wallet joins as a guest and publishes through it.
  const fleetAbi = parseAbi(['function join(string label) returns (bytes32)', 'function publishPlan(bytes32 node,string plan)']);
  const guest = getAddress('0x00000000000000000000000000000000000c0ffe');
  await client.request({ method: 'anvil_impersonateAccount', params: [guest] });
  await client.request({ method: 'anvil_setBalance', params: [guest, '0x56BC75E2D63100000'] });
  const guestW = await signer(ctx, { address: guest });
  const joined = await sendTx(ctx, guestW, { address: d.fleet, abi: fleetAbi }, 'join', ['guest-c0ffee']);
  const SPAWNED = '0x58800310165552e3436985a8fc65e69c90e98035846cff261ee8f4d64945311b';
  const node = joined.logs.find(log => getAddress(log.address) === getAddress(d.fleet) && log.topics[0] === SPAWNED).topics[1];
  await sendTx(ctx, guestW, { address: d.fleet, abi: fleetAbi }, 'publishPlan', [node, 'plan after revocation']);
  // This ENSv2 resolver answers reads through resolve(name, data), as the live page does.
  const raw = await client.readContract({ ...resolver, functionName: 'resolve',
    args: [toHex(packetToBytes('guest-c0ffee.oathbook-agents.eth')), encodeFunctionData({ abi: resolverAbi, functionName: 'text', args: [node, 'oath.plan'] })] });
  const written = decodeFunctionResult({ abi: resolverAbi, functionName: 'text', data: raw });
  assert.equal(written, 'plan after revocation', 'the fleet must still publish plans');
  console.log('The fleet still publishes plans after the revocation.');
}
if (mode === 'live') {
  writeFileSync('deployments/revoked-roles.json', `${JSON.stringify({ resolver: RESOLVER, at: new Date().toISOString(), block: Number(await client.getBlockNumber()), revoked: receipts, kept: [...KEEP.values()] }, null, 2)}\n`);
  console.log('Wrote deployments/revoked-roles.json');
}
console.log(`Revocation ${mode === 'fork' ? 'rehearsal ' : ''}complete.`);
