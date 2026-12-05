// Uploads the bot wallets (and, if set in .env, ANTHROPIC_API_KEY and SEPOLIA_RPC_URL) as GitHub Actions secrets
// with the GitHub CLI. Testnet-only keys. Run it yourself:  node --env-file=.env scripts/bots/set-secrets.mjs
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { BOT_ROLES } from './common.mjs';

const wallets = JSON.parse(readFileSync('bot-wallets.local.json', 'utf8'));
const missing = BOT_ROLES.filter(role => !wallets[role]);
if (missing.length) throw Error(`bot-wallets.local.json lacks ${missing.join(', ')}; run npm run deploy:live first.`);
function set(name, value) {
  const result = spawnSync('gh', ['secret', 'set', name], { input: value, stdio: ['pipe', 'inherit', 'inherit'] });
  if (result.status !== 0) throw Error(`gh secret set ${name} failed (is the GitHub CLI installed and logged in?).`);
  console.log(`Set ${name}.`);
}
set('OATHBOOK_BOT_WALLETS', JSON.stringify(Object.fromEntries(BOT_ROLES.map(role => [role, wallets[role]]))));
if (process.env.ANTHROPIC_API_KEY) set('ANTHROPIC_API_KEY', process.env.ANTHROPIC_API_KEY);
if (process.env.SEPOLIA_RPC_URL) set('SEPOLIA_RPC_URL', process.env.SEPOLIA_RPC_URL);
console.log('Done. The bots workflow runs every 10 minutes once these commits are on GitHub.');
