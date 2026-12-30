import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {chromium} from 'playwright-core';
import {makeArchive} from '../archives.mjs';
import {CHECK_HISTORY_URL} from '../health.mjs';
import {shareLink} from '../share.mjs';

const html=await readFile(new URL('../ui/index.html',import.meta.url),'utf8');

test('header keeps theme and update history directly reachable while grouping Cisco sources in the footer',()=>{
  const header=html.match(/<header class="top">[\s\S]*?<\/header>/)[0];
  assert.doesNotMatch(header,/id="(?:site-tools|top-actions)"|>更多</);
  assert.match(header,/<label class="appearance">[\s\S]*id="appearance"/);
  assert.match(header,/class="freshness"[\s\S]*id="shared-at"[\s\S]*id="health-open"[^>]*aria-controls="health-dialog"/);
  assert.doesNotMatch(header,/Cisco 公告中心/);
  assert.match(html,/<footer>[\s\S]*publicationListing\.x[^>]*>Cisco 公告中心[\s\S]*<\/footer>/);
});

test('dashboard shell keeps only direct PDF and groups device actions with shared CSV import',()=>{
  assert.match(html,/<button[^>]+id="report-tools"[^>]*>匯出儀表板 PDF<\/button>/);
  assert.doesNotMatch(html,/id="(?:report-hub|export-dashboard|worklist-open|worklist-dialog)"/);
  const toolbar=html.match(/id="records-tools"[\s\S]*?(?=<div class="detail-limits")/)[0];
  for(const id of ['search','device-open','device-delta-open']) assert.ok(toolbar.includes(`id="${id}"`));
  assert.equal([...html.matchAll(/id="device-import"/g)].length,1);
  assert.match(html,/id="device-coverage"[\s\S]*id="device-import"[\s\S]*<a[^>]+id="device-inventory-example"[^>]+href="\.\/device-inventory-example\.csv"[^>]+download[^>]*>下載 CSV 範例<\/a>[\s\S]*id="device-import-status"[^>]+role="status"[\s\S]*<section id="device-single"/);
});

const site='http://localhost:38171/';
const now=Date.parse('2026-12-24T04:00:00.000Z');
const editionId='a'.repeat(64);
const row={id:'cisco-sa-ui-test-abcd1234',title:'Synthetic Cisco advisory',impact:'High',products:['ASA'],cves:[],published:'2026-12-18T07:00:00.000Z',modified:'2026-12-18T07:00:00.000Z'};
const shared={rows:[row],coverageStart:'2026-11-02',revisionCoverageStart:'2026-11-02',checkedAt:'2026-12-24T02:45:00.000Z',coveredThrough:'2026-12-24T02:30:00.000Z',revisionCoveredThrough:'2026-12-24T02:20:17.500Z',edition:editionId};
const local={...shared,checkedAt:'2026-12-24T03:59:00.000Z',coveredThrough:'2026-12-24T03:54:05.000Z',revisionCoveredThrough:'2026-12-24T03:55:00.000Z'};
const archive=makeArchive({...shared,checkedAt:'2026-12-21T03:00:00.000Z',coveredThrough:'2026-12-20T16:00:00.000Z',revisionCoveredThrough:'2026-12-20T16:00:00.000Z'},'v1.8.0');
const jsonHash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const entry={week:archive.week,checkedAt:archive.snapshot.checkedAt,sha256:jsonHash(archive)};
const pinned={...shared,checkedAt:'2026-12-23T02:45:00.000Z',coveredThrough:'2026-12-23T02:30:00.000Z',revisionCoveredThrough:'2026-12-23T02:20:00.000Z'};
const pinnedId=jsonHash(pinned);
const legacy=shareLink(site,{days:7,week:'2026-12-21',sort:'priority',query:'',product:'ASA',severity:'',change:''},{...pinned,edition:pinnedId},null,Date.parse(pinned.checkedAt));
const legacyWeek=shareLink(site,{days:7,week:entry.week,sort:'priority',query:''},archive.snapshot,entry,Date.parse(archive.snapshot.checkedAt));
const deviceStub=`export function openDeviceChecker(snapshot,options){
  window.deviceCall={checkedAt:snapshot.checkedAt,options};
  document.querySelector('#device-single').hidden=Boolean(options?.batch);
  document.querySelector('#device-batch').hidden=!options?.batch;
  document.querySelector('#device-dialog').showModal();
}`;

async function fixture(page,useLocal=false){
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.clock.setFixedTime(now);
  await page.addInitScript(({useLocal,local})=>{
    window.print=()=>{};
    localStorage.setItem('psirt-personal-review-v1','{"fixture":true}');
    if(useLocal)localStorage.setItem('cisco-psirt-pages-report-v1',JSON.stringify(local));
  },{useLocal,local});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin==='https://raw.githubusercontent.com'&&url.pathname===new URL(CHECK_HISTORY_URL).pathname){
      return route.fulfill({json:[{edition:editionId,checkedAt:'2026-12-24T03:45:00.000Z',reason:'verified-current',runId:'1'}],headers:{'Access-Control-Allow-Origin':'*'}});
    }
    if(url.origin!==new URL(site).origin)return route.abort();
    switch(url.pathname){
      case '/': return route.fulfill({contentType:'text/html',body:html});
      case '/devices.js': return route.fulfill({contentType:'text/javascript',body:deviceStub});
      case '/data/advisories.json': return route.fulfill({json:{...shared,archives:[entry]}});
      case `/data/archives/${entry.week}.json`: return route.fulfill({json:archive});
      case `/data/archives/editions/${pinnedId}.json`: return route.fulfill({json:pinned});
    }
    const name=url.pathname.slice(1);
    const dir=/\.(js|css|svg|webp)$/.test(name)||name==='report-translation.mjs'?'ui/':'';
    return /^[a-z][a-z\d.-]+$/.test(name) ? route.fulfill({path:new URL('../'+dir+name,import.meta.url).pathname,contentType:/\.m?js$/.test(name)?'text/javascript':undefined}).catch(()=>route.abort()) : route.abort();
  });
  return errors;
}

const cutoff=(page,value)=>page.waitForFunction(value=>document.querySelector('#coverage-through')?.textContent.includes(value),value);

test('an in-flight archive blocks both exports and a failed archive explicitly labels the PDF as recalculated', {skip:!process.env.PSIRT_CHROME},async()=>{
  const browser=await chromium.launch({executablePath:process.env.PSIRT_CHROME});
  try{
    const page=await browser.newPage({reducedMotion:'reduce'});
    page.setDefaultTimeout(4000);
    await fixture(page);
    let release;
    const gate=new Promise(resolve=>{release=resolve;});
    await page.route(`**/data/archives/${entry.week}.json`,async route=>{await gate;await route.fulfill({status:503});});
    await page.goto(site);
    await page.locator('#archive-message').filter({hasText:'正在核對'}).waitFor();
    const pick=page.locator('#records article input').first();
    const blocked=await Promise.all([pick,page.locator('#select-page'),page.locator('#report-tools'),page.locator('#export-selected')].map(control=>control.isDisabled()));
    release();
    assert.deepEqual(blocked,[true,true,true,true]);
    await page.locator('#archive-message').filter({hasText:'最新資料重算'}).waitFor();
    await pick.check();
    assert.match(await page.locator('#report-selection').textContent(),/已選 1 則/);
    await page.locator('#report-tools').click();
    await page.locator('#report-content').getByText('資料版本：依最新資料重算',{exact:true}).waitFor();
    await page.locator('#save-report').click();
    assert.match(await page.locator('#report-print').textContent(),/資料版本：依最新資料重算/);
  }finally{await browser.close();}
});

test('pinned share opens on a fresh browser even if the latest snapshot fails; a good visit enables ordinary fallback', {skip:!process.env.PSIRT_CHROME},async()=>{
  const browser=await chromium.launch({executablePath:process.env.PSIRT_CHROME});
  try{
    const fresh=await browser.newPage({reducedMotion:'reduce'});
    fresh.setDefaultTimeout(3500);
    await fixture(fresh);
    await fresh.route('**/data/advisories.json',route=>route.fulfill({status:503}));
    await fresh.goto(legacy);
    await fresh.locator('#shared-view').waitFor();
    await cutoff(fresh,'2026-12-23 10:20:00');
    assert.ok(await fresh.locator('#device-open').isDisabled());
    assert.ok(await fresh.locator('#period-open').isDisabled());
    assert.equal(await fresh.locator('#startup-recovery').isVisible(),false);
    await fresh.goto(legacyWeek);
    await fresh.locator('#archive-info:visible').waitFor();
    await cutoff(fresh,'2026-12-20 23:59:59');
    assert.equal(await fresh.locator('#report-tools').isEnabled(),true);
    const warm=await browser.newPage({reducedMotion:'reduce'});
    warm.setDefaultTimeout(3500);
    await fixture(warm);
    await warm.goto(site);
    await warm.locator('#archive-info').waitFor();
    await warm.route('**/data/advisories.json',route=>route.fulfill({status:503}));
    await warm.reload();
    await warm.locator('#shared-cache-status').waitFor();
    await warm.locator('#archive-info').waitFor();
    assert.equal(await warm.locator('#startup-recovery').isVisible(),false);
  }finally{await browser.close();}
});

test('320px advanced filters open below always-available search and IME does not replace results before commit', {skip:!process.env.PSIRT_CHROME},async()=>{
  const browser=await chromium.launch({executablePath:process.env.PSIRT_CHROME});
  try{
    const page=await browser.newPage({viewport:{width:320,height:720},reducedMotion:'reduce'});
    page.setDefaultTimeout(3500);
    await fixture(page);
    await page.goto(site);
    await page.locator('#archive-info').waitFor();
    const search=page.locator('#search');
    const y=(await search.boundingBox()).y;
    await page.locator('#filter-toggle').click();
    await page.evaluate(()=>scrollTo(0,0));
    const [s,f]=await Promise.all([search.boundingBox(),page.locator('#more-filters').boundingBox()]);
    assert.ok(s.y<720 && f.y>s.y && Math.abs(s.y-y)<4);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320);
    await search.evaluate(e=>{
      e.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
      e.value='中文查詢';
      e.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true}));
    });
    assert.equal(await page.locator('#records article').count(),1);
    await search.dispatchEvent('compositionend');
    assert.equal(await page.locator('#record-count').textContent(),'明細命中 0／1 則');
    assert.equal(await page.locator('#total').textContent(),'1');
    await search.fill('');
    await page.locator('#records article input').first().check();
    await search.fill('無符合');
    assert.equal(await page.locator('#report-selection').textContent(),'已選 1 則 · 1 則不在目前篩選內');
    await page.locator('#export-selected').click();
    await page.locator('#selection-dialog[open]').waitFor();
    assert.match(await page.locator('#selection-note').textContent(),/本頁 0、其他頁 0、條件外 1/);
    assert.equal(await page.locator('#export-visible').isDisabled(),true);
  }finally{await browser.close();}
});

test('background check skips a known edition but verifies the snapshot when metadata changes', {skip:!process.env.PSIRT_CHROME},async()=>{
  const browser=await chromium.launch({executablePath:process.env.PSIRT_CHROME});
  try{
    const page=await browser.newPage({reducedMotion:'reduce'});
    page.setDefaultTimeout(3500);
    await fixture(page);
    let edition=editionId, snapshots=0;
    const newer={...shared,edition:'b'.repeat(64),checkedAt:'2026-12-24T03:59:00.000Z',coveredThrough:'2026-12-24T03:50:00.000Z',revisionCoveredThrough:'2026-12-24T03:45:00.000Z',archives:[entry]};
    await page.route('**/version.json',route=>route.fulfill({json:{edition}}));
    await page.route('**/data/advisories.json',route=>{
      snapshots++;
      return route.fulfill({json:edition===editionId?{...shared,archives:[entry]}:newer});
    });
    await page.goto(site);
    await page.locator('#archive-info').waitFor();
    const focus=async minutes=>{
      await page.clock.setFixedTime(now+minutes*60000);
      const response=page.waitForResponse('**/version.json');
      await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
      assert.ok((await response).ok());
    };
    await focus(2);
    await page.waitForLoadState('networkidle');
    assert.equal(snapshots,1);
    edition=newer.edition;
    await focus(4);
    await page.locator('#update-notice:visible').waitFor();
    assert.equal(snapshots,2);
    await cutoff(page,'2026-12-20 23:59:59');
  }finally{await browser.close();}
});

test('a failed manual refresh preserves the exact archive, filters, selection and PDF basis', {skip:!process.env.PSIRT_CHROME},async()=>{
  const browser=await chromium.launch({executablePath:process.env.PSIRT_CHROME});
  try {
    const page=await browser.newPage();
    await fixture(page);
    let release, requested;
    const gate=new Promise(resolve=>{release=resolve;});
    const request=new Promise(resolve=>{requested=resolve;});
    await page.route('https://sec.cloudapps.cisco.com/**',async route=>{requested();await gate;await route.abort();});
    try {
      await page.goto(site);
      await page.locator('#archive-info:visible').waitFor();
      await page.locator('#search').fill('synthetic');
      await page.locator('#records article input').first().check();
      const read=()=>page.evaluate(()=>({
        archive:!document.getElementById('archive-info').hidden,
        cutoff:document.getElementById('coverage-through').textContent,
        period:document.getElementById('period').textContent,
        search:document.getElementById('search').value,
        rows:[...document.querySelectorAll('#records article')].map(record=>[record.querySelector('a').href,record.querySelector('input').checked])
      }));
      const before=await read();
      await page.locator('#refresh').click();
      await request;
      const during=await read();
      release();
      await page.locator('#refresh-result[data-state="error"]').waitFor({timeout:18000});
      assert.deepEqual(during,before);
      assert.deepEqual(await read(),before);
      await page.locator('#report-tools').click();
      await page.locator('#report-content').getByText('資料版本：發布時封存',{exact:true}).waitFor();
      assert.ok((await page.locator('#report-content').textContent()).includes(before.cutoff));
    } finally { release(); }
  } finally { await browser.close(); }
});

test('warm startup skips the listing when the manifest confirms the cached edition', {skip:!process.env.PSIRT_CHROME},async()=>{
  const browser=await chromium.launch({executablePath:process.env.PSIRT_CHROME});
  try {
    const page=await browser.newPage();
    await fixture(page);
    await page.goto(site);
    await page.locator('#archive-info:visible').waitFor();
    let listing=0, manifests=0;
    await page.route('**/data/advisories.json',route=>{
      listing++;
      return route.fulfill({json:{...shared,archives:[entry]}});
    });
    await page.route('**/version.json',route=>{manifests++;return route.fulfill({json:{edition:editionId}});});
    await page.reload();
    await page.locator('#archive-info:visible').waitFor();
    await page.waitForLoadState('networkidle');
    assert.deepEqual({listing,manifests},{listing:0,manifests:1});
    assert.equal(await page.locator('#shared-cache-status').isVisible(),false);
    assert.equal(await page.locator('#update-notice').isVisible(),false);
  } finally { await browser.close(); }
});

test('attachment preparation offers a local PDF exit without opening a draft', {skip:!process.env.PSIRT_CHROME},async()=>{
  const browser=await chromium.launch({executablePath:process.env.PSIRT_CHROME});
  try {
    const page=await browser.newPage({viewport:{width:320,height:720}});
    await fixture(page);
    await page.route('**/outlook-client.mjs',route=>route.fulfill({contentType:'text/javascript',body:`
      export const connectOutlook=async()=>"fixture";
      export async function openOutlook(){window.draftOpened=true;}
    `}));
    await page.route('**/dashboard-pdf.mjs',route=>route.fulfill({contentType:'text/javascript',body:`
      export async function generateDashboardPdf(){await new Promise(resolve=>{window.finishAttachment=resolve;});return new TextEncoder().encode("%PDF-1.4 synthetic");}
    `}));
    await page.goto(site);
    await page.locator('#report-tools:enabled').click();
    await page.locator('#email-report').click();
    await page.waitForFunction(()=>typeof window.finishAttachment==='function');
    assert.match(await page.locator('#email-attachment-status').textContent(),/首次.*稍候/);
    await page.locator('#email-save-pdf').click();
    await page.evaluate(()=>window.finishAttachment());
    assert.match(await page.locator('#report-print').textContent(),/Cisco PSIRT 儀表板報告/);
    assert.equal(await page.evaluate(()=>window.draftOpened),undefined);
    await page.evaluate(()=>window.dispatchEvent(new Event('afterprint')));
    assert.equal(await page.evaluate(()=>document.activeElement.id),'save-report');
  } finally { await browser.close(); }
});

test('a slow reopen shows the stored snapshot before the response; a newer snapshot requires Apply', {skip:!process.env.PSIRT_CHROME},async()=>{
  const browser=await chromium.launch({executablePath:process.env.PSIRT_CHROME});
  try{
    const page=await browser.newPage({reducedMotion:'reduce'});
    page.setDefaultTimeout(4000);
    await fixture(page);
    await page.goto(site);
    await page.locator('#archive-info:visible').waitFor();
    const next={...local,edition:'b'.repeat(64),archives:[entry],rows:[row,{...row,id:'cisco-sa-cached-new-efgh5678',title:'New shared advisory',published:'2026-12-24T01:00:00.000Z',modified:'2026-12-24T01:00:00.000Z'}]};
    let release, requested;
    const gate=new Promise(resolve=>{release=resolve;});
    const request=new Promise(resolve=>{requested=resolve;});
    await page.route('**/data/advisories.json',async route=>{requested();await gate;await route.fulfill({json:next}).catch(()=>{});});
    try {
      await page.reload({waitUntil:'domcontentloaded'});
      await request;
      await page.locator('#shared-cache-status:visible').waitFor();
      await page.locator('[data-range="14"]').click();
      await cutoff(page,'2026-12-24 10:20:17');
      await page.locator('#records article input').first().check();
      await page.locator('#report-tools').click();
      await page.locator('#report-content').getByText(/資料涵蓋至 2026-12-24 10:20:17/).waitFor();
      release();
      await page.locator('#update-notice:visible').waitFor();
      await cutoff(page,'2026-12-24 10:20:17');
      assert.equal(await page.locator('#total').textContent(),'1');
      await page.keyboard.press('Escape');
      assert.ok(await page.locator('#records article input').first().isChecked());
      await page.locator('#apply-update').click();
      await cutoff(page,'2026-12-24 11:54:04');
      assert.equal(await page.locator('#total').textContent(),'2');
      assert.match(await page.locator('#report-selection').textContent(),/已選 1 則/);
      assert.equal(await page.locator('#shared-cache-status').isVisible(),false);
    } finally { release(); }
  }finally{await browser.close();}
});

test('confirming the same cached edition preserves the current row and keyboard focus', {skip:!process.env.PSIRT_CHROME},async()=>{
  const browser=await chromium.launch({executablePath:process.env.PSIRT_CHROME});
  try{
    const page=await browser.newPage({reducedMotion:'reduce'});
    page.setDefaultTimeout(4000);
    await fixture(page);
    await page.goto(site);
    await page.locator('#archive-info:visible').waitFor();
    let release;
    const gate=new Promise(resolve=>{release=resolve;});
    await page.route('**/data/advisories.json',async route=>{await gate;await route.fulfill({json:{...shared,archives:[entry]}}).catch(()=>{});});
    try {
      await page.reload({waitUntil:'domcontentloaded'});
      await page.locator('#shared-cache-status:visible').waitFor();
      await page.locator('[data-range="14"]').click();
      const selection=page.locator('#records article input').first();
      await selection.check();
      await selection.focus();
      release();
      await page.locator('#shared-cache-status').waitFor({state:'hidden'});
      assert.ok(await selection.isChecked());
      assert.ok(await selection.evaluate(input=>document.activeElement===input));
      assert.equal(await page.locator('#update-notice').isVisible(),false);
    } finally { release(); }
  }finally{await browser.close();}
});

test('archive confirmation unlocks selection and retains prior choices only on the same archive', {skip:!process.env.PSIRT_CHROME},async()=>{
  const browser=await chromium.launch({executablePath:process.env.PSIRT_CHROME});
  try{
    const page=await browser.newPage({reducedMotion:'reduce'});
    page.setDefaultTimeout(4000);
    await fixture(page);
    let release;
    const gate=new Promise(resolve=>{release=resolve;});
    await page.route(`**/data/archives/${entry.week}.json`,async route=>{await gate;await route.fulfill({json:archive}).catch(()=>{});});
    try {
      await page.goto(site);
      await page.locator('#selection-wait:visible').waitFor();
      assert.equal(await page.locator('#records article input').first().isDisabled(),true);
      release();
      await page.locator('#archive-info:visible').waitFor();
      const pick=page.locator('#records article input').first();
      await pick.check();
      await page.locator('[data-range="14"]').click();
      assert.equal(await pick.isChecked(),false);
      await page.locator('#period-open').click();
      await page.locator('#period-recent').click();
      await page.locator('#archive-info:visible').waitFor();
      assert.equal(await pick.isChecked(),true);
    } finally { release(); }
  }finally{await browser.close();}
});

test('narrow preview groups scope and returns keyboard focus after printing without changing print text', {skip:!process.env.PSIRT_CHROME},async()=>{
  const browser=await chromium.launch({executablePath:process.env.PSIRT_CHROME});
  try{
    const page=await browser.newPage({viewport:{width:390,height:844},reducedMotion:'reduce'});
    await fixture(page);
    await page.goto(site);
    await page.locator('#archive-info:visible').waitFor();
    await page.locator('#report-tools').focus();
    await page.keyboard.press('Enter');
    await page.locator('#report-preview[open]').waitFor();
    const counts=page.locator('#report-content .report-scope-counts');
    assert.equal(await counts.locator('span:not(.report-count-gap)').count(),3);
    assert.match(await page.locator('#report-content .report-scope').innerText(),/資料版本：發布時封存/);
    await page.locator('#save-report').focus();
    await page.keyboard.press('Enter');
    const paper=page.locator('#report-print');
    assert.equal(await paper.textContent(),await page.locator('#report-content').textContent());
    assert.match(await paper.textContent(),/全級別 1 則　符合篩選 1 則公告　明細顯示 1 則/);
    await page.evaluate(()=>window.dispatchEvent(new Event('afterprint')));
    assert.equal(await page.evaluate(()=>document.activeElement.id),'save-report');
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'report-tools');
  }finally{await browser.close();}
});

async function verifyDevice(page,button,expected){
  await page.locator(button).click();
  const dialog=page.locator('#device-dialog[open]');
  await dialog.waitFor();
  assert.deepEqual(await page.evaluate(()=>window.deviceCall),expected);
  if(expected.options.batch){
    for(const selector of ['#device-import','#device-inventory-example','#device-import-status']){
      assert.equal(await dialog.locator(selector).isVisible(),true,selector+' should be visible in empty batch mode');
    }
    assert.equal(await dialog.locator('#device-single').isVisible(),false);
  }
  await dialog.getByRole('button',{name:'關閉',exact:true}).click();
  assert.equal(await page.evaluate(()=>document.activeElement.id),button.slice(1));
}

test('one-click dashboard preview and device buttons use the exact snapshot and time range', {skip:!process.env.PSIRT_CHROME},async()=>{
  const browser=await chromium.launch({executablePath:process.env.PSIRT_CHROME,headless:true});
  try{
    const page=await browser.newPage({viewport:{width:390,height:844},reducedMotion:'reduce',timezoneId:'America/Los_Angeles'});
    page.setDefaultTimeout(3500);
    const errors=await fixture(page);
    await page.goto(site);
    await page.locator('#archive-info').waitFor();
    await cutoff(page,'2026-12-20 23:59:59');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
    await page.locator('#report-tools').click();
    await page.locator('#report-preview[open]').waitFor();
    const label=await page.locator('#coverage-through').textContent();
    assert.ok((await page.locator('#report-content').textContent()).includes(label));
    assert.match(await page.locator('#report-content').textContent(),/資料版本：發布時封存/);
    assert.ok(await page.locator('#email-report').isVisible());
    await page.locator('#save-report').click();
    assert.ok((await page.locator('#report-print').textContent()).includes(label));
    await page.evaluate(()=>window.dispatchEvent(new Event('afterprint')));
    await page.locator('#close-report').click();
    await page.locator('#search').focus();
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'sort');
    await page.locator('#device-open').focus();
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'device-delta-open');
    await verifyDevice(page,'#device-delta-open',{checkedAt:shared.checkedAt,options:{source:'最新共用資料',outsidePeriod:true,batch:true}});
    await page.locator('#period-open').click();
    await page.locator('#period-current').click();
    await cutoff(page,'2026-12-24 10:20:17');
    assert.equal(await page.locator('#warning').isVisible(),false);
    assert.equal(await page.locator('#comparison-note').count(),0);
    assert.ok(await page.locator('#metrics .unconfirmed').count());
    await page.locator('#search').fill('PRIVATE-SEARCH-PLACEHOLDER');
    await page.locator('#report-tools').click();
    const customer=page.locator('#report-content');
    await customer.getByText('明細已套用關鍵字篩選',{exact:false}).waitFor();
    assert.match(await customer.innerText(),/僅統計已收錄公告/);
    assert.doesNotMatch(await customer.innerText(),/PRIVATE-SEARCH-PLACEHOLDER|所選期間尚未完整核對|共用週報待更新|前期資料待核對/);
    await page.locator('#close-report').click();
    await page.locator('#clear-search').click();
    await page.locator('#verified-check').waitFor();
    assert.match(await page.locator('#verified-check').textContent(),/^最近確認 .+（無變更）$/);
    assert.equal(await page.locator('#coverage-through').textContent(),'資料涵蓋至 2026-12-24 10:20:17（台灣時間）');
    await verifyDevice(page,'#device-open',{checkedAt:shared.checkedAt,options:{source:'最新共用資料',outsidePeriod:false}});
    assert.equal(await page.evaluate(()=>localStorage.getItem('psirt-personal-review-v1')),'{"fixture":true}');
    assert.deepEqual(errors,[]);
    await page.close();

    const cached=await browser.newPage({reducedMotion:'reduce'});
    cached.setDefaultTimeout(3500);
    const cachedErrors=await fixture(cached,true);
    await cached.goto(legacy);
    await cached.locator('#shared-view').waitFor();
    assert.match(await cached.locator('#shared-label').textContent(),/^分享檢視/);
    await cutoff(cached,'2026-12-23 10:20:00');
    await verifyDevice(cached,'#device-open',{checkedAt:local.checkedAt,options:{source:'本機查核資料',outsidePeriod:true}});
    await cached.locator('#leave-share').click();
    await cutoff(cached,'2026-12-24 11:54:04');
    await verifyDevice(cached,'#device-open',{checkedAt:local.checkedAt,options:{source:'本機查核資料',outsidePeriod:false}});
    assert.deepEqual(cachedErrors,[]);
  }finally{await browser.close();}
});

test('labelled date filters reach a year back on mobile without reporting unverified history as zero', {skip:!process.env.PSIRT_CHROME},async()=>{
  const browser=await chromium.launch({executablePath:process.env.PSIRT_CHROME});
  try{
    const page=await browser.newPage({viewport:{width:320,height:720},isMobile:true,hasTouch:true,timezoneId:'America/Los_Angeles'});
    page.setDefaultTimeout(6500);
    await fixture(page);
    await page.goto(site);
    await page.getByRole('group',{name:'篩選天數',exact:true}).getByRole('button',{name:'近 30 天'}).click();
    await page.getByRole('button',{name:'選擇日期區間'}).click();
    const jump=page.getByLabel('跳至年月');
    await jump.focus();
    await jump.selectOption('2025-12');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'period-jump');
    await page.locator('[data-day="2025-12-24"]').click();
    await jump.selectOption('2026-01');
    await page.locator('[data-day="2026-01-03"]').click();
    await page.locator('#period-apply').click();
    assert.equal(await page.evaluate(()=>document.activeElement.id),'period-open');
    assert.match(await page.locator('#period').textContent(),/^2025-12-24 至 2026-01-03/);
    assert.equal(await page.locator('#total').textContent(),'—');
    assert.match(await page.locator('#coverage-through').innerText(),/此期間早於已查核範圍/);
    await page.locator('#report-tools').click();
    await page.locator('#report-preview:modal').waitFor();
    assert.match(await page.locator('#report-content').textContent(),/2025-12-24 至 2026-01-03.*僅統計已收錄公告/s);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320);
  }finally{await browser.close();}
});

test('calendar spans months, reopens exact archives, and search and filter chips keep their scope and focus', {skip:!process.env.PSIRT_CHROME},async()=>{
  const browser=await chromium.launch({executablePath:process.env.PSIRT_CHROME,headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce',timezoneId:'America/Los_Angeles'});
    page.setDefaultTimeout(6000);
    const errors=await fixture(page);
    await page.goto(site);
    await page.locator('#archive-info').waitFor();
    const previous=await page.locator('#period').textContent();
    const picker=page.locator('#period-dialog');
    const day=key=>picker.locator(`[data-day="${key}"]`);
    const click=id=>page.locator(id).click();
    await click('#period-open');
    await day('2026-12-18').click();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#period').textContent(),previous);
    assert.equal(await page.evaluate(()=>document.activeElement.id),'period-open');

    await click('#period-open');
    await click('#period-prev');
    await day('2026-11-30').click();
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.evaluate(()=>document.activeElement.dataset.day),'2026-12-01');
    await day('2026-12-18').click();
    await click('#period-apply');
    assert.match(await page.locator('#period').textContent(),/^2026-11-30 至 2026-12-18/);
    assert.equal(await page.locator('#archive-info').isVisible(),false);
    await click('#report-tools');
    await page.locator('#report-preview:modal').waitFor();
    assert.match(await page.locator('#report-content').textContent(),/2026-11-30 至 2026-12-18/);
    await click('#close-report');
    const row=page.locator('#records article').first();
    assert.equal(await row.locator('.record-meta + h3').textContent(),'Synthetic Cisco advisory');
    assert.equal(await row.locator('h3 + .record-products a.source-link').count(),1);
    await page.locator('#records article input').first().check();
    await page.locator('#search').fill('not matched');
    assert.equal(await page.locator('#record-count').textContent(),'明細命中 0／1 則');
    assert.equal(await page.locator('#total').textContent(),'1');
    await click('#clear-search');
    assert.ok(await page.locator('#records article input').first().isChecked());
    assert.equal(await page.evaluate(()=>document.activeElement.id),'search');

    await page.locator('#product').selectOption('ASA');
    const chip=page.getByRole('button',{name:'移除篩選 ASA'});
    await chip.click();
    assert.equal(await page.evaluate(()=>document.activeElement.id),'product');
    await page.setViewportSize({width:390,height:844});
    await click('#filter-toggle');
    await page.locator('#product').selectOption('ASA');
    await click('#filter-toggle');
    await chip.click();
    assert.equal(await page.evaluate(()=>document.activeElement.id),'filter-toggle');

    await click('#period-open');
    assert.ok(await day('2026-12-25').isDisabled());
    await day('2026-12-14').click();
    await day('2026-12-20').click();
    assert.match(await page.locator('#period-selection').textContent(),/封存週報/);
    await click('#period-apply');
    await page.locator('#archive-info').waitFor();
    await cutoff(page,'2026-12-20 23:59:59');
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});
