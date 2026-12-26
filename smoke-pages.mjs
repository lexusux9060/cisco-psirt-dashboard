import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
import {parseInventory} from './devices.mjs';
import {shareLink} from './share.mjs';
import {localKey,weekStart} from './summary.mjs';

const url=process.env.PSIRT_SITE??'https://lexusux9060.github.io/cisco-psirt-dashboard/';
const version=process.env.EXPECTED_VERSION??(await readFile(new URL('VERSION',import.meta.url),'utf8')).trim();
const browser=await chromium.launch({executablePath:process.env.PSIRT_CHROME,headless:true});
try{
  const page=await browser.newPage({locale:'zh-TW',timezoneId:'Asia/Taipei',viewport:{width:1440,height:900},reducedMotion:'reduce'});
  page.setDefaultTimeout(20000);
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(()=>{window.print=()=>{};});
  await page.goto(url,{waitUntil:'domcontentloaded'});
  const locate=selector=>page.locator(selector);
  await locate('#dashboard').waitFor();
  await locate('#startup-loading').waitFor({state:'hidden'});
  assert.equal(await locate('#startup-recovery').isVisible(),false,'Healthy site must not display startup recovery');
  assert.equal(await page.evaluate(async()=> (await (await fetch('./version.json',{cache:'no-store'})).json()).version),version);
  assert.match(await locate('#report-tools').innerText(),/匯出儀表板 PDF/);
  assert.equal(await locate('#report-hub, #worklist-open, #worklist-dialog').count(),0);
  assert.ok(await locate('#coverage-through').isVisible());
  assert.equal(await locate('#site-tools, #top-actions').count(),0);
  for(const width of [320,390,768,1440]){
    await page.setViewportSize({width,height:900});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
    for(const selector of ['#appearance','#health-open','#report-tools','#refresh']){
      const box=await locate(selector).boundingBox();
      assert.ok(box&&box.x>=0&&box.x+box.width<=width&&box.y>=0&&box.y+box.height<270,`Header must show ${selector} at ${width}px`);
    }
    if(process.env.PSIRT_SCREENSHOTS) await page.screenshot({path:process.env.PSIRT_SCREENSHOTS+`/v182-${width}.png`});
  }
  await page.setViewportSize({width:390,height:900});
  await locate('#appearance').selectOption('dark');
  assert.equal(await locate('meta[name="color-scheme"]').getAttribute('content'),'dark');
  await page.reload({waitUntil:'domcontentloaded'});
  await locate('#report-tools:enabled').waitFor();
  assert.equal(await locate('#appearance').inputValue(),'dark');
  if(process.env.PSIRT_SCREENSHOTS) await page.screenshot({path:process.env.PSIRT_SCREENSHOTS+'/v182-dark-390.png'});
  await locate('#appearance').selectOption('system');
  await locate('#appearance').focus();
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(()=>document.activeElement.id),'health-open');
  await locate('#health-open').click();
  await locate('#health-dialog:modal').waitFor();
  await locate('#health-dialog form button').click();
  assert.equal(await page.evaluate(()=>document.activeElement.id),'health-open');
  await page.setViewportSize({width:1440,height:900});
  const exactBefore=await locate('#period').textContent();
  await locate('#period-open').click();
  await locate('#period-dialog:modal').waitFor();
  const firstDay=locate('#period-days button:not(:disabled)').first();
  const customDay=await firstDay.getAttribute('data-day');
  await firstDay.click();
  if(process.env.PSIRT_SCREENSHOTS) await page.screenshot({path:process.env.PSIRT_SCREENSHOTS+'/v190-calendar-1440.png'});
  await locate('#period-apply').click();
  assert.match(await locate('#period').textContent(),new RegExp('^'+customDay+' 至 '+customDay));
  assert.notEqual(await locate('#period').textContent(),exactBefore);
  assert.equal(await page.evaluate(()=>document.activeElement.id),'period-open');
  for(const days of [7,14,30,90]){
    await locate(`[data-range="${days}"]`).click();
    assert.equal(await locate('[data-range][aria-pressed=true]').getAttribute('data-range'),String(days));
  }
  const snapshot=await page.evaluate(async()=> (await fetch('./data/advisories.json')).json());
  const titles=snapshot.rows.map(row=>row.title);
  for(const title of await locate('#records h3').allTextContents())assert.ok(titles.includes(title),'Original Cisco title must be retained');
  if(await locate('#pager').isVisible()&&await locate('#next').isEnabled()){
    await locate('#next').scrollIntoViewIfNeeded();
    const before=await page.evaluate(()=>({y:scrollY,total:document.querySelector('#total').textContent,first:document.querySelector('#records h3').textContent}));
    await locate('#next').click();
    const after=await page.evaluate(()=>({y:scrollY,total:document.querySelector('#total').textContent,first:document.querySelector('#records h3').textContent,inner:document.querySelector('#records-scroll').scrollTop}));
    assert.equal(after.y,before.y);assert.equal(after.total,before.total);assert.notEqual(after.first,before.first);assert.equal(after.inner,0);
  }
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
  await locate('#period-open').click();
  await locate('#period-dialog:modal').waitFor();
  assert.equal(await page.evaluate(()=>document.querySelector('#period-dialog').scrollWidth<=document.querySelector('#period-dialog').clientWidth),true);
  if(process.env.PSIRT_SCREENSHOTS) await page.screenshot({path:process.env.PSIRT_SCREENSHOTS+'/v190-calendar-mobile.png'});
  await page.keyboard.press('Escape');
  await locate('#search').fill('no-matching-smoke-fixture');
  assert.match(await locate('#record-count').innerText(),/明細命中/);
  await locate('#clear-search').click();
  assert.equal(await locate('#search').inputValue(),'');
  if(process.env.PSIRT_SCREENSHOTS) await page.screenshot({path:process.env.PSIRT_SCREENSHOTS+'/v190-list-mobile.png'});
  await locate('#device-delta-open').click();
  await locate('#device-dialog:modal').waitFor();
  assert.ok(await locate('#device-batch').isVisible());
  assert.match(await locate('#device-coverage').innerText(),/最新共用資料/);
  assert.ok(await locate('#device-batch-run').isDisabled());
  const example=locate('#device-inventory-example');
  const sampleDownload=page.waitForEvent('download');
  await example.click();
  const sample=await sampleDownload;
  assert.equal(sample.suggestedFilename(),'device-inventory-example.csv');
  const samplePath=await sample.path();
  const bytes=await readFile(samplePath);
  assert.deepEqual([...bytes.subarray(0,3)],[0xef,0xbb,0xbf]);
  assert.equal(parseInventory(bytes.toString('utf8')).length,2);
  await locate('#device-import').setInputFiles({name:'invalid.csv',mimeType:'text/csv',buffer:Buffer.from('platform,version,model\nASA,9.20.3.4,\nInvalid,17.12.4,\n')});
  await locate('#device-import-status').filter({hasText:/第\s*3\s*(行|列)/}).waitFor();
  assert.ok(await locate('#device-batch-run').isDisabled(),'Bad CSV must not import its valid rows');
  await locate('#device-import').setInputFiles({name:sample.suggestedFilename(),mimeType:'text/csv',buffer:bytes});
  await locate('#device-batch-run:enabled').waitFor();
  assert.match(await locate('#device-import-status').innerText(),/2/);
  if(process.env.PSIRT_SCREENSHOTS) await page.screenshot({path:process.env.PSIRT_SCREENSHOTS+'/device-mobile.png'});
  // Use the built site’s compact indexes. If Cisco is unavailable, unconfirmed
  // candidates must not prevent the imported inventory from being checked.
  const cisco='https://sec.cloudapps.cisco.com/**';
  await page.route(cisco,route=>route.abort());
  await locate('#device-batch-run').click();
  await locate('#device-batch-status').filter({hasText:/已完成 2 台設備/}).waitFor({timeout:45000});
  await page.unroute(cisco);
  await locate('#device-dialog form[method="dialog"] button').click();
  await page.setViewportSize({width:1440,height:900});
  await locate('#report-tools').click();await locate('#report-preview:modal').waitFor();await locate('#save-report:enabled').waitFor();
  assert.ok(await locate('#report-content').getByText(/資料涵蓋至/).isVisible());
  if(process.env.PSIRT_SCREENSHOTS) await page.screenshot({path:process.env.PSIRT_SCREENSHOTS+'/dashboard-pdf.png'});
  await locate('#save-report').click();const pdf=await page.pdf({preferCSSPageSize:true,printBackground:true});assert.equal(pdf.subarray(0,4).toString(),'%PDF');
  await page.evaluate(()=>window.dispatchEvent(new Event('afterprint')));await locate('#close-report').click();
  if(await locate('#records article input').count()){
    await locate('#records article input').first().check();await locate('#export-selected').click();await locate('#save-report:enabled').waitFor({timeout:75000});
    assert.ok(await locate('#report-content h3').count());await locate('#save-report').click();const selected=await page.pdf({preferCSSPageSize:true,printBackground:true});assert.equal(selected.subarray(0,4).toString(),'%PDF');await page.evaluate(()=>window.dispatchEvent(new Event('afterprint')));await locate('#close-report').click();
  }
  const asOf=Date.parse(snapshot.checkedAt);
  const pinnedLink=shareLink(url,{week:localKey(weekStart(asOf)),days:7,rolling:true,sort:'priority',query:'',trendMode:'first'},snapshot,null,asOf);
  await page.goto(pinnedLink,{waitUntil:'domcontentloaded'});
  await locate('#shared-view:visible').waitFor();
  await locate('#device-open').click();
  await locate('#device-dialog:modal').waitFor();
  assert.match(await locate('#device-coverage').innerText(),/最新共用資料/);
  assert.match(await locate('#device-coverage').innerText(),/不受目前週次及搜尋限制/);
  assert.deepEqual(errors,[]);
  console.log(`${version}: direct header actions, responsive layout, theme persistence, update history, calendar, quick ranges, search, original titles, pagination, mobile CSV download/import, batch device check, both PDF paths and legacy share passed.`);
}finally{await browser.close();}
