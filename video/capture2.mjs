// Second capture pass for the video: the live cheater scenes, the refreshed site and the corrected landing chip.
import { chromium } from 'playwright-core';
const SITE = 'https://oathbook-judge-demo.vercel.app';
const OUT = 'video/captures/';
const b = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true,
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--force_high_performance_gpu'] });
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2,
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36' });
await ctx.addInitScript(() => sessionStorage.setItem('oathbook-intro-seen', '1'));
const shot = async (p, name, target) => { try { if (target) await p.locator(target).first().screenshot({ path: OUT + name + '.png' }); else await p.screenshot({ path: OUT + name + '.png' }); console.log('captured', name); } catch (e) { console.log('FAILED', name, e.message.split('\n')[0]); } };
// Etherscan: the cheater receipts
const es = async (name, hash, tab) => { const p = await ctx.newPage(); await p.goto(`https://sepolia.etherscan.io/tx/${hash}${tab}`, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(6000);
  await p.getByText('Got it!', { exact: true }).click().catch(() => {}); await p.waitForTimeout(500); await shot(p, name); await p.close(); };
await es('es-limit', '0x23a50ec6907f74d419b6ee94ce74d127cbd3242d3d6f543047f7bc369d0053e7', '');
await es('es-copier', '0xeeec3a1c8fce366f2eadc3c54d1806d8b5fb4ee7277268229a05b75c4981068c', '#eventlog');
await es('es-breaker', '0x9d3be6fe4d54c8a1282fb31464f5a4e5b426177e477693d3771bca90fa4bdd91', '#eventlog');
await es('es-forfeit', '0x690228efda68b167ec13eb4aeb90f7b1a509de625ceeea8d58a4be50c5511e04', '#eventlog');
await es('es-prune', '0xe4a98fa8c57ba6245bc94ba0a5a762e6eb113a3e029bc1d3c6a417f6786688c1', '#eventlog');
// The live market activity feed, now with the scenes
let p = await ctx.newPage(); await p.goto(`${SITE}/try.html`, { waitUntil: 'networkidle' }); await p.addStyleTag({ content: '.topbar{display:none !important}' });
await p.waitForFunction(() => document.querySelectorAll('#activity-list li .tag').length > 5, null, { timeout: 120000 }).catch(() => {});
await p.waitForTimeout(3000); await shot(p, 'try-activity2', '#activity .terminal'); await p.close();
// Evidence page with refreshed numbers
p = await ctx.newPage(); await p.goto(`${SITE}/evidence.html`, { waitUntil: 'networkidle' }); await p.waitForSelector('[data-b="lpNet"]:not(:empty)').catch(() => {}); await p.waitForTimeout(4000);
await shot(p, 'ev-benefits', '#benefits-body'); await shot(p, 'ev-results', '#results-body'); await p.close();
// Landing hero with the corrected chip (wait until it names the T1 guest)
p = await ctx.newPage(); await p.goto(`${SITE}/`, { waitUntil: 'networkidle' });
await p.waitForFunction(() => /T1/.test(document.querySelector('#chip-tier')?.textContent ?? ''), null, { timeout: 90000 }).catch(() => {});
await p.waitForTimeout(4000); await shot(p, 'home-hero'); await p.close();
await b.close();
