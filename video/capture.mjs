// Captures the live footage used in the demo video: the public site, Etherscan and the ENS app, at 2x density.
//   node video/capture.mjs            (writes video/captures/*.png and video/captures/manifest.json)
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const SITE = 'https://oathbook-judge-demo.vercel.app';
const OUT = new URL('./captures/', import.meta.url);
mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true,
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
});
const manifest = {};
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2,
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36' });
await ctx.addInitScript(() => sessionStorage.setItem('oathbook-intro-seen', '1'));
async function shot(name, page, target, note) {
  const path = new URL(`${name}.png`, OUT);
  try {
    if (typeof target === 'string') await page.locator(target).first().screenshot({ path: path.pathname.slice(1), animations: 'disabled' });
    else await page.screenshot({ path: path.pathname.slice(1), ...(target ?? {}) });
    manifest[name] = { note, url: page.url() };
    console.log('captured', name);
  } catch (error) { console.log('FAILED', name, error.message.split('\n')[0]); }
}

// Landing page, after the model has assembled and sharpened.
let p = await ctx.newPage();
await p.goto(`${SITE}/`, { waitUntil: 'networkidle' });
await p.waitForTimeout(9000);
await shot('home-hero', p, null, 'Landing hero with the live 3D model');
await p.evaluate(() => document.querySelector('#lanes').scrollIntoView());
await p.waitForTimeout(1500);
await shot('home-lanes', p, '#lanes', 'The four fee lanes');
await p.close();

// Live market: agents (with T1 guests), AI reasons, the guest steps, activity.
p = await ctx.newPage();
await p.goto(`${SITE}/try.html`, { waitUntil: 'networkidle' });
await p.waitForSelector('#agents-table table', { timeout: 120000 });
await p.waitForSelector('.reason', { timeout: 120000 });
await p.waitForTimeout(25000); // the tiered-guest rows and reasons fill in
await shot('try-market', p, '#market', 'Chainlink and both pools, live');
await shot('try-agents', p, '#agents .terminal', 'Agent ENS records, including guests at T1');
await shot('try-reasons', p, '#agent-reasons', 'Why each agent planned its trade (Groq)');
await shot('try-join', p, '#join .trade-plan', 'Guest steps with MetaMask');
await shot('try-activity', p, '#activity .terminal', 'Latest bonds, swaps and settlements');
await p.close();

// A kept guest commitment, end to end.
p = await ctx.newPage();
await p.goto(`${SITE}/try.html?commitment=0xc1ef0301a6a1a8f45a8ccd964382ae25e8a34ea78a2cfe11e3a13cf195072703#commitment`, { waitUntil: 'networkidle' });
await p.waitForFunction(() => /Outcome/.test(document.querySelector('#commitment-view')?.textContent ?? ''), null, { timeout: 150000 }).catch(() => {});
await p.waitForTimeout(2000);
await shot('try-commitment', p, '#commitment .terminal', 'Round 4 of the tier-1 guest: kept, settled by the keeper');
await p.close();

// Evidence page sections.
p = await ctx.newPage();
await p.goto(`${SITE}/evidence.html`, { waitUntil: 'networkidle' });
await p.getByText('9.9519 WETH', { exact: true }).waitFor({ timeout: 90000 }).catch(() => {});
await p.waitForSelector('[data-b="lpNet"]:not(:empty)').catch(() => {});
await p.waitForTimeout(4000);
await shot('ev-benefits', p, '#benefits-body', 'Who benefits');
await shot('ev-new', p, '#new .terminal', 'What is new');
await shot('ev-replay', p, '#walkthrough', 'Trade replay');
await shot('ev-results', p, '#results-body', 'Measured results');
await p.close();

// Etherscan: the 15 bps swap's logs, and the verified hook source.
p = await ctx.newPage();
await p.goto('https://sepolia.etherscan.io/tx/0xae102d33728b758268e5332848c3e4c66a6eb18d30f4071a32d52a9c82d346f1#eventlog', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(6000);
await shot('es-swap', p, null, 'The 15 bps Oath-lane swap on Etherscan');
await p.goto('https://sepolia.etherscan.io/address/0xC603a57A47Ef1feE13570Ba2Ae56A706284E00C0#code', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(6000);
await shot('es-hook', p, null, 'Verified OathHook source on Etherscan');
await p.close();

// ENS app: the guest that reached T1.
p = await ctx.newPage();
await p.goto('https://sepolia.app.ens.domains/guest-300cfb27.oathbook-agents.eth?tab=records', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(15000);
await shot('ens-guest', p, null, 'guest-300cfb27.oathbook-agents.eth records in the ENS app');
await p.close();

writeFileSync(new URL('manifest.json', OUT), JSON.stringify(manifest, null, 2));
await browser.close();
