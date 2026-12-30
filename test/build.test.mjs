import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { extname } from 'node:path';
import { promisify } from 'node:util';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readSnapshot } from '../cisco-listing.mjs';
import { dayMs, localKey } from '../summary.mjs';
import { parseInventory } from '../devices.mjs';
import { chromium } from 'playwright-core';

test('offline Pages build verifies the release without changing the input checkout', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'psirt-release-'));
  t.after(() => rm(temp, {recursive:true, force:true}));
  await mkdir(join(temp, 'data'));
  const files = ['ui', 'VERSION', 'outlook-bridge.pyw', 'outlook-client.mjs', 'dashboard-pdf.mjs', 'email-draft.mjs', 'report-data.mjs', 'share.mjs', 'archives.mjs', 'build-pages.mjs', 'summary.mjs', 'catalog.mjs',
    'evidence.mjs', 'risk.mjs','health.mjs','openvuln.mjs','devices.mjs', 'advisory-report.mjs', 'cisco-listing.mjs', 'data/advisories.json', 'data/archives'];
  await Promise.all(files.map(name => cp(new URL('../' + name, import.meta.url), join(temp, name), {recursive:true})));
  const { buildPages } = await import(pathToFileURL(join(temp, 'build-pages.mjs')));
  const saved = await readFile(join(temp, 'data/advisories.json'), 'utf8');
  const report = readSnapshot(JSON.parse(saved));
  const [first] = report.rows;
  const historicalDate = new Date(Date.now()-340*dayMs).toISOString();
  const historicalId = 'cisco-sa-iosxe_infodis-fixture1';
  const listing = [{identifier:first.id, title:first.title, severity:first.impact,
    firstPublished:first.published, lastPublished:first.modified, cve:first.cves.join(','), totalCount:2},
    {identifier:historicalId,title:'Cisco synthetic backfill advisory',severity:'High',firstPublished:historicalDate,lastPublished:historicalDate}];
  const respond = async url => url.includes('publicationService.x')
    ? Response.json(listing) : new Response(null, {status:503});
  const dependencies = new URL('../node_modules/',import.meta.url);
  await assert.rejects(buildPages(async () => Response.json([]), {wait:async()=>{}},dependencies));
  assert.equal(await readFile(join(temp, 'data/advisories.json'), 'utf8'), saved);
  await buildPages(respond,{},dependencies);
  const output = name => readFile(join(temp, 'dist/pages', name), 'utf8');
  const html = await output('index.html');
  const script = html.match(/<script>([\s\S]+?)<\/script>/)[1];
  const hash = createHash('sha256').update(script).digest('base64');
  assert.ok(html.includes("script-src 'self' 'sha256-" + hash + "'"));
  assert.ok(/id="records-scroll"[^>]*role="region"[^>]*tabindex="0"/.test(html), 'The announcement list must provide a keyboard-accessible scroll region.');
  assert.ok(/id="previous"[^>]*aria-controls="records-scroll"/.test(html) && /id="next"[^>]*aria-controls="records-scroll"/.test(html), 'Pagination must target the announcement region.');
  assert.ok(!html.includes('id="compact-view"')&&!html.includes('id="select-mode"'),'Selection and detail controls must be directly available');
  for (const days of [7,14,30,90]) assert.ok(html.includes(`data-range="${days}"`), 'Quick time ranges must be available in the generated site.');
  for (const asset of ['dashboard.js', 'worklist.js', 'devices.js','devices.mjs','risk.mjs','health.mjs','evidence.mjs', 'reports.js', 'outlook-bridge.pyw', 'outlook-client.mjs', 'dashboard-pdf.mjs', 'email-draft.mjs', 'pdfmake.min.js', 'NotoSansTC-Regular.ttf', 'pdfmake-LICENSE.txt', 'NotoSansTC-LICENSE.txt', 'report-data.mjs', 'share.mjs', 'report-translation.mjs', 'zh-Hant.json',
    'zh-Hant-auto.json', 'advisory-report.mjs', 'styles.css', 'reports.css']) {
    assert.ok((await output(asset)).length > 0);
  }
  for(const retired of ['tools.js','workbook.mjs'])await assert.rejects(output(retired),{code:'ENOENT'});
  assert.ok(JSON.parse(await output('data/editions.json')).length);
  assert.ok(Object.values(JSON.parse(await output('data/revisions.json'))).every(entries=>entries.length>0));
  assert.equal(JSON.parse(await output('data/update-health.json'))[0].retries.length,0);
  const outputReport = readSnapshot(JSON.parse(await output('data/advisories.json')));
  const manifest=JSON.parse(await output('version.json'));
  assert.equal(manifest.version,(await readFile(join(temp,'VERSION'),'utf8')).trim());
  assert.equal(manifest.edition,outputReport.edition);
  const exampleName='device-inventory-example.csv';
  const example=await readFile(join(temp,'dist/pages',exampleName));
  assert.equal(example.toString('utf8'),'\ufeffplatform,version,model\nASA,9.20.3.4,\nIOS-XE,17.12.4,Catalyst 9300\n');
  assert.deepEqual(parseInventory(example.toString('utf8')),[
    {platform:'ASA',version:'9.20.3.4',model:''},
    {platform:'IOS-XE',version:'17.12.4',model:'Catalyst 9300'},
  ]);
  assert.equal(manifest.assetHashes[exampleName],createHash('sha256').update(example).digest('hex'));
  for(const [name,hash] of Object.entries(manifest.assetHashes))assert.equal(createHash('sha256').update(await readFile(join(temp,'dist/pages',name))).digest('hex'),hash);
  assert.equal(outputReport.rows.length, report.rows.length+1);
  assert.ok(outputReport.rows.some(row=>row.id===historicalId));
  assert.ok(outputReport.coverageStart<=localKey(Date.now()-366*dayMs));
  assert.equal(outputReport.revisionCoverageStart,report.revisionCoverageStart);
  assert.ok(outputReport.archives.length >= 1);
  for (const entry of outputReport.archives) {
    const archive = await output('data/archives/' + entry.week + '.json');
    assert.equal(createHash('sha256').update(archive).digest('hex'),entry.sha256);
  }
  const editionPath = 'data/archives/editions/'+outputReport.edition+'.json';
  const edition = await output(editionPath);
  assert.equal(createHash('sha256').update(edition).digest('hex'),outputReport.edition);
  assert.deepEqual(JSON.parse(edition).rows,outputReport.rows);
  assert.equal(JSON.parse(edition).archives,undefined);
  const firstIndex = outputReport.archives;
  await buildPages(respond,{},dependencies);
  const rebuilt=JSON.parse(await output('data/advisories.json'));
  assert.deepEqual(rebuilt.archives, firstIndex);
  assert.equal(rebuilt.revisionCoverageStart,report.revisionCoverageStart);
  assert.equal(await output(editionPath),edition);
  if (process.env.PSIRT_CHROME) await verifyHome(temp, process.env.PSIRT_CHROME);
});

// Exercise the generated page locally. Only serve the built assets, never the checkout.
async function verifyHome(temp, chrome) {
  const types = {'.mjs':'text/javascript', '.js':'text/javascript', '.css':'text/css',
    '.json':'application/json', '.html':'text/html', '.png':'image/png', '.webp':'image/webp', '.svg':'image/svg+xml'};
  const server = createServer(async (req, res) => {
    const name = req.url === '/' ? 'index.html' : req.url.slice(1);
    const mime = types[extname(name)];
    if (!mime || (!/^[\w.-]+$/.test(name) && name !== 'data/advisories.json')) {
      res.writeHead(404).end();
      return;
    }
    try {
      const bytes = await readFile(join(temp, 'dist/pages', name));
      res.writeHead(200, {'Content-Type':mime}).end(bytes);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const url='http://127.0.0.1:' + server.address().port + '/';
  try {
    const {stdout} = await promisify(execFile)(chrome, [
      '--headless', '--disable-background-networking', '--no-first-run', '--dump-dom',
      '--user-data-dir=' + join(temp, 'profile'), '--virtual-time-budget=5000',
      url
    ], {timeout:30000, windowsHide:true});
    assert.ok(stdout.includes('<div id="dashboard">'), 'Dashboard did not finish loading');
    assert.equal(stdout.match(/class="metric"/g)?.length, 5);
    assert.ok(stdout.includes('class="scope-flow single-count"'), 'Equal dashboard counts should collapse');
    assert.ok(stdout.includes('class="search-dot"'), 'Trend preview was not initialized');
    assert.ok(stdout.includes('value="Secure Email"'), 'Expanded product catalog was not loaded');
    assert.ok(stdout.includes('class="advisory"') || stdout.includes('class="empty"'), 'List did not render');
    const browser=await chromium.launch({headless:true,executablePath:chrome});
    try {
      const page=await browser.newPage();
      page.setDefaultTimeout(5000);
      await page.route('**/period-picker.js',route=>route.fulfill({status:404,body:'missing'}));
      await page.goto(url);
      await page.locator('#startup-recovery:visible').waitFor();
      assert.equal(await page.locator('#skeleton').isVisible(),false);
      await page.unroute('**/period-picker.js');
      await page.locator('#startup-recovery a[href="./"]').first().click();
      await page.locator('#dashboard:visible').waitFor();
      assert.equal(await page.locator('#startup-recovery').isVisible(),false);
      await page.route('**/version.json',route=>route.fulfill({status:503,body:'unavailable'}));
      await page.route('**/data/advisories.json',route=>route.fulfill({status:503,body:'unavailable'}));
      await page.reload();
      await page.locator('#shared-cache-status:visible').waitFor();
      await page.locator('#update-notice:visible').waitFor();
      assert.equal(await page.locator('#dashboard').isVisible(),true);
      assert.equal(await page.locator('#skeleton').isVisible(),false);
      const cold=await browser.newPage();
      await cold.route('**/data/advisories.json',route=>route.fulfill({status:503,body:'unavailable'}));
      await cold.goto(url);
      await cold.locator('#startup-recovery:visible').waitFor({timeout:5000});
      assert.equal(await cold.locator('#skeleton').isVisible(),false);
      await cold.close();
      const delayed=await browser.newPage();
      await delayed.clock.install();
      let reachedModule;
      const moduleRequested=new Promise(resolve=>{reachedModule=resolve;});
      await delayed.route('**/period-picker.js',async route=>{
        reachedModule();
        await delayed.waitForEvent('close');
      });
      await delayed.goto(url,{waitUntil:'commit'});
      await moduleRequested;
      await delayed.clock.fastForward(21000);
      assert.ok(await delayed.locator('#startup-recovery').isVisible());
      assert.equal(await delayed.locator('#startup-loading').isVisible(),false);
      await delayed.close();
      const noJS=await browser.newPage({javaScriptEnabled:false});
      await noJS.goto(url);
      assert.ok(await noJS.locator('noscript').getByText(/JavaScript/).isVisible());
    } finally { await browser.close(); }
  } finally {
    server.close();
  }
}
