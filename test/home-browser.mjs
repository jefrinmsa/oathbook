// Browser test for the landing page (dashboard/dist/index.html): the hero, the 3D model, the four live cards,
// Inspect, and the layout at four widths. It reads live Sepolia, like the live page.
//   OATHBOOK_HOME_URL=http://127.0.0.1:4185/ node test/home-browser.mjs   (serve dashboard/dist first)
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const executablePath = process.env.OATHBOOK_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const base = process.env.OATHBOOK_HOME_URL || 'http://127.0.0.1:4185/';
const browser = await chromium.launch({ executablePath, headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
try {
  for (const width of [1440, 1024, 768, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(base);
    // A fresh visit plays the intro: the model assembles full screen, then moves into the hero.
    assert.equal(await page.isVisible('#intro'), true, 'the intro must play on a first visit');
    await page.waitForFunction(() => document.getElementById('intro').hidden, null, { timeout: 15_000 });
    assert.equal(await page.evaluate(() => document.getElementById('oath-model').parentElement.classList.contains('hero-visual')), true, 'the model must end up in the hero');
    await page.getByRole('heading', { name: 'Swear your trade. Keep your word.' }).waitFor();
    // Every live read reports in, and the model has a WebGL canvas.
    await page.waitForFunction(() => [...document.querySelectorAll('#load-status li')].every(li => li.dataset.state === 'ok'), null, { timeout: 90_000 });
    assert.equal(await page.isVisible('#oath-model'), true, 'the 3D model must render (WebGL)');
    assert.match(await page.textContent('#block'), /^Block #\d{1,3}(,\d{3})+$/);
    // The four cards are filled from chain data, not placeholders.
    await page.waitForFunction(() => document.querySelectorAll('.chip .skeleton').length === 0, null, { timeout: 60_000 });
    const chips = await page.$$eval('.chip', els => els.map(el => el.textContent.trim()));
    assert.match(chips[0], /^Top tier: (T[012] \(0\.\d{2}%\)( · [a-z0-9-]+)?|none yet)$/);
    assert.match(chips[1], /^2% bonds kept: (\d+% \(\d+\/\d+\)|none settled yet)$/);
    assert.match(chips[2], /^Treasury markout: ([+-]?\d+ bps|not yet recorded)$/);
    assert.match(chips[3], /^Breaks forfeited: \d+\/\d+$/);
    for (const key of ['oath', 'normal', 'frontrun', 'breaker']) assert.match(await page.textContent(`#count-${key}`), /^\d+ swaps? in the last \d+ hours · live$/);
    // Inspect reads the agent's ENS records.
    await page.click('#inspect-form button');
    await page.waitForFunction(() => document.querySelector('#inspect-card dl'), null, { timeout: 60_000 });
    const card = await page.textContent('#inspect-card');
    assert.ok(card.includes('treasury.oathbook-agents.eth') && card.includes('Tier') && card.includes('read from the ENSv2 resolver'), card);
    await page.fill('#inspect-name', 'nobody.example.eth');
    await page.click('#inspect-form button');
    await page.waitForFunction(() => document.querySelector('#inspect-card').textContent.includes('ending in .oathbook-agents.eth'));
    // Layout: no sideways scroll, links to the app and evidence.
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `overflow at ${width}px`);
    assert.equal(await page.getAttribute('.topbar .pill', 'href'), './try.html');
    assert.deepEqual(errors, [], `page errors at ${width}px`);
    // A second visit in the same session skips the intro and assembles in place.
    await page.reload();
    assert.equal(await page.isVisible('#intro'), false, 'repeat visits skip the intro');
    await page.close();
    console.log(`${width}px verified`);
  }
} finally {
  await browser.close();
}
