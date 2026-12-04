import { readFile } from 'node:fs/promises';
import {
  concatHex, encodeAbiParameters, getAddress, isAddress, keccak256, parseAbiParameters, toHex,
} from 'viem';

const manager = '0xE03A1074c86CFeDd5C142C4F04F1a1536e203543';
const { OATH_FACTORY, OATH_BOOK, OATH_ROUTER, OATH_TOKEN0, OATH_TOKEN1 } = process.env;
if (![OATH_FACTORY, OATH_BOOK, OATH_ROUTER, OATH_TOKEN0, OATH_TOKEN1].every((value) => value && isAddress(value))) {
  console.error('Set OATH_FACTORY, OATH_BOOK, OATH_ROUTER, OATH_TOKEN0, and OATH_TOKEN1 to deployed addresses.');
  process.exit(2);
}
if (BigInt(OATH_TOKEN0) === 0n || BigInt(OATH_TOKEN0) >= BigInt(OATH_TOKEN1)) {
  throw new Error('Use two distinct non-native ERC-20 addresses, with token0 numerically smaller than token1.');
}

const artifactPath = new URL('../out/OathHook.sol/OathHook.json', import.meta.url);
const { bytecode } = JSON.parse(await readFile(artifactPath, 'utf8'));
const args = encodeAbiParameters(parseAbiParameters('address,address,address'), [manager, OATH_BOOK, OATH_ROUTER]);
const initHash = keccak256(concatHex([bytecode.object, args]));
for (let i = 0; i < 200_000; i++) {
  const salt = toHex(i, { size: 32 });
  const digest = keccak256(concatHex(['0xff', OATH_FACTORY, salt, initHash]));
  const hook = getAddress(`0x${digest.slice(-40)}`);
  if ((BigInt(hook) & 0x3fffn) !== 0xc0n) continue;

  const poolKey = [OATH_TOKEN0, OATH_TOKEN1, 0x800000, 60, hook];
  const poolId = keccak256(encodeAbiParameters(parseAbiParameters('address,address,uint24,int24,address'), poolKey));
  console.log(JSON.stringify({ manager, salt, hook, poolKey, poolId }, null, 2));
  process.exit(0);
}
throw new Error('No hook salt found in the searched range.');
