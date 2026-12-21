import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tagsFor, advisoryUrl, canonicalProducts } from '../catalog.mjs';
import { mergeCiscoListing, normalizeReport, fetchCiscoProductDetails } from '../cisco-listing.mjs';
import { displayCount, isoStart, inPeriod, summarize, updatePending } from '../summary.mjs';

const week = '2026-12-07';
const start = isoStart(week);
const end = isoStart('2026-12-14');
const checkedAt = new Date(end + 8 * 3600000).toISOString();
const published = new Date(start).toISOString();
const sample = {
  id: 'cisco-sa-example', title: 'Cisco IOS XE Software', products: ['IOS XE'],
  impact: 'High', cves: ['CVE-2026-12345'], published, modified: published
};
const baseline = {
  rows: [], checkedAt, coverageStart: '2026-11-01', revisionCoverageStart: '2026-11-01',
  revisionCoveredThrough: checkedAt, coveredThrough: checkedAt
};
const state = { week, days: 7, query: '', sort: 'risk' };

test('Taipei week is half-open and the latest activity is counted once', () => {
  const old = new Date(start - 1000).toISOString();
  const later = new Date(end - 1).toISOString();
  const rows = [
    { ...sample, modified: later },
    { ...sample, id: 'cisco-sa-old', published: old },
    { ...sample, id: 'cisco-sa-next', published: checkedAt, modified: checkedAt }
  ];
  const report = normalizeReport({ ...baseline, rows: [...rows, rows[0]] });
  const view = summarize(report, state, end);
  assert.deepEqual([view.first, view.revised, view.selected.length], [1, 1, 2]);
  assert.equal(view.selected[0].activity, end - 1);
  assert.equal(inPeriod([{...sample, published: old, modified: new Date(end).toISOString()}], start, end).length, 0);
  assert.equal(summarize(report, {...state, change:'修訂'}, end).selected[0].id, 'cisco-sa-old');
  assert.equal(displayCount(0, false), '—');
  assert.equal(displayCount(0, true), '0');
});

test('IOS-XE aliases match old labels and search without creating a standalone IOS tag', () => {
  const aliases = ['IOS XE', 'IOS-XE', 'IOSXE', 'ios–xe'];
  assert.deepEqual(canonicalProducts(aliases), ['IOS-XE']);
  const report = normalizeReport({ ...baseline, rows: [sample] });
  for (const query of aliases) {
    assert.deepEqual(tagsFor(query), ['IOS-XE']);
    assert.equal(summarize(report, { ...state, query, product:'IOS-XE' }, end).matching.length, 1);
  }
  assert.equal(summarize(report, {...state, query:'CVE-2026-1234'}, end).matching.length, 0);
});

test('grade context and PDF scope stay explicit under combined filters', () => {
  const report = normalizeReport({ ...baseline, rows: [
    sample, { ...sample, id: 'cisco-sa-critical', impact: 'Critical' }
  ] });
  const view = summarize(report, { ...state, severity:'High', query:'none' }, end);
  assert.deepEqual([view.allCount,view.selected.length,view.matching.length], [2,1,0]);
  assert.equal(view.reportImpact.reduce((sum,item) => sum + item.total, 0), 1);
  assert.equal(view.products[0].total, 1);
  assert.equal(summarize(report, state, end).matching[0].impact, 'Critical');
});

test('reviewed product tags expire on a new Cisco revision', () => {
  const row = { ...sample, id: 'cisco-sa-oct2026-node-js-Jj3SQ19u',
    modified: '2026-12-09T18:24:24.017Z', products: ['ASA'] };
  const report = normalizeReport({...baseline, rows:[row]});
  assert.deepEqual(report.rows[0].products, ['Nexus', 'Duo', 'NX-OS', 'Secure Endpoint', 'Secure Workload']);
  const next = { ...row, modified: new Date(end - 1).toISOString() };
  delete next.products;
  const updated = mergeCiscoListing(report, {rows:[next],checkedAt,cutoff:start});
  assert.equal(updated.report.rows[0].productsVerifiedAt, undefined);
  assert.equal(updated.revised, 1);
});

test('backfill uses bounded concurrency and keeps failed items pending', async () => {
  const rows = Array.from({length:11}, (_,i) => ({ ...sample, id:'cisco-sa-fixture-' + i }));
  const listing = { rows:[], checkedAt, cutoff:start };
  let active = 0;
  let peak = 0;
  const fakeFetch = async url => {
    const row = rows.find(item => url.startsWith(advisoryUrl(item.id)+'/'));
    if (!row || row === rows[0]) return new Response('',{status:503});
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, 2));
    active--;
    return Response.json({
      document:{ title:row.title, tracking:{id:row.id,initial_release_date:published,current_release_date:published} },
      product_tree:{full_product_names:[{name:'Cisco IOS XE',product_id:'a'}]},
      vulnerabilities:[{product_status:{known_affected:['a']}}]
    });
  };
  const report = { ...baseline, rows };
  const results = await fetchCiscoProductDetails(report, listing, fakeFetch);
  assert.equal(results.size, 11);
  assert.ok(peak <= 4);
  const updated = mergeCiscoListing(report, listing, results).report;
  assert.equal(updated.rows.filter(row => row.productsVerifiedAt).length, 10);
  assert.equal(updated.rows.find(row => row.id === rows[0].id).productAttempts, 1);
});

test('Monday status uses the shared snapshot and the Taipei 08:00 boundary', () => {
  const stale = { ...baseline, revisionCoveredThrough: new Date(end).toISOString(), coveredThrough: new Date(end).toISOString() };
  assert.equal(updatePending(stale, Date.parse(checkedAt)-1), false);
  assert.equal(updatePending(stale, Date.parse(checkedAt)), true);
  assert.equal(updatePending(baseline, Date.parse(checkedAt)), false);
});

test('new families match Cisco affected product names and leave generic notifications unassigned',()=>{
  for (const [name,platform] of [
    ['Cisco Secure Email and Web Manager','Secure Email'],
    ['Cisco Secure Endpoint','Secure Endpoint'],['Cisco Secure Client','Secure Client'],
    ['Cisco Unified Communications Manager','Unified Communications'],
    ['Cisco Unified Contact Center Express','Contact Center'],['Cisco Finesse','Contact Center'],
    ['Cisco Meraki MR Wireless Access Points Software','Meraki'],
    ['Cisco License (Smart Software Manager) On-Prem','SSM On-Prem'],
    ['Cisco Open Source Snort3','Snort'],['Cisco BroadWorks','BroadWorks'],
    ['Cisco ThousandEyes Enterprise Agent','ThousandEyes'],
    ['Intersight Virtual Appliance','Intersight'],['Secure Workload','Secure Workload'],
    ['Secure Network Analytics','Secure Network Analytics']
  ]) assert.deepEqual(tagsFor(name),[platform]);
  assert.deepEqual(tagsFor('Cisco Advance Notification for Publication'),[]);
  assert.deepEqual(tagsFor('Cisco Secure Firewall Threat Defense Software'),['FTD']);
  assert.deepEqual(canonicalProducts(['其他','IOS XE','IOS-XE','Secure Email']),['IOS-XE','Secure Email']);
});

test('migration requires the reviewed revision and keeps product evidence separate from the title',()=>{
  const email = {...sample,id:'cisco-sa-esa-code-inj-8zUTerfW',modified:'2026-12-09T16:00:00.000Z',products:['其他']};
  const client = {...sample,id:'cisco-sa-clamav-multi-e93M3vdA',modified:'2026-12-04T17:26:50.223Z',products:['其他']};
  const multi = {...sample,id:'cisco-sa-nov2026-java-rce-eCa6ss9z',modified:'2026-12-02T19:47:23.483Z',published:'2026-11-18T16:00:00.000Z',products:['其他']};
  const normalized = normalizeReport({...baseline,rows:[email,client,multi]}).rows;
  assert.deepEqual(normalized[0].products,['Secure Email']);
  assert.deepEqual(normalized[1].products,['Secure Endpoint']);
  assert.ok(normalized[2].products.includes('Contact Center'));
  assert.ok(!normalized[2].products.includes('IOS-XE'));
  const expired = normalizeReport({...baseline,rows:[{...email,modified:checkedAt}]}).rows[0];
  assert.deepEqual(expired.products,['其他']);
  assert.notEqual(expired.productsVerifiedAt,checkedAt);
});
