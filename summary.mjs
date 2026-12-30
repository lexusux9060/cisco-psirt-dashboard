import { PRODUCTS, SIR, normalizeProductText } from './catalog.mjs';
import { advisoryActivityInRange } from './cisco-listing.mjs';
import {riskInfo, uniqueCves} from './risk.mjs';

export const dayMs = 86400000;
const taipeiOffset = 8 * 3600000;
const dateKey = (time) => new Date(time).toISOString().slice(0,10);
const dayStart = (time) => Math.floor((time + taipeiOffset) / dayMs) * dayMs - taipeiOffset;
export const weekStart = (time) => {
  const start = dayStart(time);
  return start - ((new Date(start + taipeiOffset).getUTCDay() + 6) % 7) * dayMs;
};
export const localKey = (time) => dateKey(time + taipeiOffset);
export const isoStart = (key) => Date.parse(key + 'T00:00:00+08:00');
// Covers a full year even across February 29 (Taipei has no DST).
export const yearHistoryStart = now => localKey(now - 366 * dayMs);
export const dailyTrend = days => days <= 14;

export function calendarPeriod(range) {
  if (!range || ![range.start,range.end].every(key=>typeof key==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(key))) return null;
  const from=isoStart(range.start), end=isoStart(range.end);
  if (!Number.isFinite(from)||!Number.isFinite(end)||end<from||localKey(from)!==range.start||localKey(end)!==range.end) return null;
  const until=end+dayMs;
  return {from,until,days:(until-from)/dayMs};
}

export function calendarWeek(range) {
  const period=calendarPeriod(range);
  return period?.days===7&&weekStart(period.from)===period.from ? range.start : null;
}

export function displayCount(count, complete) {
  if (!complete && count === 0) return '—';
  return String(count);
}

export function covered(data, from, until) {
  return from >= isoStart(data.coverageStart) && from >= isoStart(data.revisionCoverageStart) &&
    until <= Date.parse(data.coveredThrough) && until <= Date.parse(data.revisionCoveredThrough) && !data.incomplete;
}

export function weeklyDue(now) {
  return weekStart(now) + 8 * 3600000;
}

export function updatePending(snapshot, now) {
  const due = weeklyDue(now);
  const latestDue = now < due ? due - 7 * dayMs : due;
  const start = latestDue - 8*3600000 - 7*dayMs;
  return Boolean(snapshot?.incomplete || snapshot?.backfillPending || snapshot?.stale) ||
    !(isoStart(snapshot?.coverageStart) <= start) || !(isoStart(snapshot?.revisionCoverageStart) <= start) ||
    !(Date.parse(snapshot?.revisionCoveredThrough) >= latestDue) ||
    !(Date.parse(snapshot?.coveredThrough) >= latestDue);
}

// Published coverage is authoritative. Workflow information is only used to explain a delay.
export function sharedUpdateState(snapshot, now, runs = []) {
  if (!snapshot) return 'unavailable';
  if (!updatePending(snapshot,now)) return 'healthy';
  const due = weeklyDue(now);
  const relevant = runs.filter(run=>Date.parse(run.created_at) >= (now<due ? due-7*dayMs : due));
  if (relevant.some(run=>['queued','in_progress','waiting','requested','pending'].includes(run.status))) return 'running';
  const latest = relevant.sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at))[0];
  if (latest?.status==='completed' && ['failure','timed_out','startup_failure','cancelled','action_required'].includes(latest.conclusion)) return 'failed';
  return 'delayed';
}

export function inPeriod(rows, from, until) {
  const result = [];
  for (const row of rows) {
    const activity = advisoryActivityInRange(row, from, until);
    if (activity === null) continue;
    const first = Date.parse(row.published);
    const change = first >= from && first < until ? '首次發布' : '修訂';
    result.push({ ...row, activity, change });
  }
  return result;
}

function matchQuery(row, query) {
  if (!query) return true;
  if (/^cve-\d{4}-\d{4,}$/i.test(query)) return row.cves.some(id => id.toLowerCase() === query);
  if (/^cisco-sa-.+-[a-z0-9]{8}$/i.test(query)) return row.id.toLowerCase() === query;
  if (query.startsWith('cisco-sa-')) return row.id.toLowerCase().includes(query);
  return [row.title, row.id, row.impact, ...row.products, ...row.cves]
    .some(value => value && normalizeProductText(value).toLowerCase().includes(query));
}

function compareRisk(a, b) {
  const rank = row => row.impact ? SIR.indexOf(row.impact) : SIR.length;
  return rank(a) - rank(b);
}

export function sortedRecords(rows, sort) {
  return [...rows].sort((a, b) => (sort === 'priority' ? Number(riskInfo(b).known)-Number(riskInfo(a).known) || compareRisk(a,b) || (riskInfo(b).score ?? -1)-(riskInfo(a).score ?? -1) : sort === 'risk' ? compareRisk(a, b) : 0)
    || b.activity - a.activity || a.id.localeCompare(b.id));
}

function distribution(rows, prior, complete, priorComplete) {
  return SIR.map(name => {
    const total = rows.filter(row => row.impact === name).length;
    const previous = prior.filter(row => row.impact === name).length;
    const difference = total - previous;
    let delta = '前期資料待核對';
    if (complete && priorComplete) {
      delta = difference === 0 ? '與前期持平' : '較前期 ' + (difference > 0 ? '+' : '') + difference;
    }
    return { name, total, display: displayCount(total, complete), delta };
  });
}

// Keep the parent's classification and activity date when opening a chart bucket.
// Re-running inPeriod on each day would double-count a published and revised notice.
export function trendBins(data, {from, until, selected, searchMatches = null}, days) {
  const bins = [];
  for (let start = from; start < until;) {
    const end = Math.min(until, dailyTrend(days) ? start + dayMs : weekStart(start) + 7 * dayMs);
    const matching = selected.filter(row => row.activity >= start && row.activity < end);
    const first = matching.filter(row => row.change === '首次發布').length;
    const hits = searchMatches ? matching.filter(row=>searchMatches.has(row.id)).length : matching.length;
    bins.push({start, end, n:matching.length, hits, first, revised:matching.length-first, known:covered(data,start,end)});
    start = end;
  }
  return bins;
}

export function refreshChanges(previous, rows, period) {
  const changes = [];
  for (const row of rows) {
    const prior = previous.get(row.id.toLowerCase());
    if (prior && prior.modified === row.modified) continue;
    const moved = Boolean(prior && period &&
      advisoryActivityInRange(prior, period.from, period.until) !== null &&
      advisoryActivityInRange(row, period.from, period.until) === null);
    changes.push({row, prior, moved});
  }
  return changes;
}

export function selectionCounts(selected, pageRows, matches) {
  const count = rows => rows.filter(row => selected.has(row.id.toLowerCase())).length;
  const page = count(pageRows);
  const visible = count(matches);
  return {page, other:visible-page, outside:selected.size-visible};
}

// Detail-only changes reuse the period aggregates and chart buckets.
export function withDetails(scope, {query:input, sort, detail}) {
  const raw = (input ?? '').trim().toLowerCase();
  const query = raw.startsWith('cisco-sa-') ? raw : normalizeProductText(raw).toLowerCase();
  const {selected} = scope;
  const ordered = scope.ordered && scope.detailSort === sort ? scope.ordered : sortedRecords(selected,sort);
  const searched = query ? ordered.filter(row=>matchQuery(row,query)) : ordered;
  const inDetail = row => row.activity >= detail.start && row.activity < detail.end;
  return {...scope,detailSort:sort,ordered,
    matching:detail ? searched.filter(inDetail) : searched,
    detailBase:detail ? selected.filter(inDetail).length : selected.length,
    // Keep hits outside a pinned detail bucket so other trend points still show matches.
    searchMatches:query ? new Set(searched.map(row=>row.id)) : null};
}

export function updateTrendHits(bins, {searchMatches, selected}) {
  for (const bin of bins) bin.hits=searchMatches ? 0 : bin.n;
  if (!searchMatches?.size) return;
  for (const row of selected) {
    if (!searchMatches.has(row.id)) continue;
    const bin=bins.find(item=>row.activity>=item.start && row.activity<item.end);
    if (bin) bin.hits++;
  }
}

export function summarize(data, state, now = Date.now()) {
  const custom = calendarPeriod(state.range);
  const anchor = isoStart(state.week);
  const rolling = state.rolling === true;
  const current = custom ? custom.until>now : rolling || anchor === weekStart(now);
  const endOfWeek = anchor + 7 * dayMs;
  const until = custom ? Math.max(custom.from+1,Math.min(now,custom.until)) :
    rolling ? Math.min(now, Date.parse(data.coveredThrough), Date.parse(data.revisionCoveredThrough)) :
    current ? Math.max(anchor + 1, Math.min(now, endOfWeek, Date.parse(data.coveredThrough))) : endOfWeek;
  const from = custom ? custom.from : current ? (!rolling && state.days === 7 ? anchor : dayStart(until - 1) - (state.days - 1) * dayMs) : until - state.days * dayMs;
  const duration = until - from;
  const previous = custom ? from - custom.days * dayMs : rolling ? from - state.days * dayMs : current && state.days === 7 ? from - 7 * dayMs : from - duration;
  const priorUntil = previous + duration;
  const complete = covered(data, from, until);
  const priorComplete = covered(data, previous, priorUntil);

  const byProduct = row => {
    if (state.product === 'group') return row.products.some(product => state.group.includes(product));
    if (state.product === 'watched') return row.products.some(product => state.watched.has(product));
    return !state.product || row.products.includes(state.product);
  };
  const byImpact = row => !state.severity || row.impact === state.severity;
  const byChange = row => !state.change || row.change === state.change;
  const rows = inPeriod(data.rows, from, until).map(row=>state.trendMode==='first'&&row.change==='首次發布'?{...row,activity:Date.parse(row.published)}:row);
  const allGrades = rows.filter(byProduct).filter(byChange);
  const selected = allGrades.filter(byImpact);
  const prior = inPeriod(data.rows, previous, priorUntil).filter(byProduct).filter(byChange);
  const products = PRODUCTS.map(name => {
    const total = selected.filter(row => row.products.includes(name)).length;
    return { name, total, display: displayCount(total, complete) };
  }).sort((a, b) => b.total - a.total);
  const first = selected.filter(row => row.change === '首次發布').length;
  const impact = distribution(allGrades, prior, complete, priorComplete);
  return withDetails({
    from, until, current, complete, priorComplete, selected, products, first, selectedCves:uniqueCves(selected),
    revised: selected.length - first, allCount: allGrades.length, impact,
    unknown: selected.filter(row => !SIR.includes(row.impact)).length,
    reportImpact: state.severity ? distribution(selected, prior.filter(byImpact), complete, priorComplete) : impact
  },state);
}
