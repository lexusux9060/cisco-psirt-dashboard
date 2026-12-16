import { test } from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {isoStart, summarize} from '../summary.mjs';
import {makeArchive, readArchive, compareWeek, verifyArchive, newerSnapshot} from '../archives.mjs';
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


test('archive covers a completed Taipei week and its baseline, never recurses or follows later revisions',async()=>{
  const prior = new Date(start-1000).toISOString();
  const revised = {...sample,id:'cisco-sa-revised',published:prior};
  const next = {...sample,id:'cisco-sa-next',published:checkedAt,modified:checkedAt};
  const data = {...baseline,archives:[{}],rows:[sample,revised,next]};
  const saved = makeArchive(data,'v1.2.0');
  const bytes = Buffer.from(JSON.stringify(saved));
  const entry = {week,checkedAt,sha256:createHash('sha256').update(bytes).digest('hex')};
  const archive = await verifyArchive(bytes,entry);
  assert.equal(archive.snapshot.rows.length,2);
  assert.ok(!('archives' in archive.snapshot));
  assert.deepEqual(archive.snapshot.rows[0].products,['IOS-XE']);
  const live = {...data,rows:[{...sample,impact:'Critical',products:['ASA']},{...revised,modified:checkedAt},next]};
  assert.equal(summarize(archive.snapshot,state,end).selected.length,2);
  assert.equal(summarize(live,state,end).selected.length,1);
  const delta = compareWeek(archive,live);
  assert.deepEqual(delta.changes.map(c=>c.reason),['等級變更、產品變更','移出本週']);
  await assert.rejects(verifyArchive(bytes,{...entry,sha256:'changed'}));
  await assert.rejects(verifyArchive(bytes,{...entry,checkedAt:published}));
  assert.throws(()=>readArchive(saved,'2026-12-08'));
  assert.throws(()=>readArchive({...saved,snapshot:data},week));
  assert.equal(compareWeek(saved,{...live,incomplete:true}),null);
});

test('a verified zero week is distinct from stale, pending and truncated data',()=>{
  const saved = readArchive(makeArchive(baseline,'v1.2.0'),week);
  assert.equal(summarize(saved.snapshot,state,end).complete,true);
  assert.equal(summarize(saved.snapshot,state,end).selected.length,0);
  for (const fields of [{stale:true},{backfillPending:true},{incomplete:true},{revisionCoveredThrough:published}]) {
    assert.equal(makeArchive({...baseline,...fields},'v1.2.0'),null);
  }
});

test('background updates cannot roll back local freshness or present an incomplete snapshot',()=>{
  const older = {...baseline,checkedAt:published,coveredThrough:published,revisionCoveredThrough:published};
  assert.equal(newerSnapshot(baseline,older),true);
  assert.equal(newerSnapshot(baseline,baseline),false);
  assert.equal(newerSnapshot(older,baseline),false);
  assert.equal(newerSnapshot({...baseline,incomplete:true},older),false);
  assert.equal(newerSnapshot({...baseline,stale:true},older),false);
  assert.equal(newerSnapshot({...baseline,revisionCoveredThrough:published},{...older,revisionCoveredThrough:checkedAt}),false);
});
