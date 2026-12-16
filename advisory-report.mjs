import { advisorySources, ciscoTimeoutMs, knownProductNames, matchesRevision, toAdvisory } from './catalog.mjs';

// Cisco publishes version tables in its Fixed Software note. Remediation
// records may only say that a fix exists, so prefer the note when present.
export function advisoryReport(document, row) {
  const advisory = toAdvisory(document);
  if (!matchesRevision(advisory, row)) throw Object.assign(new Error('Cisco advisory revision mismatch'),{code:'revision'});
  const vulnerabilities = document.vulnerabilities ?? [];
  const notes = document.document.notes ?? [];
  const uniqueText = values => [...new Set(values.filter(value => typeof value === 'string' && value.trim()).map(value => value.trim()))];
  const note = (title) => uniqueText(notes.filter(item => item.title?.trim().toLowerCase() === title).map(item => item.text));
  const remediations = vulnerabilities.flatMap(item => item.remediations ?? []);
  const remediationText = categories => uniqueText(remediations
    .filter(item => categories.includes(item.category))
    .map(item => item.details));
  const summary = uniqueText(notes.filter(item => item.category === 'summary' || item.title?.trim().toLowerCase() === 'summary').map(item => item.text));
  const workarounds = uniqueText([...note('workarounds'), ...note('workarounds and mitigations')]);
  const fixedSoftware = note('fixed software');
  const fixedIds = new Set(vulnerabilities.flatMap(item => [
    ...(item.product_status?.first_fixed ?? []), ...(item.product_status?.fixed ?? [])
  ]));
  const tree = document.product_tree;
  function namesIn(branches) {
    return (branches ?? []).flatMap(branch => [branch.product, ...namesIn(branch.branches)]);
  }
  const fixedNames = fixedIds.size ? uniqueText([
    ...(tree?.full_product_names ?? []),
    ...(tree?.relationships ?? []).map(item=>item.full_product_name),
    ...namesIn(tree?.branches)
  ].filter(product=>fixedIds.has(product?.product_id)).map(product=>product.name)) : [];
  const byCve = new Map([...new Set([...advisory.cves, ...row.cves])].map(cve => [cve, new Set()]));
  for (const vulnerability of vulnerabilities) {
    const scores = byCve.get(vulnerability.cve);
    if (!scores) continue;
    for (const score of vulnerability.scores ?? []) {
      for (const [key, fallback] of [['cvss_v4', '4.0'], ['cvss_v3', '3.x'], ['cvss_v2', '2.0']]) {
        const rating = score[key];
        if (Number.isFinite(rating?.baseScore) && rating.baseScore >= 0 && rating.baseScore <= 10) {
          scores.add(rating.baseScore.toFixed(1) + ' · CVSS ' + (rating.version ?? fallback));
        }
      }
    }
  }

  const affected = row.products.includes('其他') ? knownProductNames(document) : [];
  return {
    affectedName: affected.length === 1 ? affected[0] : null,
    published: row.published,
    impact: row.impact ?? advisory.impact,
    products: row.products,
    scores: [...byCve].map(([cve, values]) => ({cve, values: [...values]})),
    summary: summary.length ? summary : uniqueText(vulnerabilities.flatMap(item =>
      (item.notes ?? []).filter(entry => ['summary', 'description'].includes(entry.category)).map(entry => entry.text))),
    workarounds: workarounds.length ? workarounds : remediationText(['workaround', 'mitigation']),
    fixedSoftware: fixedSoftware.length ? fixedSoftware : [
      ...remediationText(['vendor_fix', 'no_fix_planned', 'none_available']), ...fixedNames
    ]
  };
}

export async function fetchAdvisoryReport(row, fetcher = fetch, signal) {
  let failure = 'network';
  for (const source of advisorySources(row)) {
    signal?.throwIfAborted();
    try {
      const timeout = AbortSignal.timeout(ciscoTimeoutMs);
      const response = await fetcher(source, {
        credentials:'omit',signal:signal ? AbortSignal.any([signal,timeout]) : timeout
      });
      if (!response.ok) continue;
      return advisoryReport(await response.json(),row);
    } catch (error) {
      signal?.throwIfAborted();
      if (error.code === 'revision') failure = 'revision';
      else if (error.name === 'TimeoutError' && failure !== 'revision') failure = 'timeout';
    }
  }
  throw Object.assign(new Error('Cisco advisory details unavailable'),{code:failure});
}

export const detailFields = [
  ['summary','說明'], ['workarounds','Workarounds · 暫時因應措施'], ['fixedSoftware','Fixed Software · 修正版本']
];

// Cisco may explicitly state there is no workaround. This is a supplied field.
// An absent note is a source omission and retrying the same revision cannot fill it.
export function checkReport(details, errors) {
  const retry = [];
  let present = 0;
  const issues = details.map((item,index)=>{
    if (!item) {
      retry.push(index);
      if (errors[index] === 'revision') return 'Cisco 公告版本與所選資料不符，未混用其他版本。';
      return errors[index] === 'timeout' ? '讀取 Cisco 資料逾時。' : '暫時無法讀取 Cisco 詳細資料。';
    }
    const missing = [];
    for (const [key,label] of detailFields) {
      if (item[key]?.some(value=>value.trim())) present++;
      else missing.push(label.split(' · ')[0]);
    }
    return missing.length ? 'Cisco CSAF 未提供「'+missing.join('」、「')+'」。' : '';
  });
  return {present,total:details.length*detailFields.length,issues,retry};
}

export async function loadReportBatch(rows, indices, signal, onProgress, fetcher = fetch) {
  const results = new Map();
  let next = 0;
  async function worker() {
    while (!signal.aborted && next < indices.length) {
      const index = indices[next++];
      try {
        const detail = await fetchAdvisoryReport(rows[index],fetcher,signal);
        results.set(index,{detail,error:null});
      } catch (error) {
        if (signal.aborted) return;
        results.set(index,{detail:null,error:error.code});
      }
      if (!signal.aborted) onProgress(results.size);
    }
  }
  await Promise.all(Array.from({length:Math.min(4,indices.length)},worker));
  signal.throwIfAborted();
  return indices.map(index=>results.get(index));
}
