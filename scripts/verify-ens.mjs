import { ContractFunctionRevertedError, createPublicClient, http, isAddressEqual, parseAbi, toHex } from 'viem';
import { sepolia } from 'viem/chains';
import { namehash, normalize, packetToBytes } from 'viem/ens';

const { SEPOLIA_RPC_URL, ENS_AGENT_NAME, ENS_AGENT_ADDRESS } = process.env;
if (!SEPOLIA_RPC_URL || !ENS_AGENT_NAME || !ENS_AGENT_ADDRESS) {
  console.error('Set SEPOLIA_RPC_URL, ENS_AGENT_NAME, and ENS_AGENT_ADDRESS.');
  process.exit(2);
}

const name = normalize(ENS_AGENT_NAME);
const node = namehash(name);
const dns = toHex(packetToBytes(name));
const client = createPublicClient({ chain: sepolia, transport: http(SEPOLIA_RPC_URL) });
const universal = '0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe';
const abi = parseAbi([
  'function text(bytes32 node, string key) view returns (string)',
  'function addr(bytes32 node) view returns (address)',
  'function setText(bytes name, string key, string value)',
]);
const key = 'oath.plan';
const [address, plan, resolver] = await Promise.all([
  client.getEnsAddress({ name, universalResolverAddress: universal }),
  client.getEnsText({ name, key, universalResolverAddress: universal }),
  client.getEnsResolver({ name, universalResolverAddress: universal }),
]);
if (!address || !isAddressEqual(address, ENS_AGENT_ADDRESS) || !plan || !resolver) {
  throw new Error('The name must resolve to the expected agent and have an oath.plan record.');
}
const [directAddress, directPlan] = await Promise.all([
  client.readContract({ address: resolver, abi, functionName: 'addr', args: [node] }),
  client.readContract({ address: resolver, abi, functionName: 'text', args: [node, key] }),
]);
if (!isAddressEqual(address, directAddress) || directPlan !== plan) {
  throw new Error('The direct resolver reads used by OathBook disagree with universal resolution.');
}
const simulateWrite = (record) => client.simulateContract({
  account: address,
  address: resolver,
  abi,
  functionName: 'setText',
  args: [dns, record, plan],
});
await simulateWrite(key);
try {
  await simulateWrite('oath.score');
  throw new Error('The agent can edit oath.score. Use a scoped permission grant.');
} catch (error) {
  if (typeof error.walk !== 'function' || !error.walk((cause) => cause instanceof ContractFunctionRevertedError)) {
    throw error;
  }
}
console.log(`Sepolia ENS verified for ${name} using resolver ${resolver}: plan and address resolve; plan edit allowed, score edit rejected.`);
