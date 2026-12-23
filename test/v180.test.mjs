import {test} from 'node:test';
import assert from 'node:assert/strict';
import {articleVersionEvidence,assessIndex,checkDevices,repairKey,repairRecord,validateDevice} from '../devices.mjs';
import {applyEvidence} from '../evidence.mjs';
import {reconcileListing,recoveryNeeded,verifiedCheckHistory,snapshotHealth} from '../health.mjs';
import {mergeCiscoListing} from '../cisco-listing.mjs';
import {evidenceSchema} from '../risk.mjs';
import {isoStart,localKey} from '../summary.mjs';

const stamp='2026-12-22T10:00:00.000Z',id='cisco-sa-test-180abcde';
const row={id,title:'Cisco ISE Software',impact:'High',published:stamp,modified:stamp,cves:['CVE-2026-12345'],products:['ISE'],evidence:{revision:stamp,schema:evidenceSchema,article:true,csaf:true,articleMode:'product-table',csafProducts:['ISE'],productScopes:[{product:'Identity Services Engine (ISE)',status:'affected',detail:'Only Release 3.5 is affected CSCwx92289'}],fixPlan:[{product:'Identity Services Engine (ISE)',state:'date-listed',detail:'3.5 Patch 5 (Dec 2026)'}]}};
const index={schema:1,id,revision:stamp,dictionary:[[['ISE'],'',false,'']],vulnerabilities:[{cve:row.cves[0],statuses:{known_affected:[0]}}]};
const device={platform:'ISE',version:'3.5',model:''};
test('article exact release can identify affected advisory without inventing a CVE or confirmed fixed patch',()=>{
  const r=assessIndex(index,row,device);assert.equal(r.state,'affected');assert.deepEqual(r.affected,[]);assert.match(r.article.fixPlan[0],/Patch 5/);
  assert.equal(assessIndex(index,row,{...device,version:'3.5 Patch 5'}).state,'possible');
  assert.equal(assessIndex(index,row,{...device,version:'3.40'}).state,'unknown');
  assert.equal(assessIndex(index,{...row,evidence:{...row.evidence,conditionalProducts:['ISE']}},device).state,'possible');
  assert.equal(articleVersionEvidence({...row,evidence:{...row.evidence,revision:'2026-12-21T00:00:00Z'}},device),null);
  assert.equal(articleVersionEvidence({...row,evidence:{...row.evidence,productScopes:[{...row.evidence.productScopes[0],product:'ISE Passive Identity Connector'}]}},device),null);
  assert.equal(validateDevice({...device,version:'3.5 Patch 4'}).version,'3.5 Patch 4');
});
test('existing unmapped firewall hardware gains a hardware category without implying the ASA or FTD operating system',()=>{
  const mapped=applyEvidence({...row,products:['ISE','其他'],evidence:{...row.evidence,unmappedNames:['Cisco Secure Firewall 3100 Series','Cisco UTD SNORT IPS Engine Software','Unmapped Service']}});
  assert.ok(mapped.products.includes('Secure Firewall'));assert.ok(mapped.products.includes('Snort'));assert.ok(mapped.products.includes('其他'));
  assert.ok(!mapped.products.includes('ASA')&&!mapped.products.includes('FTD'));assert.deepEqual(mapped.evidence.unmappedNames,['Unmapped Service']);
});
test('missing index and full source reconciliation retain records and honor retry windows',()=>{
  const now=isoStart('2026-12-23')+12*3600000,checkedAt=new Date(now).toISOString();
  const snapshot={rows:[row],coverageStart:'2026-09-07',revisionCoverageStart:'2026-09-07',checkedAt,coveredThrough:checkedAt,revisionCoveredThrough:checkedAt,edition:'a'.repeat(64),deviceIndexes:{indexed:0,eligible:1,missing:[id]}};
  assert.equal(snapshotHealth(snapshot,now).publish,true);
  const retry={...snapshot,rows:[{...row,evidence:{...row.evidence,retryAt:new Date(now+60000).toISOString()}}]};assert.equal(snapshotHealth(retry,now).publish,false);
  const listing={rows:[],cutoff:isoStart('2026-09-07'),checkedAt};assert.deepEqual(reconcileListing(snapshot,listing).missing,[id]);assert.equal(mergeCiscoListing(snapshot,listing).report.rows.length,1);
});
test('same-day verified no-change checks are safely distinguishable from daily coverage or stale editions',async()=>{
  const now=Date.now(),checkedAt=new Date(now-1000).toISOString();
  const snapshot={rows:[row],coverageStart:'2026-09-07',revisionCoverageStart:'2026-09-07',checkedAt,coveredThrough:checkedAt,revisionCoveredThrough:checkedAt,edition:'a'.repeat(64),deviceIndexes:{indexed:1,eligible:1}};
  const fetcher=async()=>Response.json([{identifier:id,title:row.title,severity:row.impact,firstPublished:stamp,lastPublished:stamp,cve:row.cves[0],totalCount:1}]);
  const result=await recoveryNeeded(snapshot,snapshot,fetcher,now);assert.equal(result.reason,'verified-current');assert.equal(result.publish,false);
  const entry={...result,runId:'1234'};assert.equal(verifiedCheckHistory([entry,{...entry,edition:'b'.repeat(64)},{...entry,checkedAt:'2099-01-01T00:00:00Z'}],snapshot.edition,now).length,1);
  assert.equal((await recoveryNeeded(snapshot,snapshot,fetcher,isoStart(localKey(now))+86400000)).reason,'daily-coverage');
});
test('repair statuses are separate per device, CVE and advisory revision; 100 repeated lookups reuse one compact index',async()=>{
  const cve=row.cves[0],records={[repairKey(device,row,cve)]:{status:'已處理',updatedAt:stamp}};
  assert.equal(repairRecord(records,device,row,cve).status,'已處理');
  assert.equal(repairRecord(records,{...device,model:'different'},row,cve).status,'待確認');
  assert.equal(repairRecord(records,device,{...row,modified:'2026-12-23T10:00:00Z'},cve).status,'待確認');
  let compact=0,raw=0;
  const options={indexFetcher:async()=>{compact++;return Response.json(index);},fetcher:async()=>{raw++;throw Error();}};
  for(let i=0;i<100;i++)assert.equal((await checkDevices([row],{...device,model:String(i)},options))[0].state,'affected');
  assert.equal(compact,1);assert.equal(raw,0);
});
