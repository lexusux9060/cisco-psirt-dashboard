import {test} from 'node:test';
import assert from 'node:assert/strict';
import {enrichEvidence,evidenceFromCsaf,applyEvidence} from '../evidence.mjs';
import {snapshotHealth} from '../health.mjs';
import {riskChanges,evidenceCounts} from '../risk.mjs';
import {compareReports} from '../report-data.mjs';
import {assessAdvisory,checkDevices,parseInventory,validateDevice} from '../devices.mjs';
import {openVulnListing,compareListingSources} from '../openvuln.mjs';
import {summarize,trendBins,dayMs,isoStart} from '../summary.mjs';
const stamp='2026-12-17T16:00:00.000Z';
const row={id:'cisco-sa-example-abcd1234',title:'Cisco ASA Software',published:stamp,modified:stamp,impact:'Critical',products:['ASA'],cves:['CVE-2026-1234'],url:'https://sec.cloudapps.cisco.com/security/center/content/CiscoSecurityAdvisory/cisco-sa-example-abcd1234'};
const now=Date.parse('2026-12-21T06:00:00Z');
const snapshot={coverageStart:'2026-09-07',revisionCoverageStart:'2026-09-07',checkedAt:new Date(now).toISOString(),coveredThrough:new Date(now).toISOString(),revisionCoveredThrough:new Date(now).toISOString(),rows:[row]};
const document={document:{title:row.title,tracking:{id:row.id,initial_release_date:row.published,current_release_date:row.modified}},product_tree:{branches:[{name:'Cisco',category:'vendor',branches:[
  {name:'Cisco Secure Firewall Adaptive Security Appliance (ASA) Software',category:'product_family',branches:[
    {name:'9.20',category:'product_version',branches:[{name:'9.20.3.4',category:'service_pack',product:{name:'9.20.3.4',product_id:'old'}},{name:'9.20.3.5',category:'service_pack',product:{name:'9.20.3.5',product_id:'new'}}]}]},
  {name:'Cisco ASA 5500-X',category:'product_name',product:{name:'Cisco ASA 5500-X',product_id:'model'}}
]}],relationships:[{category:'installed_on',product_reference:'old',relates_to_product_reference:'model',full_product_name:{name:'ASA 9.20.3.4 installed on Cisco ASA 5500-X',product_id:'rel'}},{category:'installed_on',product_reference:'new',relates_to_product_reference:'model',full_product_name:{name:'ASA 9.20.3.5 installed on Cisco ASA 5500-X',product_id:'rel2'}}]},vulnerabilities:[{cve:'CVE-2026-1234',scores:[{cvss_v3:{baseScore:10,version:'3.1'}}],product_status:{known_affected:['rel'],first_fixed:['rel2'],fixed:['rel2']}}]};
test('explicit CSAF version and model checks distinguish affected, possible, fixed, unknown and revision mismatch',()=>{
  const device={platform:'ASA',version:'9.20.3.4',model:'5500-X'};
  assert.equal(assessAdvisory(document,row,device).state,'affected');
  const conflicted={...row,evidence:{revision:row.modified,articleNotAffected:['ASA'],conflicts:['ASA']}};
  assert.equal(assessAdvisory(document,conflicted,device).state,'possible');
  assert.equal(assessAdvisory(document,row,{...device,model:''}).state,'possible');
  assert.equal(assessAdvisory(document,row,{...device,version:'9.20.3.5'}).state,'fixed');
  assert.equal(assessAdvisory(document,row,{...device,version:'9.20.3.6'}).state,'unknown');
  assert.equal(assessAdvisory(document,row,{...device,model:'ASAv'}).state,'unknown');
  assert.throws(()=>assessAdvisory(document,{...row,modified:'2026-12-18T16:00:00Z'},device));
  assert.equal(validateDevice({platform:'ios xe',version:'17.9.3'}).platform,'IOS-XE');
  assert.deepEqual(parseInventory('platform,version,model\r\nASA,9.20.3.4,"5500-X"\r\n'),[device]);
});
test('device lookup uses eligible public advisories, and failed source remains unknown',async()=>{
  const device={platform:'ASA',version:'9.20.3.4',model:'5500-X'};
  const results=await checkDevices([row,{...row,id:'cisco-sa-other-12345678',products:['IOS-XE']}],device,{fetcher:async()=>Response.json(document)});
  assert.equal(results.length,1);assert.equal(results[0].state,'affected');
  const fail=await checkDevices([row],device,{fetcher:async()=>new Response(null,{status:503})});
  assert.equal(fail[0].state,'unknown');assert.equal(fail[0].unavailable,true);
});
test('unknown named product remains visible with known product classifications',()=>{
  const doc={...document,product_tree:{full_product_names:[{name:'Cisco Catalyst Center',product_id:'a'},{name:'Cisco Example Product',product_id:'b'}]},vulnerabilities:[{product_status:{known_affected:['a','b']}}]};
  const result=applyEvidence(row,evidenceFromCsaf(doc,row));
  assert.ok(result.products.includes('Catalyst Center'));assert.ok(result.products.includes('其他'));
  assert.deepEqual(result.evidence.unmappedNames,['Cisco Example Product']);
  assert.equal(applyEvidence(row,{revision:row.modified,exploitation:'known'},{article:true,exploitation:'not-reported'}).evidence.exploitation,'known');
});
test('failed evidence requests rotate to unattempted rows and distinguish informational notices',async()=>{
  const rows=Array.from({length:40},(_,i)=>({...row,id:'cisco-sa-fixture-'+String(i).padStart(8,'0'),url:row.url.replace(row.id,'cisco-sa-fixture-'+String(i).padStart(8,'0')),modified:new Date(now-i*60000).toISOString()}));
  const run=async (report,attemptedAt,log)=>enrichEvidence(report,async url=>{log.add(url.match(/fixture-(\d{8})/)?.[1]);return new Response(null,{status:503});},{limit:32,now:attemptedAt});
  const a=new Set(),b=new Set();
  const first=await run({rows},now,a);
  await run(first,now+16*60000,b);
  assert.equal(new Set([...a,...b]).size,40);
  assert.equal(evidenceCounts([...rows,{...row,impact:'Informational'}],now).eligible,40);
});
test('one health check validates coverage, schema and evidence due',()=>{
  assert.equal(snapshotHealth(snapshot,now).listingPending,false);
  assert.equal(snapshotHealth(snapshot,now).publish,true);
  assert.equal(snapshotHealth({...snapshot,coverageStart:'2026-12-20'},now).listingPending,true);
  assert.equal(snapshotHealth({...snapshot,rows:[{}]},now).valid,false);
  const good={...row,evidence:{revision:row.modified,schema:3,csaf:true,article:true,articleMode:'revision'}};
  assert.equal(snapshotHealth({...snapshot,rows:[good]},now).publish,false);
});
test('risk-only changes show in version comparisons and trend mode preserves weekly totals',()=>{
  const updated={...row,evidence:{revision:row.modified,schema:3,csaf:true,article:true,articleMode:'revision',exploitation:'known',maxCvss:10,fixStatus:'available'}};
  assert.ok(riskChanges(row,updated).includes('利用狀態變更'));
  const week='2026-12-14',state={week,days:7,query:'',sort:'risk'};
  const result=compareReports({week,snapshot},{week,snapshot:{...snapshot,rows:[updated]}},state,now);
  assert.equal(result.records[0].type,'updated');
  assert.ok(result.records[0].label.includes('CVSS'));
  const changed={...row,modified:'2026-12-18T16:00:00.000Z'};
  const old=summarize({...snapshot,rows:[changed]},state,now),first=summarize({...snapshot,rows:[changed]},{...state,trendMode:'first'},now);
  assert.equal(old.selected.length,first.selected.length);
  assert.notEqual(old.selected[0].activity,first.selected[0].activity);
  const bins=trendBins(snapshot,first,7);
  assert.equal(bins.reduce((sum,b)=>sum+b.n,0),1);
});
test('OpenVuln credentials stay in token exchange, validates date coverage and cross-checks normalized rows',async()=>{
  const previous={...snapshot,revisionCoveredThrough:'2026-12-20T00:00:00Z'};
  const request=[];
  const result=await openVulnListing(previous,{id:'fixture-id',secret:'fixture-secret'},async(url,options)=>{
    request.push({url,options});
    if(url.includes('/token'))return Response.json({access_token:'fixture-token'});
    return Response.json([{advisoryId:row.id,advisoryTitle:row.title,sir:row.impact,firstPublished:row.published,lastUpdated:row.modified,cves:row.cves.join(',')}]);
  });
  assert.equal(result.rows[0].id,row.id);
  assert.equal(request[1].options.headers.Authorization,'Bearer fixture-token');
  assert.equal(compareListingSources(result,result).state,'verified');
  assert.equal(compareListingSources(result,{...result,rows:[]}).state,'difference');
});
