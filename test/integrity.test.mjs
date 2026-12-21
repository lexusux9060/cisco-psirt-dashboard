import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fetchCiscoListing, readSnapshot } from '../cisco-listing.mjs';
import { advisoryReport, fetchAdvisoryReport, checkReport, loadReportBatch } from '../advisory-report.mjs';
import { summarize, updatePending } from '../summary.mjs';

const at = '2026-12-09T10:00:26.000Z';
const row = {
  id:'cisco-sa-hardening-iosxe-V8NMuMZJ', title:'Cisco IOS XE Software',
  impact:'High', published:at, modified:at, products:['IOS XE'], cves:[]
};
const report = {
  coverageStart:'2026-12-01', revisionCoverageStart:'2026-12-01', rows:[row],
  checkedAt:at, coveredThrough:at, revisionCoveredThrough:at
};
const item = {
  identifier:row.id, title:row.title, firstPublished:at, lastPublished:at,
  severity:'High', cve:'CVE-2026-1234 cve-2026-1234'
};
const state = { week:'2026-12-07', days:7, sort:'risk' };

test('search preserves advisory identifiers while normalizing product aliases', () => {
  for (const query of [row.id, row.id.toUpperCase(), 'cisco-sa-hardening-iosxe', 'IOS-XE', 'ios xe']) {
    assert.equal(summarize(readSnapshot(report), {...state, query}, Date.parse('2026-12-15')).matching.length, 1);
  }
});

test('the previous missed weekly update remains overdue until the next Monday deadline', () => {
  const now = Date.parse('2026-12-14T07:59:59+08:00');
  assert.equal(updatePending({revisionCoveredThrough:'2026-12-06T00:00:00Z'}, now), true);
  assert.equal(updatePending(report, now), true);
  assert.equal(updatePending({...report,coverageStart:'2026-11-30',revisionCoverageStart:'2026-11-30'}, now), false);
});

test('snapshot validity covers timestamps, record fields, original Cisco links and legacy dates', async () => {
  const saved = JSON.parse(await readFile(new URL('../data/advisories.json', import.meta.url)));
  assert.ok(readSnapshot(saved).rows.length);
  for (const invalid of [{checkedAt:'x'}, {coverageStart:'2026-02-31'}, {rows:[]}, {checkedAt:'2026-11-02'}]) {
    assert.throws(() => readSnapshot({...report, ...invalid}));
  }
  for (const invalid of [{title:''}, {cves:[false]}, {products:'ASA'}, {impact:'???'}, {modified:'x'}, {id:'bad'}]) {
    assert.throws(() => readSnapshot({...report, rows:[{...row,...invalid}]}));
  }
  const [safe] = readSnapshot({...report, rows:[{...row, modified:undefined, url:'https://example.org'}]}).rows;
  assert.equal(safe.modified, at);
  assert.equal(new URL(safe.url).hostname, 'sec.cloudapps.cisco.com');
});

test('truncated pages cannot advance coverage without a valid total or crossing the cutoff', async () => {
  for (const totalCount of [null, 0, false, '', '2', -1, '1.1', undefined]) {
    await assert.rejects(fetchCiscoListing(report, async () => Response.json([{...item,totalCount}]),{wait:async()=>{}}));
  }
  const result = await fetchCiscoListing(report, async () => Response.json([{...item,totalCount:'1'}]));
  assert.deepEqual(result.rows[0].cves, ['CVE-2026-1234']);
});

test('listing detects overlapping, reordered and inconsistent pages', async () => {
  const first = Array.from({length:100}, (_,i) => ({...item,identifier:'cisco-sa-'+i,totalCount:101}));
  for (const second of [first[0], {...item,totalCount:101,lastPublished:'2026-12-10'}, {...item,totalCount:100}]) {
    await assert.rejects(fetchCiscoListing(report, async url =>
      Response.json(new URL(url).searchParams.get('offset') === '0' ? first : [second]),{wait:async()=>{}}));
  }
});

function documentAt(revision) {
  return {document:{title:row.title, tracking:{
    id:row.id, initial_release_date:at, current_release_date:revision
  }}};
}
test('a PDF cannot combine invalid, older or newer revisions with the selected row', async () => {
  for (const revision of [undefined, 'invalid', '2026-12-09T09:59Z', '2026-12-09T10:01Z']) {
    assert.throws(() => advisoryReport(documentAt(revision),row));
  }
  let requests = 0;
  const detail = await fetchAdvisoryReport(row, async () =>
    Response.json(documentAt(++requests === 1 ? 'invalid' : '2026-12-09T10:00Z')));
  assert.equal(requests,2);
  assert.equal(detail.published,at);
});

test('PDF distinguishes a supplied negative statement, missing fields and failed requests',()=>{
  const good = {summary:['Summary'],workarounds:['There are no workarounds.'],fixedSoftware:['Release']};
  const result = checkReport([good,{...good,workarounds:['  '],fixedSoftware:[]},null,null],[null,null,'revision','timeout']);
  assert.deepEqual([result.present,result.total,result.retry],[4,12,[2,3]]);
  assert.equal(result.issues[0],'');
  assert.match(result.issues[1],/Workarounds.*Fixed Software/);
  assert.match(result.issues[2],/版本/);
  assert.match(result.issues[3],/逾時/);
});

test('retry fetches only failed official documents in selection order and stops on cancel',async()=>{
  const rows = [row,{...row,id:'cisco-sa-retry-aabbccdd'}];
  const controller = new AbortController();
  const urls = [];
  let retry = false;
  const fetcher = async url=>{
    urls.push(String(url));
    const second = String(url).includes('retry-');
    const doc = documentAt(second && !retry ? '2026-12-09T10:01Z' : at);
    if (second) doc.document.tracking.id = rows[1].id;
    return Response.json(doc);
  };
  const run = indices=>loadReportBatch(rows,indices,controller.signal,()=>{},fetcher);
  const batch = await run([0,1]);
  assert.ok(batch[0].detail);
  assert.equal(batch[1].error,'revision');
  retry = true;
  const check = checkReport(batch.map(x=>x.detail),batch.map(x=>x.error));
  const [recovered] = await run(check.retry);
  assert.ok(recovered.detail);
  assert.equal(urls.filter(url=>url.includes('hardening')).length,1);
  assert.equal(urls.filter(url=>url.includes('retry-')).length,3);
  controller.abort();
  await assert.rejects(run([0]),{name:'AbortError'});
  assert.equal(urls.length,4);
});
