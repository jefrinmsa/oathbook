import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const base = process.env.OATHBOOK_DASHBOARD_URL || 'http://127.0.0.1:4186/';
const executablePath = process.env.OATHBOOK_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const browser = await chromium.launch({executablePath});
try {
  const page = await browser.newPage({viewport:{width:390,height:844}});
  await page.goto(base);
  const spend = page.getByLabel('Spend (test USD)',{exact:true});
  const minimum = page.getByLabel('Minimum (test WETH)',{exact:true});
  const start = page.getByRole('button',{name:'Run demo trade'});
  await spend.fill('11');
  await start.click();
  await page.getByText('Enter up to 10 test USD',{exact:false}).waitFor();
  assert.equal(await start.isEnabled(),true);
  await spend.fill('8');
  await minimum.fill('7.2');
  await start.click();
  await page.waitForFunction(()=>sessionStorage.getItem('oathbook-fork-run'));
  const id = await page.evaluate(()=>sessionStorage.getItem('oathbook-fork-run'));
  await page.reload();
  await page.getByText('Fork demo complete.',{exact:false}).waitFor({timeout:180000});
  await page.locator('#terms').getByText('Bond returned in full').waitFor();
  const state = await (await page.request.get(new URL('api/runs/'+id,base).href)).json();
  assert.equal(state.replay.input,'8');
  assert.equal(state.replay.minimum,'7.2');
  assert.deepEqual(state.replay.timeline.map(event=>event.step),['publish','commit','lp','swap','settle']);
  assert.ok(state.replay.timeline[2].timestamp < state.replay.opensAt);
  assert.ok(Number(state.replay.output) >= 7.2);
  assert.equal(state.replay.bond,'1');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await page.getByRole('button',{name:'Return to public replay'}).click();
  await page.getByRole('heading',{name:'Announce the trade'}).waitFor();
  console.log('Invalid terms, refresh recovery, five confirmed events, and public replay return passed.');
} finally {
  await browser.close();
}
