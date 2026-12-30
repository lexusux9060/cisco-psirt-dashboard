import test from 'node:test';
import assert from 'node:assert/strict';
import {fetchCiscoListing, listingCutoff, listingErrorMessage, readListingRow} from '../cisco-listing.mjs';
import {sharedUpdateState} from '../summary.mjs';

const report={coverageStart:'2026-12-01',revisionCoverageStart:'2026-12-01',revisionCoveredThrough:'2026-12-18T00:00:00Z'};
const notice={identifier:'cisco-sa-test-abcd1234',title:'Cisco test',severity:'High',firstPublished:'2026-12-18T00:00:00Z',lastPublished:'2026-12-18T00:00:00Z',totalCount:1};
const ok=()=>Response.json([notice]);
test('historical IDs keep literal underscores but reject path separators',()=>{
  const historical={...notice,identifier:'cisco-sa-iosxe_infodis-abcd1234'};
  assert.ok(readListingRow(historical).url.endsWith('/'+historical.identifier));
  for(const invalid of ['cisco-sa-test/slash','cisco-sa-test%2fescaped']){
    assert.throws(()=>readListingRow({...notice,identifier:invalid}),error=>error.code==='validation');
  }
});

test('older publication coverage does not force a full browser refresh',()=>{
  const history={...report,coverageStart:'2025-12-19'};
  const now=Date.parse('2026-12-19T00:00:00Z');
  assert.deepEqual(listingCutoff(history,now),{cutoff:Date.parse('2026-12-11T00:00:00Z'),backfill:false});
  assert.deepEqual(listingCutoff({...history,backfillPending:true},now),{cutoff:Date.parse('2025-12-19T00:00:00+08:00'),backfill:true});
});
test('listing retries timeout, temporary HTTP and validation failure then preserves the successful full result',async()=>{
  let attempts=0;
  const waits=[], errors=[];
  const listing=await fetchCiscoListing(report,async ()=>{
    attempts++;
    if(attempts===1)throw new DOMException('timed out','TimeoutError');
    if(attempts===2)return new Response(null,{status:503});
    if(attempts===3)return Response.json([]);
    return ok();
  },{wait:async delay=>waits.push(delay),onRetry:({error})=>errors.push(error.code)});
  assert.equal(attempts,4);
  assert.deepEqual(waits,[1000,2000,4000]);
  assert.deepEqual(errors,['timeout','http','validation']);
  assert.equal(listing.rows[0].id,notice.identifier);
});
test('permanent HTTP failures stop and exhausted network retries reject',async()=>{
  let attempts=0;
  await assert.rejects(fetchCiscoListing(report,async()=>{
    attempts++;
    return new Response(null,{status:403});
  },{wait:async()=>{}}),error=>error.code==='http'&&listingErrorMessage(error).includes('403'));
  assert.equal(attempts,1);
  attempts=0;
  await assert.rejects(fetchCiscoListing(report,async()=>{
    attempts++;
    throw new TypeError('Failed to fetch');
  },{wait:async()=>{}}),error=>error.code==='network');
  assert.equal(attempts,4);
});
test('retry discards all intermediate pages and starts at offset zero',async()=>{
  const first=Array.from({length:100},(_,i)=>({...notice,identifier:'cisco-sa-prior-'+i,totalCount:101}));
  const offsets=[];
  const listing=await fetchCiscoListing(report,async url=>{
    const offset=Number(new URL(url).searchParams.get('offset'));
    offsets.push(offset);
    if(offsets.length===1)return Response.json(first);
    if(offsets.length===2)return new Response(null,{status:503});
    return ok();
  },{wait:async()=>{}});
  assert.deepEqual(offsets,[0,100,0]);
  assert.deepEqual(listing.rows.map(r=>r.id),[notice.identifier]);
});
test('shared status distinguishes pending publication from real failures and ignores old runs',()=>{
  const due=Date.parse('2026-12-21T00:00:00Z');
  const stale={coverageStart:'2026-11-01',revisionCoverageStart:'2026-11-01',revisionCoveredThrough:'2026-12-18T00:00:00Z',coveredThrough:'2026-12-18T00:00:00Z'};
  const fresh={coverageStart:'2026-11-01',revisionCoverageStart:'2026-11-01',revisionCoveredThrough:'2026-12-21T00:08:00Z',coveredThrough:'2026-12-21T00:08:00Z'};
  const run=(status,conclusion,created_at='2026-12-21T00:07:00Z')=>({status,conclusion,created_at});
  assert.equal(sharedUpdateState(null,due),'unavailable');
  assert.equal(sharedUpdateState(stale,due,[]),'delayed');
  assert.equal(sharedUpdateState(stale,due+600000,[run('in_progress',null)]),'running');
  assert.equal(sharedUpdateState(stale,due+600000,[run('completed','failure')]),'failed');
  assert.equal(sharedUpdateState(stale,due+600000,[run('completed','failure','2026-12-18T00:00:00Z')]),'delayed');
  assert.equal(sharedUpdateState(fresh,due+600000,[run('completed','failure')]),'healthy');
  assert.equal(sharedUpdateState({...fresh,incomplete:true},due+600000,[]),'delayed');
  assert.equal(sharedUpdateState({...fresh,coveredThrough:stale.coveredThrough},due+600000,[]),'delayed');
});
