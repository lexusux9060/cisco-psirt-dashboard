import {readSnapshot} from './cisco-listing.mjs';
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

export function firstWeeklySuccess(history,now=Date.now()) {
  const due=weeklyDue(now);
  const latestDue=now<due?due-7*dayMs:due;
  const records=(Array.isArray(history)?history:[]).filter(entry=>Date.parse(entry.checkedAt)>=latestDue);
  const first=records.reduce((prior,entry)=>!prior||Date.parse(entry.checkedAt)<Date.parse(prior.checkedAt)?entry:prior,null);
  return first?{checkedAt:first.checkedAt,delayMinutes:Math.round((Date.parse(first.checkedAt)-latestDue)/60000)}:null;
}
