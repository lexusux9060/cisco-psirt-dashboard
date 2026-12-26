import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {csvText} from '../report-data.mjs';
import {parseLink, restoreLink, shareLink} from '../share.mjs';
import {dayMs, isoStart, summarize} from '../summary.mjs';

const week = '2026-12-07';
const first = isoStart(week), now = first+8*dayMs;
const date = days=>new Date(first+days*dayMs).toISOString();
const item = (id,published,modified=published)=>({id:'cisco-sa-test-'+id,title:'Device '+id,
  impact:'High',cves:[],products:['IOS-XE'],published:date(published),modified:date(modified)});
const snapshot = {coverageStart:'2026-06-01',revisionCoverageStart:'2026-06-01',
  coveredThrough:date(8),revisionCoveredThrough:date(8),checkedAt:date(8),
  rows:[item('old',-2),item('both',-4,1),item('moved',-10,3),
    {...item('new',2,4),cves:['CVE-2026-12345','CVE-2026-23456'],title:'=1+2 & "title"'}]};
const state = {week,days:7,sort:'risk',query:'',product:'IOS-XE',change:'',severity:'High'};

test('CSV escapes quotes, line breaks, separators and spreadsheet formulas',()=>{
  const csv = csvText({header:['公告','CVE'],rows:[['a,\r\n"b','\t =1+1'],['+1','@x'],['-1','安全']]});
  assert.equal(csv,'\ufeff"公告","CVE"\r\n"a,\r\n""b","\'\t =1+1"\r\n"\'+1","\'@x"\r\n"\'-1","安全"\r\n');
});

const content = JSON.stringify(snapshot);
const edition = createHash('sha256').update(content).digest('hex');
const url = 'https://example.test/dashboard/?omit=1#title';
const filters = {...state,query:'new',detail:{start:first+4*dayMs,end:first+5*dayMs},watched:new Set(['Nexus'])};
const link = (withQuery=false)=>new URL(shareLink(url,filters,{...snapshot,edition},null,now,withQuery));

test('links fix absolute periods, omit personal data and verify the pinned snapshot',async t=>{
  assert.equal(link().search,'');
  assert.doesNotMatch(link().hash,/new|Nexus|watched|selection/);
  t.mock.method(globalThis,'fetch',async path=>{
    assert.equal(path,'./data/archives/editions/'+edition+'.json');
    return new Response(content);
  });
  const restored = await restoreLink(link(true).hash,[]);
  assert.equal(restored.filters.query,'new');
  assert.deepEqual(restored.filters.detail,filters.detail);
  assert.equal(summarize(restored.edition.snapshot,restored.filters,restored.edition.now).matching.length,1);
  await assert.rejects(restoreLink(link().hash.replace(/until=\d+/,'until=1'),[]));
  await assert.rejects(restoreLink(link().hash.replace(/date=\d+/,'date=1'),[]));
});

test('invalid hash, duplicate fields, corrupt bytes and unknown archive all fail closed',async t=>{
  for (const hash of [link().hash+'&days=7',link().hash+'&watched=1',link().hash.replace(edition,'../x'),
    link().hash.replace('days=7','days=8'),link().hash.replace('2026-12-07','2026-12-08')]) {
    assert.throws(()=>parseLink(hash));
  }
  t.mock.method(globalThis,'fetch',async ()=>new Response(content+' '));
  await assert.rejects(restoreLink(link().hash,[]));
  await assert.rejects(restoreLink(link().hash.replace('edition=','archive='),[]));
});

test('private favorites require conversion to an explicit, validated product set',()=>{
  assert.throws(()=>shareLink(url,{...filters,product:'watched'},{...snapshot,edition},null,now));
  const config = {...state,product:'group',group:['IOS-XE','Secure Email'],watched:new Set(['ASA'])};
  const hash = new URL(shareLink(url,config,{...snapshot,edition},null,now)).hash;
  const restored = parseLink(hash).filters;
  assert.deepEqual(restored.group,config.group);
  assert.equal(restored.watched,undefined);
  assert.equal(summarize(snapshot,restored,now).matching.length,3);
  assert.throws(()=>parseLink(hash.replace('IOS-XE','unknown')));
  assert.throws(()=>parseLink(hash.replace('product=group','product=ASA')));
});

test('current-week cutoffs and 30/90 day windows stay fixed after the week rolls over',async t=>{
  t.mock.method(globalThis,'fetch',async ()=>new Response(content));
  for (const days of [7,30,90]) {
    const at = first+3*dayMs;
    const hash = new URL(shareLink(url,{...state,days},{...snapshot,edition},null,at)).hash;
    const restored = await restoreLink(hash,[]);
    const view = summarize(restored.edition.snapshot,restored.filters,restored.edition.now);
    assert.equal(view.until,at);
    assert.equal(view.from,days===7 ? first : at-days*dayMs);
  }
});

test('rolling ranges round-trip share links while old weekly links keep their original scope',async t=>{
  t.mock.method(globalThis,'fetch',async ()=>new Response(content));
  for (const days of [7,14,30,90]) {
    const quick={...state,days,rolling:true};
    const hash=new URL(shareLink(url,quick,{...snapshot,edition},null,now)).hash;
    assert.match(hash,/range=rolling/);
    const restored=await restoreLink(hash,[]);
    assert.equal(restored.filters.rolling,true);
    assert.equal(restored.filters.days,days);
    assert.equal(summarize(restored.edition.snapshot,restored.filters,restored.edition.now).from,summarize(snapshot,quick,now).from);
    assert.throws(()=>parseLink(hash.replace('range=rolling','range=unsupported')));
    assert.throws(()=>parseLink(hash.replace('edition=','archive=')));
  }
  assert.equal(parseLink(link().hash).filters.rolling,false);
  assert.throws(()=>parseLink(link().hash.replace('days=7','days=14')));
});