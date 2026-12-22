import {test} from 'node:test';
import assert from 'node:assert/strict';
import {SIR} from '../catalog.mjs';
import {makeDeviceIndex,assessIndex,assessAdvisory,validateDevice,checkDevices,deviceResultChanges} from '../devices.mjs';
import {evidenceFromArticle,applyEvidence,evidenceFromCsaf} from '../evidence.mjs';
import {snapshotHealth,recoveryNeeded} from '../health.mjs';
import {compareListingSources} from '../openvuln.mjs';
import {mergeCiscoListing,advisoryActivityInRange} from '../cisco-listing.mjs';
import {riskChanges,evidenceSchema,riskInfo} from '../risk.mjs';
import {isoStart,inPeriod} from '../summary.mjs';

const stamp='2026-12-17T16:00:00.000Z';
const row={id:'cisco-sa-fixture-170abcd',title:'Cisco ASA Software',impact:'High',published:stamp,modified:stamp,cves:['CVE-2026-1234'],products:['ASA']};
const device={platform:'ASA',version:'9.20.3.4',model:'Firepower 2100'};
function fixture(platform='ASA',hardware='Cisco Firepower 2100 Series'){
  return {document:{title:row.title,tracking:{id:row.id,initial_release_date:row.published,current_release_date:row.modified}},
  product_tree:{branches:[{name:'Cisco '+platform+' Software',category:'product_family',branches:[
    {name:'9.20.3.4',category:'product_version',product:{name:'9.20.3.4',product_id:'old'}},
    {name:'9.20.3.5',category:'product_version',product:{name:'9.20.3.5',product_id:'fix'}},
    {name:'9.18.1',category:'product_version',product:{name:'9.18.1',product_id:'other'}}
  ]},{name:hardware,category:'product_name',product:{name:hardware,product_id:'hw'}}],
  relationships:['old','fix','other'].map(id=>({category:'installed_on',product_reference:id,relates_to_product_reference:'hw',full_product_name:{product_id:id+'hw',name:id+' on '+hardware}}))},
  vulnerabilities:[{cve:row.cves[0],product_status:{known_affected:['oldhw'],first_fixed:['fixhw','otherhw']}}]};
}
test('Cisco SIR Low remains valid alongside Informational',()=>assert.deepEqual(SIR,['Critical','High','Medium','Low','Informational']));
test('model aliases are precise, hardware names cannot imply the wrong installed OS, and fixed versions stay on the selected train',()=>{
 const doc=fixture();
 assert.equal(assessAdvisory(doc,row,device).state,'affected');
 for(const model of ['2','Cisco','Firepower','Firepower 2100X'])assert.equal(assessAdvisory(doc,row,{...device,model}).state,'unknown');
 assert.equal(assessAdvisory(doc,row,{...device,model:'',version:'9.20.3.5'}).state,'unknown');
 assert.equal(assessAdvisory(doc,row,{...device,model:'Cisco Firepower 2100 Series',version:'9.20.3.5'}).state,'fixed');
 assert.deepEqual(assessAdvisory(doc,row,device).firstFixed,['9.20.3.5 · Cisco Firepower 2100 Series']);
 const ftd=fixture('FTD','Cisco ASA 5500-X Series Firewalls');
 assert.equal(assessAdvisory(ftd,row,{...device,model:'ASA 5500-X'}).state,'unknown');
 assert.ok(!evidenceFromCsaf(ftd,row).csafProducts.includes('ASA'));
 for(const version of ['0','1..','1+++','1-'])assert.throws(()=>validateDevice({...device,version}));
 assert.equal(validateDevice({...device,version:'9.16(1)2'}).version,'9.16(1)2');
});
test('compact indexes match raw results, get cached and reject mismatched revisions',async()=>{
 const doc=fixture(),index=makeDeviceIndex(doc,row);
 assert.equal(assessIndex(index,row,device).state,assessAdvisory(doc,row,device).state);
 assert.throws(()=>assessIndex({...index,revision:'2026-12-20T00:00:00Z'},row,device));
 assert.throws(()=>assessIndex({...index,dictionary:[['bad']]},row,device));
 let compact=0,raw=0;
 const options={indexFetcher:async()=>{compact++;return Response.json(index);},fetcher:async()=>{raw++;return Response.json(doc);}};
 await checkDevices([row],device,options);await checkDevices([row],{...device,version:'9.20.3.5'},options);
 assert.equal(compact,1);assert.equal(raw,0);
});
test('article exclusions remain scoped and new revisions can remove explicit excluded operating systems',()=>{
 const markup='<p>'+row.id+' Last Updated: 2026 December 17 16:00 GMT</p><h2>Vulnerable Products</h2><p>This vulnerability affects Cisco ISE Software.</p><h2>Products Confirmed Not Vulnerable</h2><p>Cisco has confirmed that this vulnerability does not affect Cisco ISE Passive Identity Connector (ISE-PIC).</p>';
 const scoped=evidenceFromArticle(markup,row);
 assert.ok(!scoped.articleNotAffected.includes('ISE'));
 assert.ok(scoped.productScopes.some(s=>s.product.includes('ISE-PIC')));
 const table='<table><tr><th>Cisco Product</th><th>Status or Bug ID</th></tr><tr><td>IOS XR Software</td><td>Not affected</td></tr><tr><td>NX-OS Software</td><td>CSCwx12345</td></tr></table>';
 const parsed=evidenceFromArticle(markup+table,row);
 const joined=applyEvidence({...row,products:['IOS XR','NX-OS']},{revision:row.modified,csaf:true,csafProducts:['IOS XR','NX-OS']},parsed);
 assert.ok(!joined.products.includes('IOS XR'));assert.ok(joined.evidence.conflicts.includes('IOS XR'));
});
test('known exploitation exceptions override a general negative and per-CVE score changes remain visible',()=>{
 const html='<p>'+row.id+' Last Updated: 2026 December 17 16:00 GMT</p><h2>Summary</h2><p>Two of them are known to be actively exploited.</p><h2>Exploitation and Public Announcements</h2><p>Except as otherwise noted previously, Cisco is not aware of any public announcements.</p>';
 const evidence=evidenceFromArticle(html,row);
 assert.equal(evidence.exploitation,'contains-known');
 assert.equal(riskInfo({...row,evidence:{...evidence,revision:stamp}}).known,true);
 const scores=[{cve:row.cves[0],scores:[{version:'3.1',score:5}]}];
 const a={...row,evidence:{revision:stamp,maxCvss:10,cvssByCve:scores}};
 const b={...a,evidence:{...a.evidence,cvssByCve:[{...scores[0],scores:[{version:'3.1',score:6}]}]}};
 assert.ok(riskChanges(a,b).includes('CVSS 變更'));
});
test('observed cross-week revisions remain visible once in each week',()=>{
 const next='2026-12-21T22:31:42.000Z';
 const baseline={coverageStart:'2026-09-07',revisionCoverageStart:'2026-09-07',coveredThrough:'2026-12-21T16:13:00.000Z',revisionCoveredThrough:'2026-12-21T16:13:00.000Z',checkedAt:'2026-12-21T16:13:00.000Z',rows:[{...row,published:'2026-11-20T16:00:00.000Z'}]};
 const listing={rows:[{...baseline.rows[0],modified:next}],cutoff:isoStart('2026-12-15'),checkedAt:'2026-12-22T02:00:00.000Z'};
 const result=mergeCiscoListing(baseline,listing).report;
 assert.equal(inPeriod(result.rows,isoStart('2026-12-14'),isoStart('2026-12-21')).length,1);
 assert.equal(inPeriod(result.rows,isoStart('2026-12-21'),isoStart('2026-12-28')).length,1);
 assert.equal(advisoryActivityInRange(result.rows[0],isoStart('2026-12-14'),isoStart('2026-12-21')),Date.parse(stamp));
});
test('recovery checks latest source instead of weekly freshness alone and rejects abnormal timestamps',async()=>{
 const now=isoStart('2026-12-21')+12*3600000,checkedAt=new Date(now).toISOString();
 const verified={...row,evidence:{revision:stamp,csaf:true,article:true,articleMode:'revision',schema:evidenceSchema}};
 const snapshot={coverageStart:'2026-09-07',revisionCoverageStart:'2026-09-07',coveredThrough:checkedAt,revisionCoveredThrough:checkedAt,checkedAt,rows:[verified],edition:'a'.repeat(64)};
 assert.equal(snapshotHealth(snapshot,now).publish,false);
 assert.equal((await recoveryNeeded(snapshot,{...snapshot,edition:'b'.repeat(64)},async()=>{throw Error('unexpected');},now)).reason,'deployment-edition');
 const listing={identifier:row.id,title:row.title,severity:row.impact,firstPublished:row.published,lastPublished:'2026-12-22T02:00:00Z',cve:row.cves[0],totalCount:1};
 const status=await recoveryNeeded(snapshot,snapshot,async()=>Response.json([listing]),now);
 assert.equal(status.publish,true);
 assert.equal(snapshotHealth({...snapshot,checkedAt:'2099-12-31T00:00:00Z'},now).valid,false);
 const a={rows:[row],cutoff:0,checkedAt},b={...a,rows:[{...row,published:'2026-12-16T16:00:00Z'}]};
 assert.equal(compareListingSources(a,b).state,'difference');
});
test('device delta retains revision, marks changed CVEs and highlights unresolved results',()=>{
 const before=[{id:row.id,revision:stamp,state:'affected',affected:row.cves}];
 const same={row,state:'affected',affected:row.cves};
 assert.equal(deviceResultChanges(before,[same])[0].show,false);
 assert.equal(deviceResultChanges(before,[{...same,state:'unknown',affected:[]}])[0].show,true);
 assert.equal(deviceResultChanges(before,[{...same,row:{...row,modified:'2026-12-22T02:00:00Z'}}])[0].label,'狀態或修訂變更');
});
