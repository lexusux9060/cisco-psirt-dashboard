const CISCO_LISTING = 'https://sec.cloudapps.cisco.com/security/center/publicationService.x';
const LISTING_PAGE_SIZE = 100;
const UTC_DAY = 86400000;

export function advisoryActivityInRange(row, from, until) {
  const modified = Date.parse(row.modified);
  if (modified >= from && modified < until) return modified;
  const published = Date.parse(row.published);
  return published >= from && published < until ? published : null;
}

function readListingRow(item) {
  const id = typeof item?.identifier === 'string' ? item.identifier : '';
  const title = typeof item?.title === 'string' ? item.title.trim() : '';
  const first = Date.parse(item?.firstPublished);
  const last = Date.parse(item?.lastPublished);
  const impact = SIR.find(value => value.toLowerCase() === String(item?.severity ?? '').trim().toLowerCase()) ?? null;
  if (!/^cisco-sa-[a-z\d.-]+$/i.test(id) || !title || !Number.isFinite(first) || !Number.isFinite(last) || first > last) {
    throw new Error('Unexpected Cisco publication metadata');
  }
  return {
    id, title, impact,
    published: new Date(first).toISOString(),
    modified: new Date(last).toISOString(),
    url: advisoryUrl(id),
    cves: [...new Set(String(item.cve ?? '').match(/\bCVE-\d{4}-\d{4,}\b/gi) ?? [])].map(cve => cve.toUpperCase())
  };
}

export async function fetchCiscoListing(report, fetcher = fetch) {
  const previousRevisionCheck = Date.parse(report.revisionCoveredThrough);
  const backfill = report.revisionCoverageStart !== report.coverageStart || !Number.isFinite(previousRevisionCheck);
  const checkpoint = Math.min(Date.now(), previousRevisionCheck);
  const cutoff = backfill
    ? Date.parse(report.coverageStart + 'T00:00:00+08:00')
    : checkpoint - 7 * UTC_DAY;
  if (!Number.isFinite(cutoff)) throw new Error('Cisco reporting period is missing');
  const recent = new Map();
  const maximumPages = backfill ? 8 : 3;
  for (let offset = 0; offset < maximumPages * LISTING_PAGE_SIZE; offset += LISTING_PAGE_SIZE) {
    const url = new URL(CISCO_LISTING);
    url.search = new URLSearchParams({
      publicationTypeIDs: '1', offset: String(offset), limit: String(LISTING_PAGE_SIZE), sort: '-last_published', criteria: 'exact'
    });
    const response = await fetcher(url.href, {
      credentials: 'omit',
      cache: 'no-store',
      signal: AbortSignal.timeout(6500)
    });
    if (!response.ok) throw new Error('Cisco listing HTTP ' + response.status);
    const body = await response.json();
    if (!Array.isArray(body) || !body.length || body.length > LISTING_PAGE_SIZE) {
      throw new Error('Cisco listing returned an unexpected page');
    }
    const rows = body.map(readListingRow);
    if (rows.some((row, index) => index > 0 && row.modified > rows[index - 1].modified)) {
      throw new Error('Cisco listing was not sorted by revision time');
    }
    for (const row of rows) {
      if (Date.parse(row.modified) < cutoff) continue;
      const key = row.id.toLowerCase();
      if (row.modified >= (recent.get(key)?.modified ?? '')) recent.set(key, row);
    }
    const total = Number(body[0]?.totalCount);
    if (Date.parse(rows.at(-1).modified) < cutoff || (Number.isSafeInteger(total) && offset + body.length >= total)) {
      return { rows: [...recent.values()], cutoff, checkedAt: new Date().toISOString() };
    }
    if (body.length < LISTING_PAGE_SIZE) throw new Error('Cisco listing did not cover the requested period');
  }
  throw new Error('Cisco listing did not reach the last verified period');
}

export function mergeCiscoListing(report, listing, productsById = new Map()) {
  const start = Date.parse(report.coverageStart + 'T00:00:00+08:00');
  const checkedAt = Date.parse(listing.checkedAt);
  const oldVerified = Date.parse(report.checkedAt);
  const through = Date.parse(report.coveredThrough);
  if (!Number.isFinite(start) || !Number.isFinite(checkedAt) || through < listing.cutoff) {
    throw new Error('Live listing cannot be merged with the current report');
  }
  const rowsById = new Map(report.rows.map(row => [row.id.toLowerCase(), row]));
  let added = 0;
  let revised = 0;
  for (const row of listing.rows) {
    if (advisoryActivityInRange(row, start, checkedAt + 1) === null) continue;
    const key = row.id.toLowerCase();
    const existing = rowsById.get(key);
    if (existing?.modified > row.modified) continue;
    const detail = productsById.get(key);
    const explicitDetail = detail?.productEvidence === 'Cisco 受影響產品資料';
    const keepReviewedProducts = existing && existing.productEvidence !== 'Cisco 公告標題';
    const products = keepReviewedProducts ? existing.products : explicitDetail ? detail.products
      : row.impact === 'Informational' ? [] : tagsFor(row.title);
    const productEvidence = keepReviewedProducts ? existing.productEvidence : explicitDetail
      ? detail.productEvidence : 'Cisco 公告標題';
    rowsById.set(key, {
      ...row,
      cves: [...new Set([...row.cves, ...(detail?.cves ?? []), ...(existing?.cves ?? [])])],
      products: products.length ? products : ['其他'],
      productEvidence
    });
    if (!existing) added++;
    else if (row.modified > (existing.modified ?? new Date(oldVerified).toISOString())) revised++;
  }
  const reportCheckedAt = new Date(Math.max(checkedAt, oldVerified)).toISOString();
  return {
    added, revised,
    report: {
      ...report,
      revisionCoverageStart: listing.cutoff <= start ? report.coverageStart : report.revisionCoverageStart,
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
  const path = row.url + '/csaf/' + row.id + '.json';
  const response = await fetcher(path, {
    credentials: 'omit',
    signal: AbortSignal.timeout(4200)
  });
  if (!response.ok) throw new Error('Cisco CSAF HTTP ' + response.status);
  const document = await response.json();
  const advisory = toAdvisory(document);
  if (advisory.id.toLowerCase() !== row.id.toLowerCase() ||
    Date.parse(advisory.published) !== Date.parse(row.published)) throw new Error('Cisco CSAF dates or ID do not match');
  return advisory;
}

export async function fetchCiscoProductDetails(report, listing, fetcher = fetch) {
  const known = new Map(report.rows.map(row => [row.id.toLowerCase(), row]));
  const cutoff = Date.parse(report.coverageStart + 'T00:00:00+08:00');
  const candidates = listing.rows.filter(row => {
    if (advisoryActivityInRange(row, cutoff, Infinity) === null || row.impact === 'Informational') return false;
    const previous = known.get(row.id.toLowerCase());
    return !previous || previous.productEvidence === 'Cisco 公告標題';
  }).slice(0, 6);
  const details = await Promise.allSettled(candidates.map(row => fetchCiscoProductDetail(row, fetcher)));
  return new Map(details.filter(detail => detail.status === 'fulfilled').map(detail => {
    return [detail.value.id.toLowerCase(), detail.value];
  }));
}
