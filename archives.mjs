import { readSnapshot } from './cisco-listing.mjs';
import { covered, dayMs, inPeriod, isoStart, localKey, weekStart } from './summary.mjs';
import { normalizeProductText } from './catalog.mjs';
import {riskChanges} from './risk.mjs';

const weekMs = 7 * dayMs;
export const isWeek = value => typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value)
  && Number.isFinite(isoStart(value)) && localKey(weekStart(isoStart(value))) === value;

export function makeArchive(report, version) {
  const end = weekStart(Date.parse(report.checkedAt));
  const start = end - weekMs;
  if (report.stale || report.backfillPending || !covered(report,start,end)) return null;
  // Include the comparison week, never earlier archives or the still-open week.
  const {coverageStart,revisionCoverageStart,coveredThrough,revisionCoveredThrough,checkedAt} = report;
  const ids = new Set(inPeriod(report.rows,start-weekMs,end).map(row=>row.id));
  const rows = report.rows.filter(row=>ids.has(row.id)).map(row=>({
    ...row, products:[...new Set(row.products.map(normalizeProductText))]
  }));
  return {schema:1,week:localKey(start),version,snapshot:{
    coverageStart,revisionCoverageStart,coveredThrough,revisionCoveredThrough,checkedAt,rows
  }};
}

export function readArchive(input, week) {
  if (!isWeek(week) || input?.schema !== 1 || input.week !== week ||
      !/^(?:v\d+\.\d+\.\d+|[a-f0-9]{40})$/.test(input.version)) throw new Error('Invalid archive');
  const snapshot = readSnapshot(input.snapshot,{archive:true});
  const start = isoStart(week), end = start + weekMs;
  if (weekStart(Date.parse(snapshot.checkedAt)) !== end || !covered(snapshot,start,end) ||
      snapshot.stale || snapshot.backfillPending ||
      inPeriod(snapshot.rows,start-weekMs,end).length !== snapshot.rows.length) {
    throw new Error('Invalid archive coverage');
  }
  return {...input, snapshot};
}

export async function verifyArchive(bytes, entry, {checkDate=true} = {}) {
  const digest = await crypto.subtle.digest('SHA-256',bytes);
  const hash = Array.from(new Uint8Array(digest), n=>n.toString(16).padStart(2,'0')).join('');
  if (hash !== entry.sha256) throw new Error('Archive checksum mismatch');
  const archive = readArchive(JSON.parse(new TextDecoder().decode(bytes)),entry.week);
  if (checkDate && archive.snapshot.checkedAt !== entry.checkedAt) throw new Error('Archive date mismatch');
  return archive;
}

export function compareWeek(archive, latest) {
  const from = isoStart(archive.week), until = from + weekMs;
  if (!covered(latest,from,until)) return null;
  const index = data => new Map(inPeriod(data.rows,from,until).map(row=>[row.id.toLowerCase(),row]));
  const frozen = index(archive.snapshot), current = index(latest);
  const changes = [];
  for (const [key,before] of frozen) {
    const after = current.get(key);
    const reasons = [];
    if (!after) reasons.push('移出本週');
    else {
      if (before.modified !== after.modified || before.published !== after.published) reasons.push('日期變更');
      if (before.impact !== after.impact) reasons.push('等級變更');
      if ([...before.products].sort().join() !== [...after.products].sort().join()) reasons.push('產品變更');
      if (before.title !== after.title || [...before.cves].sort().join() !== [...after.cves].sort().join()) reasons.push('公告內容變更');
      reasons.push(...riskChanges(before,after));
    }
    if (reasons.length) changes.push({row:before,reason:reasons.join('、')});
  }
  for (const [key,row] of current) if (!frozen.has(key)) changes.push({row,reason:'新增至本週'});
  return {frozen:frozen.size,current:current.size,changes};
}

export function newerSnapshot(candidate, baseline) {
  if (!candidate || candidate.incomplete || candidate.stale) return false;
  if (!baseline) return true;
  const delta = key=>Date.parse(candidate[key])-Date.parse(baseline[key]);
  return delta('revisionCoveredThrough') >= 0 && delta('coveredThrough') >= 0 &&
    delta('checkedAt') >= 0 && (delta('checkedAt') > 0 || delta('revisionCoveredThrough') > 0);
}
