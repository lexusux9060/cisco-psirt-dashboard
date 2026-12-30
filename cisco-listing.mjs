import { SIR, advisorySources, advisoryUrl, isAdvisoryId, canonicalProducts, ciscoTimeoutMs, matchesRevision, tagsFor, toAdvisory } from './catalog.mjs';

const CISCO_LISTING = 'https://sec.cloudapps.cisco.com/security/center/publicationService.x';
const LISTING_PAGE_SIZE = 100;
const UTC_DAY = 86400000;

export function advisoryActivityInRange(row, from, until) {
  const dates=[row.modified,row.published,...(row.revisionDates??[])].map(Date.parse);
  const activity=dates.filter(date=>date>=from&&date<until);
  return activity.length?Math.max(...activity):null;
}

export function readListingRow(item) {
  const id = typeof item?.identifier === 'string' ? item.identifier : '';
  const title = typeof item?.title === 'string' ? item.title.trim() : '';
  const first = Date.parse(item?.firstPublished);
  const last = Date.parse(item?.lastPublished);
  const impact = SIR.find(value => value.toLowerCase() === String(item?.severity ?? '').trim().toLowerCase()) ?? null;
  if (!isAdvisoryId(id) || !title || !Number.isFinite(first) || !Number.isFinite(last) || first > last) {
    throw new CiscoListingError('validation','Unexpected Cisco publication metadata');
  }
  return {
    id, title, impact,
    published: new Date(first).toISOString(),
    modified: new Date(last).toISOString(),
    url: advisoryUrl(id),
    cves: [...new Set(String(item.cve ?? '').toUpperCase().match(/\bCVE-\d{4}-\d{4,}\b/g) ?? [])]
  };
}

export class CiscoListingError extends Error {
  constructor(code, message, {retryable = true, status, retryAfter = 0} = {}) {
    super(message);
    this.name = 'CiscoListingError';
    this.code = code;
    this.retryable = retryable;
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

export function listingErrorMessage(error) {
  if (error?.code === 'timeout') return 'Cisco 查詢逾時';
  if (error?.code === 'network') return '無法連線至 Cisco（可能為網路或瀏覽器限制）';
  if (error?.code === 'http') return 'Cisco 服務回應 HTTP ' + error.status;
  if (error?.code === 'validation') return 'Cisco 公告清單驗證未通過';
  return '資料讀取或處理失敗';
}

export function retryAfterMs(value, now = Date.now()) {
  if (!value) return 0;
  const ms = /^\d+$/.test(value) ? Number(value)*1000 : Date.parse(value)-now;
  return Number.isFinite(ms) ? Math.min(30000,Math.max(0,ms)) : 0;
}

// Retry the whole listing so partial pages from different attempts never mix.
export async function fetchCiscoListing(report, fetcher = fetch, {
  delays = [1000, 2000, 4000], wait = ms=>new Promise(resolve=>setTimeout(resolve,ms)),
  onRetry = ()=>{}, full = false
} = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetchListingOnce(report,fetcher,full);
    } catch (error) {
      const failure = error instanceof CiscoListingError ? error :
        new CiscoListingError('validation', 'Cisco listing validation failed', {retryable:false});
      if (!failure.retryable || attempt >= delays.length) throw failure;
      const delay = Math.max(delays[attempt],failure.retryAfter || 0);
      onRetry({attempt:attempt+2, total:delays.length+1, delay, error:failure});
      await wait(delay);
    }
  }
}

export function listingCutoff(report,now=Date.now()) {
  const previousRevisionCheck = Date.parse(report.revisionCoveredThrough);
  const backfill = Boolean(report.backfillPending || !report.revisionCoverageStart || !Number.isFinite(previousRevisionCheck));
  const checkpoint = Math.min(now, previousRevisionCheck);
  const cutoff = backfill
    ? Date.parse(report.coverageStart + 'T00:00:00+08:00')
    : checkpoint - 7 * UTC_DAY;
  if (!Number.isFinite(cutoff)) throw new CiscoListingError('validation','Cisco reporting period is missing',{retryable:false});
  return {cutoff,backfill};
}

async function fetchListingOnce(report, fetcher, full = false) {
  const startedAt=Date.now();
  const {cutoff,backfill}=full ? {cutoff:Date.parse(report.coverageStart+'T00:00:00+08:00'),backfill:true} : listingCutoff(report,startedAt);
  const recent = new Map();
  let previousTime;
  let expectedCount;
  // Continue over the full bounded history after a large batch or outage.
  const maximumPages = backfill ? 60 : 30;
  for (let offset = 0; offset < maximumPages * LISTING_PAGE_SIZE; offset += LISTING_PAGE_SIZE) {
    const url = new URL(CISCO_LISTING);
    url.search = new URLSearchParams({
      publicationTypeIDs: '1', offset: String(offset), limit: String(LISTING_PAGE_SIZE), sort: '-last_published', criteria: 'exact'
    });
    let response;
    try {
      response = await fetcher(url.href, {
        credentials: 'omit', cache: 'no-store',
        signal: AbortSignal.timeout(ciscoTimeoutMs)
      });
    } catch (error) {
      const timeout = error?.name === 'TimeoutError' || error?.name === 'AbortError' ||
        ['UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT','ETIMEDOUT'].includes(error?.cause?.code);
      throw new CiscoListingError(timeout?'timeout':'network',timeout?'Cisco listing timed out':'Cisco listing connection failed');
    }
    if (!response.ok) {
      const status = response.status;
      throw new CiscoListingError('http','Cisco listing HTTP '+status,{
        status,retryable:status===408 || status===429 || status>=500,
        retryAfter: retryAfterMs(response.headers?.get('Retry-After'))
      });
    }
    let body;
    try {
      body = await response.json();
    } catch (error) {
      const timeout = error?.name === 'TimeoutError' || error?.name === 'AbortError';
      throw new CiscoListingError(timeout?'timeout':'validation',timeout?'Cisco response timed out':'Cisco response is not a valid JSON listing');
    }
    if (!Array.isArray(body) || !body.length || body.length > LISTING_PAGE_SIZE) {
      throw new CiscoListingError('validation','Cisco listing returned an unexpected page');
    }
    const rows = body.map(readListingRow);
    for (const row of rows) {
      if (previousTime && row.modified > previousTime) throw new CiscoListingError('validation','Cisco listing was not sorted by revision time');
      previousTime = row.modified;
      if (Date.parse(row.modified) < cutoff) continue;
      const key = row.id.toLowerCase();
      if (recent.has(key)) throw new CiscoListingError('validation','Cisco listing has overlapping results');
      recent.set(key, row);
    }
    // A missing count cannot establish completeness on a short page.
    const raw = body[0].totalCount;
    const count = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : raw;
    const consumed = offset + body.length;
    if (Number.isSafeInteger(count) && count > 0) {
      if (count < consumed || (expectedCount !== undefined && count !== expectedCount)) {
        throw new CiscoListingError('validation','Cisco listing count changed during pagination');
      }
      expectedCount = count;
    }
    if (Date.parse(previousTime) < cutoff || consumed === expectedCount) {
      return { rows: [...recent.values()], cutoff, checkedAt: new Date(startedAt).toISOString() };
    }
    if (body.length < LISTING_PAGE_SIZE) throw new CiscoListingError('validation','Cisco listing did not cover the requested period');
  }
  throw new CiscoListingError('validation','Cisco listing did not reach the last verified period');
}

// Verified against the affected product tables at advisoryUrl(id). A new revision
// expires the review, even if the advisory title is unchanged.
const reviewedProducts = new Map([
  ['cisco-sa-nov2026-java-rce-eca6ss9z', {
    // Only the affected table, not the list of priority products under review.
    modified: '2026-12-02T19:47:23.483Z',
    products: ['Contact Center','SSM On-Prem','Secure Workload','Secure Network Analytics','Intersight']
  }],
  ['cisco-sa-php-october26-jj384daq', {
    modified: '2026-11-06T14:21:13.540Z', products: ['Duo', 'ISE', 'Expressway', 'URWB']
  }],
  ['cisco-sa-phpaftershell-nov-2026-kt9pl4xe', {
    modified: '2026-12-01T16:11:16.000Z', products: ['Duo', 'Expressway', 'URWB']
  }],
  ['cisco-sa-oct2026-node-js-jj3sq19u', {
    modified: '2026-12-09T18:24:24.017Z', products: ['Nexus', 'Duo', 'NX-OS', 'Secure Endpoint', 'Secure Workload']
  }],
  ['cisco-sa-nginx-nov-2026-e8jska2s', {
    modified: '2026-12-08T19:25:19.490Z', products: ['Nexus', 'ISE', 'NX-OS', 'UCS']
  }],
  ['cisco-sa-snmpv3-qkeyvzsy', {
    modified: '2026-12-10T22:30:25.450Z', products: ['IOS-XE', 'IOS']
  }]
]);

// Existing verified rows predate the new categories. Bind each known_affected
// product name from Cisco CSAF to its revision, so older browser caches migrate too.
const affectedNames = new Map([
  ['cisco-sa-auth-bypass-broadwor-57m9dmm5', '2026-09-16T16:00:00.000Z', ["Cisco BroadWorks"]],
  ['cisco-sa-bworks-xxe-uwud7cet', '2026-11-13T17:38:56.520Z', ["Cisco BroadWorks"]],
  ['cisco-sa-clamav-multi-e93m3vda', '2026-12-04T17:26:50.223Z', ["Cisco Secure Endpoint"]],
  ['cisco-sa-cucm-access-pw9e8jt2', '2026-10-21T16:00:00.000Z', ["Cisco Unified Communications Manager"]],
  ['cisco-sa-cucm-xss-5mqn2u5z', '2026-11-04T16:00:00.000Z', ["Cisco Unified Communications Manager"]],
  ['cisco-sa-cuic-sql-inject-2qbfwsm5', '2026-10-20T12:53:16.573Z', ["Cisco Unified Intelligence Center"]],
  ['cisco-sa-esa-afw-zqyjkjxp', '2026-10-14T16:00:00.000Z', ["Cisco Secure Email"]],
  ['cisco-sa-esa-code-inj-8zuterfw', '2026-12-09T16:00:00.000Z', ["Cisco Secure Email"]],
  ['cisco-sa-esa-inj-2blvgmhx', '2026-11-03T17:05:12.640Z', ["Cisco Secure Email"]],
  ['cisco-sa-esa-smime-disc-dzw4redy', '2026-09-08T11:22:17.773Z', ["Cisco Secure Email"]],
  ['cisco-sa-finesse-ssrf-mmsuyugs', '2026-12-03T13:30:20.697Z', ["Cisco Finesse","Cisco Unified Contact Center Express"]],
  ['cisco-sa-hardening-esa-dfcrfxkm', '2026-10-14T16:00:43.907Z', ["Cisco Secure Email and Web Manager","Cisco Secure Email"]],
  ['cisco-sa-hardening-meraki-os-drbex9gh', '2026-11-09T17:55:54.737Z', ["Cisco Meraki MV Firmware","Cisco Meraki MX Firmware","Cisco Meraki MR Wireless Access Points Software"]],
  ['cisco-sa-hardening-ssm-ph77wdhf', '2026-10-07T16:00:00.000Z', ["Cisco License On-Prem"]],
  ['cisco-sa-opensrc-snort3-2fxgjpfe', '2026-10-21T16:00:00.000Z', ["Cisco Open Source Snort3"]],
  ['cisco-sa-sec-client-priv-esc-muf8ezdm', '2026-10-21T16:00:00.000Z', ["Cisco Secure Client"]],
  ['cisco-sa-ssm-access-nttb2dhe', '2026-10-07T16:00:00.000Z', ["Cisco License On-Prem"]],
  ['cisco-sa-teva-os-command-w4gao6jp', '2026-09-16T16:00:00.000Z', ["Cisco ThousandEyes Enterprise Agent","Cisco ThousandEyes Endpoint Agent"]],
  ['cisco-sa-voice-hardening-twgbh9e3', '2026-10-27T14:46:44.520Z', ["Cisco Emergency Responder","Cisco Unified Communications Manager","Cisco Unified Communications Manager IM and Presence Service","Cisco Unity Connection"]]
].map(([id,modified,names])=>[id,{modified,names}]));

function normalizeRow(input) {
  const row = { ...input, modified: input.modified ?? input.published };
  const review = reviewedProducts.get(row.id.toLowerCase());
  const products = canonicalProducts(row.products ?? []);
  const normalized = { ...row, url: advisoryUrl(row.id), products: products.length ? products : ['其他'] };
  if (row.evidence?.revision === row.modified) {
    if (row.evidence.unmappedNames?.length && !normalized.products.includes('其他')) normalized.products.push('其他');
    return normalized;
  }
  const affected = affectedNames.get(row.id.toLowerCase());
  if (affected && affected.modified === row.modified) {
    const verified = tagsFor(affected.names.join(' · '));
    if (verified.length) return {...normalized,products:verified,productEvidence:'Cisco 受影響產品資料',
      productsVerifiedAt:row.modified,productAttempts:0};
  }
  if (review && review.modified === row.modified) {
    return { ...normalized, products: review.products, productEvidence: 'Cisco 公告原文',
      productsVerifiedAt: row.modified, productAttempts: 0 };
  }
  if (row.impact !== 'Informational' && row.productsVerifiedAt !== row.modified) {
    normalized.productEvidence = row.productEvidence === 'Cisco 公告標題' ? 'Cisco 公告標題' : '產品待複核';
  }
  return normalized;
}

export function normalizeReport(report) {
  const rows = new Map();
  for (const item of report.rows) {
    const key = item.id.toLowerCase();
    const existing = rows.get(key);
    if (!existing || (item.modified ?? item.published) >= (existing.modified ?? existing.published)) {
      rows.set(key, normalizeRow(item));
    }
  }
  return { ...report, rows: [...rows.values()] };
}

// Validate shared and browser snapshots separately, before changing UI state.
export function readSnapshot(report, {archive = false} = {}) {
  const isTime = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
  const isDay = value => /^\d{4}-\d{2}-\d{2}$/.test(value) && isTime(value) &&
    new Date(value).toISOString().slice(0, 10) === value;
  const isList = value => Array.isArray(value) && value.every(item => typeof item === 'string');
  if (!Array.isArray(report?.rows) || (!archive && !report.rows.length) ||
      !isDay(report.coverageStart) || !isDay(report.revisionCoverageStart) ||
      ![report.checkedAt, report.coveredThrough, report.revisionCoveredThrough].every(isTime) ||
      Date.parse(report.revisionCoveredThrough) > Date.parse(report.checkedAt) ||
      Date.parse(report.coveredThrough) > Date.parse(report.checkedAt) ||
      Date.parse(report.checkedAt) > Date.now()+5*60000 ||
      Date.parse(report.coverageStart)>Date.parse(report.coveredThrough) ||
      Date.parse(report.revisionCoverageStart)>Date.parse(report.revisionCoveredThrough)) {
    throw new Error('Invalid snapshot coverage');
  }
  for (const row of report.rows) {
    const modified = row?.modified ?? row?.published;
    if (row?.evidence && row.evidence.revision===modified) {
      const e=row.evidence;
      if (['csafProducts','articleAffected','articleNotAffected','conflicts','fixedVersions','affectedNames','unmappedNames','articleUnmapped','errors'].some(key=>e[key]!=null&&!isList(e[key])) ||
          ['checkedAt','articleCheckedAt','attemptedAt','retryAt'].some(key=>e[key]!=null&&!isTime(e[key])) ||
          (e.maxCvss!=null&&(!Number.isFinite(e.maxCvss)||e.maxCvss<0||e.maxCvss>10)) ||
          (e.articleNote!=null&&typeof e.articleNote!=='string') ||
          ['fixPlan','cvssByCve','productScopes'].some(key=>e[key]!=null&&!Array.isArray(e[key])) ||
          ['osProducts','explicitExcluded','conditionalProducts','relatedAdvisories','sourceAdditions'].some(key=>e[key]!=null&&!isList(e[key])) ||
          (e.relatedAdvisories??[]).some(id=>!isAdvisoryId(id))) throw new Error('Invalid advisory evidence');
    }
    if (typeof row?.id !== 'string' || typeof row.title !== 'string' || !row.title.trim() ||
        !isTime(row.published) || !isTime(modified) || Date.parse(modified) < Date.parse(row.published) ||
        !isList(row.products) || !isList(row.cves) ||
        (row.revisionDates!=null&&(!isList(row.revisionDates)||row.revisionDates.some(d=>!isTime(d)||Date.parse(d)<Date.parse(row.published)||Date.parse(d)>Date.parse(modified)))) ||
        !row.cves.every(cve => /^CVE-\d{4}-\d{4,}$/i.test(cve)) ||
        !(row.impact === null || SIR.includes(row.impact))) {
      throw new Error('Invalid snapshot record');
    }
  }
  if (archive) {
    // Freeze the original labels. Later manual product reviews only apply to live data.
    const ids = new Set();
    const rows = report.rows.map(row => {
      const key = row.id.toLowerCase();
      if (ids.has(key)) throw new Error('Duplicate archived advisory');
      ids.add(key);
      return {...row, modified:row.modified ?? row.published, url:advisoryUrl(row.id)};
    });
    return {...report, rows};
  }
  return normalizeReport(report);
}

function combineRows(report, listing) {
  const rows = new Map(report.rows.map(row => [row.id.toLowerCase(), normalizeRow(row)]));
  const start = Date.parse(report.coverageStart + 'T00:00:00+08:00');
  const checkedAt = Date.parse(listing.checkedAt);
  let added = 0;
  let revised = 0;
  for (const row of listing.rows) {
    if (advisoryActivityInRange(row, start, checkedAt + 1) === null) continue;
    const key = row.id.toLowerCase();
    const existing = rows.get(key);
    if (existing?.modified > row.modified) continue;
    const changed = !existing || row.modified !== existing.modified;
    if (!existing) added++;
    else if (changed) revised++;
    const productInfo = changed ? {
      products: row.impact === 'Informational' ? ['其他'] : tagsFor(row.title),
      productEvidence: 'Cisco 公告標題', productAttempts: 0
    } : existing;
    const cves = changed ? row.cves : [...new Set([...row.cves, ...existing.cves])];
    const revisionDates=[...new Set([...(existing?.revisionDates??[]),...(existing?[existing.modified]:[]),row.modified])].sort();
    rows.set(key, normalizeRow({ ...productInfo, ...row, cves, revisionDates }));
  }
  return { rows, added, revised };
}

export function mergeCiscoListing(report, listing, productsById = new Map()) {
  const start = Date.parse(report.coverageStart + 'T00:00:00+08:00');
  const checkedAt = Date.parse(listing.checkedAt);
  const oldVerified = Date.parse(report.checkedAt);
  const through = Date.parse(report.coveredThrough);
  if (!Number.isFinite(start) || !Number.isFinite(checkedAt) || through < listing.cutoff) {
    throw new Error('Live listing cannot be merged with the current report');
  }
  const { rows: rowsById, added, revised } = combineRows(report, listing);
  for (const [id, detail] of productsById) {
    const row = rowsById.get(id);
    if (!row || row.productsVerifiedAt === row.modified) continue;
    if (!detail) {
      row.productAttempts = (row.productAttempts ?? 0) + 1;
      row.productAttemptedAt = listing.checkedAt;
      continue;
    }
    row.products = canonicalProducts(detail.products);
    row.productEvidence = detail.productEvidence;
    row.productsVerifiedAt = row.modified;
    row.productAttempts = 0;
    delete row.productAttemptedAt;
    row.cves = [...new Set([...row.cves, ...detail.cves])];
  }
  const reportCheckedAt = new Date(Math.max(checkedAt, oldVerified)).toISOString();
  return {
    added, revised,
    report: {
      ...report,
      // The listing carries first/last publication, not every historical revision.
      revisionCoverageStart: report.revisionCoverageStart ?? (listing.cutoff <= start ? report.coverageStart : null),
      revisionCoveredThrough: new Date(Math.max(checkedAt, Date.parse(report.revisionCoveredThrough) || 0)).toISOString(),
      checkedAt: reportCheckedAt,
      sourceCheckedAt: reportCheckedAt,
      coveredThrough: new Date(Math.max(through, checkedAt)).toISOString(),
      stale: false,
      backfillPending: false,
      rows: [...rowsById.values()].sort((a, b) => b.published.localeCompare(a.published) || a.id.localeCompare(b.id))
    }
  };
}

async function fetchCiscoProductDetail(row, fetcher) {
  for (const source of advisorySources(row)) {
    try {
      const response = await fetcher(source, { credentials: 'omit', signal: AbortSignal.timeout(ciscoTimeoutMs) });
      if (!response.ok) continue;
      const detail = toAdvisory(await response.json());
      if (detail.productEvidence === 'Cisco 受影響產品資料' && matchesRevision(detail, row)) return detail;
    } catch {
      // Try the secondary Cisco index, then retain a pending entry for the next pass.
    }
  }
  return null;
}

export async function fetchCiscoProductDetails(report, listing, fetcher = fetch, { budgetMs = 10500 } = {}) {
  const { rows } = combineRows(report, listing);
  const candidates = [...rows.values()].filter(row =>
    row.impact !== 'Informational' && row.productsVerifiedAt !== row.modified
  ).sort((a, b) => (a.productAttempts ?? 0) - (b.productAttempts ?? 0)
    || (a.productAttemptedAt ?? '').localeCompare(b.productAttemptedAt ?? '')
    || b.modified.localeCompare(a.modified));
  const deadline = Date.now() + budgetMs;
  const results = new Map();
  let next = 0;
  async function worker() {
    while (next < candidates.length && Date.now() < deadline) {
      const row = candidates[next++];
      const detail = await fetchCiscoProductDetail(row, fetcher);
      results.set(row.id.toLowerCase(), detail);
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, candidates.length) }, worker));
  return results;
}
