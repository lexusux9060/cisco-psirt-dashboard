import {isWeek, makeArchive, readArchive} from './archives.mjs';
import {createHash} from 'node:crypto';
import {copyFile, mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {readSnapshot, fetchCiscoListing, fetchCiscoProductDetails, mergeCiscoListing, listingErrorMessage} from './cisco-listing.mjs';

import {enrichEvidence} from './evidence.mjs';
import {evidenceCounts} from './risk.mjs';
import {openVulnListing,compareListingSources} from './openvuln.mjs';
import {deviceIndexPath,validateDeviceIndex} from './devices.mjs';
import {reconcileListing} from './health.mjs';
import {yearHistoryStart} from './summary.mjs';
const file = path=>new URL(path,import.meta.url);
const read = path=>readFile(file(path),'utf8');
const snapshotPath = 'data/advisories.json';
const modules = ['archives.mjs','catalog.mjs','cisco-listing.mjs','advisory-report.mjs','summary.mjs','report-data.mjs','share.mjs','email-draft.mjs','dashboard-pdf.mjs','outlook-client.mjs','evidence.mjs','risk.mjs','health.mjs','devices.mjs'];
const assets = ['styles.css','reports.css','dashboard.js','period-picker.js','reports.js','worklist.js','devices.js','device-inventory-example.csv','report-translation.mjs','zh-Hant.json','zh-Hant-auto.json','ntt-data-logo.svg','ntt-innovation-curve.webp'];

async function publishArchives(report, out) {
  const dir = 'data/archives/';
  await mkdir(file(dir),{recursive:true});
  await mkdir(file(out+dir),{recursive:true});
  const candidate = makeArchive(report, (await read('VERSION')).trim());
  if (candidate) {
    readArchive(candidate,candidate.week);
    try {
      await writeFile(file(dir+candidate.week+'.json'), JSON.stringify(candidate)+'\n', {flag:'wx'});
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  const index = [];
  for (const name of (await readdir(file(dir))).sort().reverse()) {
    const week = name.slice(0,-5);
    if (!name.endsWith('.json') || !isWeek(week)) continue;
    const bytes = await readFile(file(dir+name));
    const archive = readArchive(JSON.parse(bytes),week);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    index.push({week,checkedAt:archive.snapshot.checkedAt,sha256});
    await writeFile(file(out+dir+name),bytes);
  }
  // Never silently drop or replace a previously published week.
  for (const previous of report.archives ?? []) {
    if (!index.some(entry=>entry.week === previous.week && entry.sha256 === previous.sha256)) {
      throw new Error('Missing or changed archive ' + previous.week);
    }
  }
  return index;
}

// Public editions live alongside the weekly archive. No browser cache or user
// input enters a build. Keep old bytes available to links created before an update.
async function publishEdition(report, out) {
  const dir = 'data/archives/editions/';
  await mkdir(file(dir),{recursive:true});
  await mkdir(file(out+dir),{recursive:true});
  const {archives, edition, ...snapshot} = readSnapshot(report);
  const bytes = JSON.stringify(snapshot)+'\n';
  const hash = value => createHash('sha256').update(value).digest('hex');
  const id = hash(bytes);
  try {
    await writeFile(file(dir+id+'.json'),bytes,{flag:'wx'});
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const index = [];
  const events=new Map();
  for (const name of await readdir(file(dir))) {
    if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
    const content = await readFile(file(dir+name));
    if (hash(content)+'.json' !== name) throw new Error('Edition checksum mismatch');
    const saved = readSnapshot(JSON.parse(content),{archive:true});
    for(const row of saved.rows){
      const id=row.id.toLowerCase();
      if(!events.has(id))events.set(id,new Map());
      const versions=events.get(id), prior=versions.get(row.modified);
      if(!prior||saved.checkedAt<prior.observedAt)versions.set(row.modified,{published:row.published,modified:row.modified,observedAt:saved.checkedAt,edition:name.slice(0,-5),impact:row.impact});
    }
    index.push({id:name.slice(0,-5),checkedAt:saved.checkedAt,coverageStart:saved.coverageStart,coveredThrough:saved.coveredThrough});
    await writeFile(file(out+dir+name),content);
  }
  index.sort((a,b)=>b.checkedAt.localeCompare(a.checkedAt));
  await writeFile(file(out+'data/editions.json'),JSON.stringify(index)+'\n');
  const revisions=Object.fromEntries([...events].map(([id,versions])=>[id,[...versions.values()].sort((a,b)=>b.modified.localeCompare(a.modified))]));
  await writeFile(file(out+'data/revisions.json'),JSON.stringify(revisions)+'\n');
  return id;
}

// Self-host the lazy PDF engine and a Traditional Chinese font from pinned npm packages.
const pdfAssets = {
  'pdfmake.min.js':'pdfmake/build/pdfmake.min.js',
  'pdfmake-LICENSE.txt':'pdfmake/LICENSE',
  'NotoSansTC-Regular.ttf':'@expo-google-fonts/noto-sans-tc/400Regular/NotoSansTC_400Regular.ttf',
  'NotoSansTC-LICENSE.txt':'@expo-google-fonts/noto-sans-tc/LICENSE_FONT'
};

export async function buildPages(fetcher = fetch, retryOptions = {}, dependencyRoot = file('node_modules/')) {
  const [page, bootstrap] = await Promise.all([read('ui/index.html'), read('ui/theme-bootstrap.js')]);
  const script = bootstrap.replace(/\r\n?/g, '\n');
  const hash = createHash('sha256').update(script).digest('base64');
  const html = page.replace('BOOTSTRAP_HASH', hash).replace('<!-- theme-bootstrap -->', '<script>'+script+'</script>');
  const saved = JSON.parse(await read(snapshotPath).catch(error=>{
    if (error.code !== 'ENOENT') throw error;
    return read('seed.json');
  }));
  const now = Date.now(), historyStart = yearHistoryStart(now);
  const previous = {...saved, coverageStart:historyStart<saved.coverageStart?historyStart:saved.coverageStart,
    revisionCoverageStart:saved.revisionCoverageStart ?? saved.coverageStart};
  const startedAt = new Date(now).toISOString();
  const retries = [];
  const credentials={id:process.env.CISCO_CLIENT_ID,secret:process.env.CISCO_CLIENT_SECRET};
  let listing,second={state:'not-configured'};
  try { listing = await fetchCiscoListing(previous,fetcher,{
    ...retryOptions,full:true,
    onRetry:entry=>{
      const {attempt,total,delay,error} = entry;
      retries.push({attempt,delay,code:error.code,status:error.status ?? null});
      console.warn(listingErrorMessage(error)+'; retry '+attempt+'/'+total+' in '+delay+'ms');
      retryOptions.onRetry?.(entry);
    }
  }); } catch(error) {
    if(!credentials.id||!credentials.secret)throw error;
    listing=await openVulnListing(previous,credentials,fetcher,{full:true});
    second={state:'fallback'};
  }
  if(credentials.id&&credentials.secret&&second.state!=='fallback'){
    try {second=compareListingSources(listing,await openVulnListing(previous,credentials,fetcher,{full:true}));}
    catch {second={state:'unavailable'};}
  }
  const products = await fetchCiscoProductDetails(previous, listing, fetcher, {budgetMs: 150000});
  const {report:merged,added,revised} = mergeCiscoListing(previous,listing,products);
  // Save compact indexes in the same build that validates each CSAF revision.
  // Only generated public Cisco product/status data enters the repository.
  await mkdir(file('data/device-index/'),{recursive:true});
  const missingIndexes=new Set();
  for(const row of merged.rows.filter(row=>row.impact!=='Informational')){
    try{validateDeviceIndex(JSON.parse(await read(deviceIndexPath(row))),row);}catch{missingIndexes.add(row.id);}
  }
  const report = await enrichEvidence(merged,fetcher,{limit:100,budgetMs:160000,forceIds:missingIndexes,onIndex:async(row,index)=>{
    await writeFile(file(deviceIndexPath(row)),JSON.stringify(index)+'\n');
  }});
  const counts=evidenceCounts(report.rows);
  report.sourceChecks={listing:listing.source??'cisco-listing',secondary:second,reconciliation:reconcileListing(report,listing)};
  readSnapshot(report);

  const out = 'dist/pages/';
  await Promise.all([
    mkdir(file(out+'data/'),{recursive:true}),
    mkdir(file('data/'),{recursive:true})
  ]);
  await mkdir(file(out+'data/device-index/'),{recursive:true});
  let indexed=0;const missing=[];
  for(const row of report.rows){
    if(row.impact==='Informational')continue;
    const path=deviceIndexPath(row);
    try{
      validateDeviceIndex(JSON.parse(await read(path)),row);
      await copyFile(file(path),file(out+path));
      indexed++;
    }catch{missing.push(row.id); /* The browser may fetch the revision directly. */ }
  }
  report.deviceIndexes={schema:1,indexed,eligible:counts.eligible,missing};
  report.archives = await publishArchives(report,out);
  report.edition = await publishEdition(report,out);
  const previousHealth = await read('data/update-health.json').then(JSON.parse).catch(()=>[]);
  const health = [{startedAt,checkedAt:report.checkedAt,completedAt:new Date().toISOString(),retries,added,revised,runId:process.env.GITHUB_RUN_ID ?? null,trigger:process.env.GITHUB_EVENT_NAME ?? 'local',verifiedEvidence:counts.verified,eligibleEvidence:counts.eligible,pendingEvidence:counts.pending,sourceChecks:report.sourceChecks,total:report.rows.length},...(Array.isArray(previousHealth)?previousHealth:[])].slice(0,60);
  const healthBytes = JSON.stringify(health)+'\n';
  await Promise.all([writeFile(file(out+'data/update-health.json'),healthBytes),writeFile(file('data/update-health.json'),healthBytes)]);
  const snapshot = JSON.stringify(report) + '\n';
  await Promise.all([
    writeFile(file(out+'index.html'), html),
    ...modules.map(name => copyFile(file(name), file(out+name))),
    writeFile(file(out+'.nojekyll'),''),
    copyFile(file('outlook-bridge.pyw'), file(out+'outlook-bridge.pyw')),
    writeFile(file(out+snapshotPath),snapshot),
    ...assets.map(name=>copyFile(file('ui/'+name),file(out+name))),
    ...Object.entries(pdfAssets).map(([name,source])=>copyFile(new URL(source,dependencyRoot),file(out+name)))
  ]);
  // A public release checks the actual served resources in addition to the data edition.
  const criticalAssets=['index.html','dashboard.js','period-picker.js','styles.css','summary.mjs','share.mjs','devices.mjs','devices.js','device-inventory-example.csv','reports.js','reports.css','dashboard-pdf.mjs','pdfmake.min.js','NotoSansTC-Regular.ttf'];
  const assetHashes=Object.fromEntries(await Promise.all(criticalAssets.map(async name=>[name,createHash('sha256').update(await readFile(file(out+name))).digest('hex')])));
  await writeFile(file(out+'version.json'),JSON.stringify({version:(await read('VERSION')).trim(),edition:report.edition,assetHashes})+'\n');
  // The checked-in snapshot keeps the weekly history across independent runs.
  await writeFile(file(snapshotPath),snapshot);
  console.log('Cisco data verified, '+report.rows.length+' advisories · '+added+' added · '+revised+' revised');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await buildPages();
