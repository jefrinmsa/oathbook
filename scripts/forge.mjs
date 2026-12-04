import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const { platform, arch } = process;
const suffix = platform === 'win32' ? '.exe' : '';
const binaryArch = arch === 'x64' ? 'amd64' : arch;
const executable = new URL(
  `../node_modules/@foundry-rs/forge-${platform}-${binaryArch}/bin/forge${suffix}`,
  import.meta.url,
);
const result = spawnSync(fileURLToPath(executable), process.argv.slice(2), { stdio: 'inherit' });
if (result.error) console.error(result.error.message);
process.exitCode = result.status ?? 1;
