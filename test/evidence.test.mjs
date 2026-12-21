import {test} from 'node:test';
import assert from 'node:assert/strict';
import {applyEvidence, currentEvidence, evidenceFromArticle, evidenceFromCsaf, riskInfo, uniqueCves} from '../evidence.mjs';
import {retryAfterMs, fetchCiscoListing} from '../cisco-listing.mjs';
import {sortedRecords} from '../summary.mjs';
const row = {id:'cisco-sa-nginx-nov-2026-e8jska2s',modified:'2026-12-17T20:53:21.980Z',published:'2026-11-20T16:00:00.000Z',products:['IOS XR','Nexus'],impact:'High',activity:1,cves:['CVE-2026-1234']};
test('article review flags conflict, excludes explicitly unaffected product and expires on revision',()=>{
  const evidence={revision:row.modified,csaf:true,csafProducts:row.products,maxCvss:9.8};
  const result=applyEvidence(row,evidence);
  assert.deepEqual(result.products,['Nexus']);
  assert.deepEqual(result.evidence.conflicts,['IOS XR']);
  assert.equal(currentEvidence({...result,modified:'2026-12-18T00:00:00Z'}),null);
  assert.equal(uniqueCves([row,result]),1);
});
test('CSAF evidence is revision-bound and extracts CVSS and fix metadata',()=>{
  const doc={document:{title:'Example',tracking:{id:row.id,initial_release_date:row.published,current_release_date:row.modified}},
    vulnerabilities:[{scores:[{cvss_v3:{baseScore:9.8}}],product_status:{fixed:['fix']},remediations:[{category:'vendor_fix'}]}],
    product_tree:{full_product_names:[{product_id:'fix',name:'Version 1.2'}]}};
  const evidence=evidenceFromCsaf(doc,row);
  assert.equal(evidence.maxCvss,9.8);
  assert.equal(evidence.fixStatus,'available');
  assert.deepEqual(evidence.fixedVersions,['Version 1.2']);
  assert.throws(()=>evidenceFromCsaf(doc,{...row,modified:'2026-12-18T00:00:00Z'}));
  const critical={...row,id:'cisco-sa-example-98765432',impact:'Critical',evidence:{revision:row.modified,maxCvss:10}};
  const exploited={...row,evidence:{revision:row.modified,exploitation:'known',maxCvss:9.8}};
  assert.equal(riskInfo(row).score,null);
  assert.equal(sortedRecords([critical,exploited],'priority')[0],exploited);
});
test('article product tables preserve explicit statuses, and revision mismatches are rejected',()=>{
  const html='<p>Advisory ID: '+row.id+'</p><p>Last Updated: <span>2026 December 17 20:53 GMT</span></p><table><tr><th>Cisco Product</th><th>Status or Bug ID</th></tr><tr><td>IOS XR Software</td><td>Not affected</td></tr><tr><td>Nexus 9000 NX-OS</td><td>CSCwx92292</td></tr></table>';
  const evidence=evidenceFromArticle(html,row);
  assert.deepEqual(evidence.articleAffected,['Nexus','NX-OS']);
  assert.deepEqual(evidence.articleNotAffected,['IOS XR']);
  assert.throws(()=>evidenceFromArticle(html,{...row,modified:'2026-12-18T00:00:00Z'}));
});
test('Retry-After is bounded and honored on retryable responses',async()=>{
  assert.equal(retryAfterMs('120'),30000);
  assert.equal(retryAfterMs('invalid'),0);
  const waits=[];
  await assert.rejects(fetchCiscoListing({coverageStart:'2026-12-01',revisionCoverageStart:'2026-12-01',revisionCoveredThrough:'2026-12-20T00:00:00Z'},
    async()=>new Response(null,{status:429,headers:{'Retry-After':'3'}}),{delays:[100],wait:async n=>waits.push(n)}));
  assert.deepEqual(waits,[3000]);
});
