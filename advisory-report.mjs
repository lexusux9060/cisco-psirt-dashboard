// Cisco publishes version tables in its Fixed Software note. Remediation
// records may only say that a fix exists, so prefer the note when present.
export function advisoryReport(document, row) {
  const advisory = toAdvisory(document);
  if (advisory.id.toLowerCase() !== row.id.toLowerCase()) {
    throw new Error('Cisco advisory ID mismatch');
  }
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
  const products = row.productEvidence !== 'Cisco 公告標題' ? row.products : advisory.products;
  const affectedNames = uniqueText(knownProductNames(document));
  return {
    published: advisory.published,
    impact: row.impact ?? advisory.impact,
    products: products.some(product => product !== '其他') ? products
      : affectedNames.length ? affectedNames : row.products,
    scores: [...byCve].map(([cve, values]) => ({cve, values: [...values]})),
    summary: summary.length ? summary : uniqueText(vulnerabilities.flatMap(item =>
      (item.notes ?? []).filter(entry => ['summary', 'description'].includes(entry.category)).map(entry => entry.text))),
    workarounds: workarounds.length ? workarounds : remediationText(['workaround', 'mitigation']),
    fixedSoftware: fixedSoftware.length ? fixedSoftware : [
      ...remediationText(['vendor_fix', 'no_fix_planned', 'none_available']), ...fixedNames
    ]
  };
}

export async function fetchAdvisoryReport(row, fetcher = fetch) {
  const url = advisoryUrl(row.id);
  const year = new Date(row.published).getUTCFullYear();
  const sources = [url + '/csaf/' + row.id + '.json', CSAF + year + '/' + row.id.toLowerCase() + '.json'];
  for (const source of sources) {
    try {
      const response = await fetcher(source, {signal: AbortSignal.timeout(5500)});
      if (!response.ok) continue;
      return advisoryReport(await response.json(), row);
    } catch {
      // Cisco also publishes the same advisory in its public CSAF index.
    }
  }
  throw new Error('Cisco advisory details unavailable');
}
