import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';

const url=process.env.PSIRT_SITE??'https://lexusux9060.github.io/cisco-psirt-dashboard/';
const version=process.env.EXPECTED_VERSION??'v1.8.0';
const browser=await chromium.launch({executablePath:process.env.PSIRT_CHROME,headless:true});
try{
  const page=await browser.newPage({locale:'zh-TW',timezoneId:'Asia/Taipei',viewport:{width:1440,height:900},reducedMotion:'reduce'});
  page.setDefaultTimeout(20000);
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(()=>{window.print=()=>{};});
  await page.goto(url,{waitUntil:'domcontentloaded'});
  const locate=selector=>page.locator(selector);
  await locate('#dashboard').waitFor();
  assert.equal(await page.evaluate(async()=> (await (await fetch('./version.json',{cache:'no-store'})).json()).version),version);
  for(const days of [7,14,30,90]){
    await locate(`[data-range="${days}"]`).click();
    assert.equal(await locate('#week').inputValue(),'range:'+days);
    assert.equal(await locate('[data-range][aria-pressed=true]').getAttribute('data-range'),String(days));
  }
  const titles=await page.evaluate(async()=>{const data=await (await fetch('./data/advisories.json')).json();return data.rows.map(row=>row.title);});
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
  await page.setViewportSize({width:1440,height:900});
  await locate('#report-tools').click();await locate('#export-dashboard').click();await locate('#save-report:enabled').waitFor();
  await locate('#save-report').click();const pdf=await page.pdf({preferCSSPageSize:true,printBackground:true});assert.equal(pdf.subarray(0,4).toString(),'%PDF');
  await page.evaluate(()=>window.dispatchEvent(new Event('afterprint')));await locate('#close-report').click();
  if(await locate('#records article input').count()){
    await locate('#records article input').first().check();await locate('#export-selected').click();await locate('#save-report:enabled').waitFor({timeout:75000});
    assert.ok(await locate('#report-content h3').count());await locate('#save-report').click();const selected=await page.pdf({preferCSSPageSize:true,printBackground:true});assert.equal(selected.subarray(0,4).toString(),'%PDF');await page.evaluate(()=>window.dispatchEvent(new Event('afterprint')));await locate('#close-report').click();
  }
  assert.deepEqual(errors,[]);
  console.log(`Public ${version}: quick ranges, original titles, pagination, responsive layout and both report paths passed.`);
}finally{await browser.close();}
