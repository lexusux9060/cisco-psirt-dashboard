import {readSnapshot,fetchCiscoListing} from './cisco-listing.mjs';
import {updatePending,weeklyDue,dayMs} from './summary.mjs';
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
  return {valid:true,listingPending,evidence,publish:listingPending||evidence.due>0};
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
    return {...health,publish:changed,reason:changed?'new-revision':'verified-current'};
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
