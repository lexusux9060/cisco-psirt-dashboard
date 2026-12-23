import {readSnapshot,fetchCiscoListing} from './cisco-listing.mjs';
import {updatePending,weeklyDue,dayMs,localKey} from './summary.mjs';
import {evidenceCounts} from './risk.mjs';

// One definition for deployment freshness and the public monitoring panel.
export function snapshotHealth(input,now=Date.now()) {
  let snapshot;
  try {
    snapshot=readSnapshot(input);
    if(snapshot.rows.length!==input.rows.length) throw Error('Duplicate IDs');
  } catch {
    return {valid:false,listingPending:true,evidence:{eligible:0,verified:0,pending:0,due:0},publish:true};
  }
  const listingPending=updatePending(snapshot,now);
  const evidence=evidenceCounts(snapshot.rows,now);
  const indexed=snapshot.deviceIndexes;
  const indexesPending=Boolean(indexed&&indexed.indexed!==indexed.eligible);
  const missingDue=indexesPending&&(!Array.isArray(indexed.missing)||indexed.missing.some(id=>{
    const retry=Date.parse(snapshot.rows.find(row=>row.id===id)?.evidence?.retryAt);
    return !Number.isFinite(retry)||retry<=now;
  }));
  return {valid:true,listingPending,evidence,indexesPending,publish:listingPending||evidence.due>0||missingDue};
}

// A complete source reconciliation identifies missing IDs without erasing historical records.
export function reconcileListing(snapshot,listing) {
  const ids=new Map(listing.rows.map(row=>[row.id.toLowerCase(),row]));
  const missing=snapshot.rows.filter(row=>Date.parse(row.modified)>=listing.cutoff&&!ids.has(row.id.toLowerCase())).map(row=>row.id);
  const different=snapshot.rows.filter(row=>{
    const latest=ids.get(row.id.toLowerCase());
    return latest&&(latest.impact!==row.impact||latest.published!==row.published||latest.modified!==row.modified||[...latest.cves].sort().join()!==[...row.cves].sort().join());
  }).map(row=>row.id);
  return {checkedAt:listing.checkedAt,missing,different,complete:listing.cutoff<=Date.parse(snapshot.coverageStart+'T00:00:00+08:00')};
}

export const CHECK_HISTORY_URL='https://raw.githubusercontent.com/lexusux9060/cisco-psirt-dashboard/main/data/check-health.json';
export function verifiedCheckHistory(input,edition,now=Date.now()) {
  return (Array.isArray(input)?input:[]).filter(entry=>entry?.edition===edition&&entry.reason==='verified-current'&&
    Number.isFinite(Date.parse(entry.checkedAt))&&Date.parse(entry.checkedAt)<=now+300000&&/^\d+$/.test(String(entry.runId))).sort((a,b)=>b.checkedAt.localeCompare(a.checkedAt));
}

// The weekly checkpoint remains a publication requirement. Each recovery
// run also checks Cisco for later revisions and verifies the deployed edition.
export async function recoveryNeeded(publicSnapshot,expectedSnapshot,fetcher=fetch,now=Date.now()){
  const health=snapshotHealth(publicSnapshot,now);
  if(health.publish)return {...health,reason:'coverage-or-evidence'};
  if(!publicSnapshot.edition||publicSnapshot.edition!==expectedSnapshot?.edition)
    return {...health,publish:true,reason:'deployment-edition'};
  const secondary=publicSnapshot.sourceChecks?.secondary?.state;
  if(['difference','unavailable','fallback'].includes(secondary)&&now-Date.parse(publicSnapshot.checkedAt)>24*3600000)
    return {...health,publish:true,reason:'secondary-source'};
  try{
    const listing=await fetchCiscoListing(publicSnapshot,fetcher,{delays:[1000]});
    const existing=new Map(publicSnapshot.rows.map(row=>[row.id.toLowerCase(),row]));
    const changed=listing.rows.some(row=>{
      const prior=existing.get(row.id.toLowerCase());
      return !prior||prior.modified!==row.modified||prior.published!==row.published||prior.impact!==row.impact||prior.title!==row.title||[...prior.cves].sort().join()!==[...row.cves].sort().join();
    });
    const incoming=new Set(listing.rows.map(r=>r.id.toLowerCase()));
    const knownMissing=new Set((publicSnapshot.sourceChecks?.reconciliation?.missing??[]).map(id=>id.toLowerCase()));
    const missing=publicSnapshot.rows.some(row=>Date.parse(row.modified)>=listing.cutoff&&!incoming.has(row.id.toLowerCase())&&!knownMissing.has(row.id.toLowerCase()));
    const daily=localKey(Date.parse(publicSnapshot.coveredThrough))!==localKey(now);
    return {...health,publish:changed||missing||daily,reason:changed?'new-revision':missing?'source-reconciliation':daily?'daily-coverage':'verified-current',checkedAt:listing.checkedAt,edition:publicSnapshot.edition};
  }catch{
    return {...health,publish:true,reason:'listing-unavailable'};
  }
}

export function firstWeeklySuccess(history,now=Date.now()) {
  const due=weeklyDue(now);
  const latestDue=now<due?due-7*dayMs:due;
  const records=(Array.isArray(history)?history:[]).filter(entry=>Date.parse(entry.checkedAt)>=latestDue);
  const first=records.reduce((prior,entry)=>!prior||Date.parse(entry.checkedAt)<Date.parse(prior.checkedAt)?entry:prior,null);
  return first?{checkedAt:first.checkedAt,delayMinutes:Math.round((Date.parse(first.checkedAt)-latestDue)/60000)}:null;
}
