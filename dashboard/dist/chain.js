// Minimal read-only Sepolia access for the static pages: JSON-RPC, hand-encoded calls, ENS records and logs.
// No keys, no server. Test hooks: ?rpc=<loopback anvil> and ?config=<file>.json, as on the live page.
const query = new URLSearchParams(location.search);
export const RPC = /^http:\/\/127\.0\.0\.1:\d+$/.test(query.get('rpc') ?? '') ? query.get('rpc') : 'https://ethereum-sepolia-rpc.publicnode.com';
export const CONFIG = /^[\w-]+\.json$/.test(query.get('config') ?? '') ? query.get('config') : 'live.json';
export const E = 10n ** 18n;
export const SEL = { latestRoundData: '0xfeaf968c', poolRate: '0xd9ffbf28', resolve: '0x9061b923', text: '0x59d1d43c' };
export const TOPIC = {
  Settled: '0x5be7778202da3cc4d20143151607264546fa6f13e1672bbbac7090e25d63a770',
  LaneCharged: '0xf18964da201d339aeb128e054057ed2993285f1fe46fb8f9ea01522f7ad7ae92',
  Spawned: '0x58800310165552e3436985a8fc65e69c90e98035846cff261ee8f4d64945311b',
};
export const OUTCOMES = ['Pending', 'Kept', 'Excused', 'Forfeited', 'Neutral refund'];
/** LaneCharged lane index to the hero's ring keys. */
export const LANE_KEYS = ['normal', 'oath', 'breaker', 'frontrun'];
export const TIER_FEE = { T0: '0.30%', T1: '0.15%', T2: '0.05%' };

const strip = hex => hex.replace(/^0x/, '');
export function word(value) {
  if (typeof value === 'boolean') value = value ? 1n : 0n;
  if (typeof value === 'number') value = BigInt(value);
  if (typeof value === 'string') return strip(value).toLowerCase().padStart(64, '0');
  if (value < 0n) value += 1n << 256n;
  return value.toString(16).padStart(64, '0');
}
export const words = hex => strip(hex).match(/.{64}/g) ?? [];
export const big = w => BigInt(`0x${w}`);
const utf8Hex = text => [...new TextEncoder().encode(text)].map(b => b.toString(16).padStart(2, '0')).join('');
const tail = hex => word(BigInt(hex.length / 2)) + hex.padEnd(Math.ceil(hex.length / 64) * 64, '0');
function bytesAt(hex, index = 0) {
  const s = strip(hex);
  const offset = Number(big(s.slice(index * 64, index * 64 + 64))) * 2;
  const length = Number(big(s.slice(offset, offset + 64))) * 2;
  return s.slice(offset + 64, offset + 64 + length);
}
export const hexText = hex => new TextDecoder().decode(new Uint8Array((hex.match(/.{2}/g) ?? []).map(b => parseInt(b, 16))));

export async function rpc(method, params) {
  const response = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const body = await response.json();
  if (body.error) throw Error(body.error.message);
  return body.result;
}
export const call = (to, data) => rpc('eth_call', [{ to, data }, 'latest']);
export const blockNumber = async () => BigInt(await rpc('eth_blockNumber', []));

/** DNS wire format of a name, e.g. treasury.oathbook-agents.eth. */
export function dnsEncode(name) {
  return `0x${name.split('.').map(label => (new TextEncoder().encode(label).length).toString(16).padStart(2, '0') + utf8Hex(label)).join('')}00`;
}
/** An ENS text record through the resolver's resolve(name, data). Empty string when unset or unreadable. */
export async function ensText(resolver, dns, node, key) {
  const inner = strip(SEL.text) + word(node) + word(0x40n) + tail(utf8Hex(key));
  const dnsTail = tail(strip(dns));
  const data = SEL.resolve + word(0x40n) + word(BigInt(0x40 + dnsTail.length / 2)) + dnsTail + tail(inner);
  try { return hexText(bytesAt(bytesAt(await call(resolver, data)))); } catch { return ''; }
}
export async function logs(address, topics, fromBlock, toBlock, step = 5000n) {
  const out = [];
  for (let from = fromBlock; from <= toBlock; from += step) {
    const to = from + step - 1n > toBlock ? toBlock : from + step - 1n;
    out.push(...await rpc('eth_getLogs', [{ address, topics: Array.isArray(topics) ? topics : [topics],
      fromBlock: `0x${from.toString(16)}`, toBlock: `0x${to.toString(16)}` }]));
  }
  return out;
}
/** Every fleet name (agents and guests) from the Spawned events: label, node, wallet. */
export async function fleetNames(cfg, head) {
  const spawned = await logs(cfg.fleet, TOPIC.Spawned, BigInt(cfg.deployBlock), head);
  return spawned.map(log => {
    const data = strip(log.data);
    const labelOffset = Number(big(data.slice(0, 64))) * 2;
    const length = Number(big(data.slice(labelOffset, labelOffset + 64))) * 2;
    return { label: hexText(data.slice(labelOffset + 64, labelOffset + 64 + length)), node: log.topics[1], wallet: `0x${log.topics[2].slice(26)}` };
  });
}
/** Decodes an oath.plan record (the ABI-encoded plan as hex) into its fields. */
export function decodePlan(record) {
  const w = words(record);
  if (w.length < 8) return null;
  return { trader: `0x${w[0].slice(24)}`, poolId: `0x${w[1]}`, zeroForOne: big(w[2]) === 1n, input: big(w[3]), minOutput: big(w[4]),
    opensAt: big(w[5]), closesAt: big(w[6]), nonce: big(w[7]) };
}
