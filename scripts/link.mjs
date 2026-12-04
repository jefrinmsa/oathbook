import { getAddress } from 'viem';

/**
 * Returns the artifact's creation bytecode with linked-library placeholders replaced.
 * OathBook links OathBookLogic, which keeps the book under Sepolia's per-transaction gas cap.
 */
export function linkedBytecode(artifact, libraries) {
  let code = artifact.bytecode.object;
  for (const [file, byName] of Object.entries(artifact.bytecode.linkReferences || {})) {
    for (const [name, refs] of Object.entries(byName)) {
      const address = libraries[name];
      if (!address) throw new Error(`Missing address for linked library ${name} (${file}).`);
      const hex = getAddress(address).slice(2).toLowerCase();
      for (const { start, length } of refs) {
        code = code.slice(0, 2 + start * 2) + hex.padStart(length * 2, '0') + code.slice(2 + (start + length) * 2);
      }
    }
  }
  if (code.includes('__$')) throw new Error('Unlinked library placeholder remains in bytecode.');
  return code;
}
