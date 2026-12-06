import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { encodeAbiParameters, parseAbiParameters } from 'viem';

const executablePath = process.env.OATHBOOK_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const base = process.env.OATHBOOK_DASHBOARD_URL || 'http://127.0.0.1:4185/evidence.html';
const measured = JSON.parse(readFileSync(new URL('../dashboard/dist/results.json', import.meta.url), 'utf8'));
const browser = await chromium.launch({executablePath,headless:true});
try {
  for (const width of [1440,1024,768,390]) {
    const page=await browser.newPage({viewport:{width,height:900}});
    await page.goto(base);
    await page.getByText('9.9519 WETH',{exact:true}).waitFor();
    assert.equal(await page.locator('details:has(> #timeline)').getAttribute('open'),null);
    assert.equal(await page.locator('#actors strong').count(),5);
    await page.locator('#terms').getByText('9 test WETH',{exact:true}).waitFor();
    await page.getByRole('heading',{name:'Announce the trade'}).waitFor();
    for (const title of ['Lock a deposit','Prepare liquidity','Execute the swap','Return the deposit']) {
      await page.getByRole('button',{name:'Next',exact:true}).click();
      await page.getByRole('heading',{name:title}).waitFor();
    }
    assert.equal(await page.getByRole('button',{name:'Next',exact:true}).isDisabled(),true);
    await page.getByRole('button',{name:'Play',exact:true}).click();
    await page.getByRole('heading',{name:'Announce the trade'}).waitFor();
    await page.getByRole('button',{name:'Pause',exact:true}).click();
    await page.getByText('View verified transaction receipts',{exact:true}).click();
    await page.locator('#timeline li').first().getByText('Transaction details',{exact:true}).click();
    await page.locator('#timeline li').first().getByText(/Ethereum Sepolia · Block 12268501/).waitFor();
    assert.equal(await page.locator('#timeline li').count(),5);
    assert.equal(await page.getByRole('link',{name:'View Committed swap receipt'}).getAttribute('href'),
      'https://sepolia.etherscan.io/tx/0xa160ad6e4bef52aea6725f309b565ed1a2b5f5bf22b8c60d11c57b03ad74cbeb');
    // v2 fork drill: lanes, outcomes and the ENS tier read back.
    await page.locator('#drill-body').getByText('T1 → T0',{exact:true}).waitFor();
    for (const lane of ['Oath','Normal','Front-run','Promise-breaker']) {
      await page.locator('#drill-body table').first().getByRole('cell',{name:lane,exact:true}).waitFor();
    }
    await page.locator('#drill-body').getByRole('cell',{name:'Forfeited',exact:true}).waitFor();
    await page.locator('#drill-body').getByText(/All \d+ fork transactions/).click();
    await page.locator('#drill-body li').filter({hasText:'reverted: LimitTooClose'}).waitFor();
    // v3 fleet drill: labelled as a fork run, with a recorded result for every pitch scene.
    const fleet=page.locator('#drill-v3-body');
    await page.locator('#fleet-drill .drill-eyebrow').getByText('V3 DRILL · SEPOLIA FORK',{exact:true}).waitFor();
    for (const [scene,evidence] of [
      ['Limit too close to the price',/LimitTooClose/],
      ['Split copycat',/Front-run lane, 60 bps/],
      ['Arbitrage toward the reference',/Normal lane, 30 bps/],
      ['Pool pusher fakes an excuse',/donated to LPs/],
      ['Informed agent keeps its word',/ToxicFlow, tier T1 to T0/],
      ['Two breaks in ten',/payroll pruned after 2 breaks; dca pruned after 2 breaks/],
      ['Respawn after prunes',/payroll2 spawned locked at T0 for 5 announcements/],
      ['Second pool reads the ENS tier',/Oath lane, 15 bps/],
    ]) {
      const row=fleet.locator('table').first().locator('tr').filter({has:page.getByRole('cell',{name:scene,exact:true})});
      await row.getByText(evidence).waitFor();
    }
    await fleet.getByRole('cell',{name:'pruned',exact:true}).first().waitFor();
    // Measured results: the rendered numbers come from results.json, each with its source.
    const results=page.locator('#results-body');
    const fmt=value=>(value>0?'+':'')+Number(value).toLocaleString('en-US',{maximumFractionDigits:2});
    const thin=measured.controlled.frontRun.find(row=>row.depth===1);
    const deep=measured.controlled.frontRun.find(row=>row.depth===3);
    const thinRow=results.locator('tr').filter({has:page.getByRole('cell',{name:'Front-runner profit, announced trade moves the pool ~2%',exact:true})});
    await thinRow.getByRole('cell',{name:`${fmt(thin.withoutProfitBps)} bps`,exact:true}).waitFor();
    await thinRow.getByRole('cell',{name:`${fmt(thin.withProfitBps)} bps`,exact:true}).waitFor();
    const deepRow=results.locator('tr').filter({has:page.getByRole('cell',{name:'Front-runner profit, pool 3x deeper',exact:true})});
    await deepRow.getByRole('cell',{name:`${fmt(deep.withProfitBps)} bps`,exact:true}).waitFor();
    assert.ok(deep.withProfitBps<0 && deep.withoutProfitBps>0,'the 3x pool is where the surcharge flips the sign');
    assert.equal(await results.locator('table').nth(1).locator('tbody tr').count(),4);
    for (const source of ['Controlled', ...(measured.live?['Live Sepolia']:[])]) await results.getByRole('cell',{name:source,exact:true}).first().waitFor();
    await results.getByText('Assumptions',{exact:true}).waitFor();
    const duplicateIds=await page.evaluate(()=>{const ids=[...document.querySelectorAll('[id]')].map(e=>e.id);return ids.filter((id,i)=>ids.indexOf(id)!==i);});
    assert.deepEqual(duplicateIds,[],'every id on the page must be unique');
    await fleet.getByText(/All \d+ fork transactions/).waitFor();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),true);
    if(width===390) {
      await page.locator('#price').getByText(/\$|Live price unavailable/).waitFor().catch(async()=>{
        await page.waitForFunction(()=>/\$|unavailable/.test(document.querySelector('#price').textContent));
      });
      console.log('Live browser read:',await page.locator('#price').textContent(), await page.locator('#ens').textContent());
      await page.route(/ethereum-sepolia-rpc.publicnode.com|sepolia.gateway.tenderly.co/, route=>{
        const request=route.request().postDataJSON();
        const sig=request.params[0].data;
        const stale=Math.floor(Date.now()/1000)-10000;
        const result=sig==='0xfeaf968c' ? encodeAbiParameters(
          parseAbiParameters('uint80,int256,uint256,uint256,uint80'),[1n,1500n*10n**8n,BigInt(stale),BigInt(stale),1n])
          : sig==='0x313ce567' ? encodeAbiParameters(parseAbiParameters('uint8'),[8]) : '0x';
        return route.fulfill({json:{jsonrpc:'2.0',id:request.id,result}});
      });
      await page.getByRole('button',{name:'Refresh reads'}).click();
      await page.getByText('Stale · $1,500.00',{exact:true}).waitFor();
      await page.unrouteAll({behavior:'wait'});
      await page.route(/ethereum-sepolia-rpc.publicnode.com|sepolia.gateway.tenderly.co/,route=>route.abort());
      await page.getByRole('button',{name:'Refresh reads'}).click();
      await page.getByText('Live price unavailable',{exact:true}).waitFor();
      assert.equal(await page.locator('#timeline li').count(),5);
    }
    await page.close();
    console.log(width+'px verified');
  }
} finally {
  await browser.close();
}
