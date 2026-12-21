import {advisorySources, canonicalProducts, ciscoTimeoutMs, knownProductNames, matchesRevision, tagsFor, toAdvisory} from './catalog.mjs';

// Human-reviewed Cisco advisory product sections, pinned to their exact revisions.
// Absence from one source alone does not establish that a product is unaffected.
const articleReviews = new Map([
  ['cisco-sa-nginx-nov-2026-e8jska2s', {
    revision:'2026-12-17T20:53:21.980Z', affected:[], unaffected:['IOS XR'],
    note:'Cisco 公告產品表將 IOS XR 列為不受影響，與 CSAF 分類存在差異。'
  }],
  ['cisco-sa-asaftd-authbypass-h79qd82x', {
    revision:'2026-12-17T19:43:20.267Z', affected:['Cisco SASE'], unaffected:[],
    note:'Cisco 原公告亦列出 Cisco Secure Access，該雲端服務已由 Cisco 修正。'
  }],
  ['cisco-sa-asaftd-vpn-rce-r4rhz4qv', {
    revision:'2026-12-16T16:00:00.000Z', affected:[], unaffected:[], exploitation:'known',
    note:'Cisco 公告指出已發現實際利用情形。'
  }]
]);

export function currentEvidence(row) {
  const evidence = row.evidence;
  return evidence?.revision === row.modified ? evidence : null;
}

export function evidenceFromCsaf(doc, row) {
  const detail = toAdvisory(doc);
  if (!matchesRevision(detail,row)) throw new Error('Cisco evidence revision mismatch');
  const vulnerabilities = doc.vulnerabilities ?? [];
  const ratings = vulnerabilities.flatMap(v=>(v.scores ?? []).flatMap(score =>
    ['cvss_v4','cvss_v3','cvss_v2'].map(key=>score[key]?.baseScore)
  )).filter(score=>Number.isFinite(score) && score>=0 && score<=10);
  const affectedNames = knownProductNames(doc);
  const csafProducts = tagsFor(affectedNames.join(' · '));
  const remediations = vulnerabilities.flatMap(v=>v.remediations ?? []);
  const notes = doc.document.notes ?? [];
  const fixedIds = new Set(vulnerabilities.flatMap(v=>[
    ...(v.product_status?.fixed ?? []), ...(v.product_status?.first_fixed ?? [])
  ]));
  const fixedNames = [];
  function visit(branches) {
    for (const branch of branches ?? []) {
      if (fixedIds.has(branch.product?.product_id)) fixedNames.push(branch.product.name);
      visit(branch.branches);
    }
  }
  visit(doc.product_tree?.branches);
  for (const product of [...(doc.product_tree?.full_product_names ?? []),
    ...(doc.product_tree?.relationships ?? []).map(r=>r.full_product_name)]) {
    if (fixedIds.has(product?.product_id)) fixedNames.push(product.name);
  }
  const known = vulnerabilities.some(v=>(v.threats ?? []).some(t=>
    /exploit/i.test(t.category ?? '') && /\b(?:active exploitation|actively exploited|known exploited|exploitation has been observed|aware of (?:active|malicious) exploitation)\b/i.test(t.details ?? '') &&
    !/\b(?:not|no|unaware)\b/i.test(t.details ?? '')
  ) || (v.flags ?? []).some(f=>f.label==='known_exploited'));
  const hasFix = fixedIds.size || remediations.some(r=>r.category==='vendor_fix');
  const hasFixNote = notes.some(n=>n.title?.trim().toLowerCase()==='fixed software' && n.text?.trim());
  return {
    revision:row.modified, csaf:true, checkedAt:new Date().toISOString(),
    csafProducts, affectedNames:affectedNames.slice(0,30),
    maxCvss:ratings.length ? Math.max(...ratings) : null,
    exploitation:known ? 'known' : 'unknown',
    fixStatus:hasFix ? 'available' : hasFixNote ? 'details' : 'unknown',
    fixedVersions:[...new Set(fixedNames.filter(Boolean))].slice(0,12)
  };
}

// Cisco's product-status tables are structured separately from prose. Only
// explicit affected/bug-ID rows are positive evidence. Negative rows are
// retained for review because a family can contain both affected and safe models.
function articleText(html) {
  return html.replace(/<script\b[\s\S]*?<\/script>/gi,' ').replace(/<style\b[\s\S]*?<\/style>/gi,' ')
    .replace(/<[^>]+>/g,' ').replace(/&nbsp;|&#160;/gi,' ').replace(/&amp;/gi,'&').replace(/\s+/g,' ').trim();
}
export function evidenceFromArticle(html,row) {
  const text=articleText(html);
  const stamp=label=>text.match(new RegExp(label+'\\s*:?\\s*(\\d{4} [A-Za-z]+ \\d{1,2} \\d{2}:\\d{2} GMT)','i'))?.[1];
  const revision=stamp('Last Updated') || stamp('First Published');
  if (!text.toLowerCase().includes(row.id.toLowerCase()) ||
      Math.floor(Date.parse(revision)/60000)!==Math.floor(Date.parse(row.modified)/60000)) throw Error('Article revision mismatch');
  const affected=new Set(), unaffected=new Set();
  for (const table of html.matchAll(/<table\b[^>]*>[\s\S]*?<\/table>/gi)) {
    if (!/Cisco Product\s+Status or Bug ID/i.test(articleText(table[0]))) continue;
    for (const tr of table[0].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const cells=[...tr[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(c=>articleText(c[1]));
      if (cells.length<2) continue;
      const [name,status]=cells;
      const target=/^Not affected\b/i.test(status) ? unaffected :
        /\b(?:CSC[a-z]{2}\d{5}|Affected)\b/i.test(status) && !/\b(?:not|investigating|under investigation)\b/i.test(status) ? affected : null;
      if (target) for (const product of tagsFor(name)) target.add(product);
    }
  }
  const exploitationSection=text.match(/Exploitation and Public Announcements\s+([\s\S]*?)(?:Source|Revision History|URL|Legal Disclaimer)/i)?.[1] ?? '';
  const known=/\b(?:aware of (?:active|malicious) exploitation|has been exploited|observed exploitation|actively exploited)\b/i.test(exploitationSection) &&
    !/\b(?:not aware|no evidence|unaware)\b/i.test(exploitationSection);
  return {articleCheckedAt:new Date().toISOString(), articleAffected:[...affected],
    articleNotAffected:[...unaffected].filter(p=>!affected.has(p)),article:true,...(known?{exploitation:'known'}:{})};
}

export function applyEvidence(row, csafEvidence = currentEvidence(row), articleEvidence = null) {
  const review = articleReviews.get(row.id.toLowerCase());
  const article = review?.revision===row.modified ? review : null;
  if (!csafEvidence && !article && !articleEvidence) return row;
  const evidence = {...csafEvidence,...articleEvidence, revision:row.modified};
  evidence.article = Boolean(article || evidence.article);
  if (article || articleEvidence) evidence.articleCheckedAt = articleEvidence?.articleCheckedAt ?? evidence.articleCheckedAt ?? new Date().toISOString();
  if (article) {
    evidence.articleAffected = [...new Set([...(evidence.articleAffected ?? []),...article.affected])];
    evidence.articleNotAffected = [...new Set([...(evidence.articleNotAffected ?? []),...article.unaffected])];
    evidence.articleNote = article.note;
    if (article.exploitation) evidence.exploitation = article.exploitation;
  }
  const sourceProducts = evidence.csafProducts?.length ? evidence.csafProducts : row.products;
  const excluded = (article?.unaffected ?? []).filter(p=>sourceProducts.includes(p));
  const additions = (evidence.articleAffected ?? []).filter(p=>!sourceProducts.includes(p));
  const negative = (evidence.articleNotAffected ?? []).filter(p=>sourceProducts.includes(p));
  evidence.conflicts = [...new Set([...excluded,...additions,...negative])];
  const retained = row.productEvidence==='Cisco 公告原文' ? row.products : [];
  const products = canonicalProducts([...sourceProducts,...retained,...(evidence.articleAffected ?? [])].filter(p=>!excluded.includes(p)));
  return {...row, evidence, products:products.length ? products : ['其他'],
    productEvidence:article ? 'Cisco 公告原文複核' : evidence.csafProducts?.length ? 'Cisco CSAF' : row.productEvidence,
    ...(article || evidence.csafProducts?.length ? {productsVerifiedAt:row.modified,productAttempts:0} : {})};
}

export async function enrichEvidence(report, fetcher = fetch, {limit=32,budgetMs=75000}={}) {
  const pending = report.rows.filter(r=>r.impact!=='Informational' && (!currentEvidence(r)?.csaf || !currentEvidence(r)?.article))
    .sort((a,b)=>b.modified.localeCompare(a.modified)).slice(0,limit);
  const replacements = new Map();
  const deadline = Date.now()+budgetMs;
  let cursor = 0;
  async function worker() {
    while (Date.now()<deadline && cursor<pending.length) {
      const row = pending[cursor++];
      let csaf = currentEvidence(row);
      let article = null;
      for (const source of csaf?.csaf ? [] : advisorySources(row)) {
        if (Date.now()>=deadline) break;
        try {
          const response = await fetcher(source,{credentials:'omit',signal:AbortSignal.timeout(Math.max(1,Math.min(ciscoTimeoutMs,deadline-Date.now())))});
          if (!response.ok) continue;
          const evidence = evidenceFromCsaf(await response.json(),row);
          csaf = {...csaf,...evidence};
          break;
        } catch {}
      }
      if (!csaf?.article && Date.now()<deadline) {
        try {
          const response=await fetcher(row.url,{credentials:'omit',signal:AbortSignal.timeout(Math.max(1,Math.min(ciscoTimeoutMs,deadline-Date.now())))});
          if (response.ok) article=evidenceFromArticle(await response.text(),row);
        } catch {}
      }
      replacements.set(row.id,applyEvidence(row,csaf,article));
    }
  }
  await Promise.all(Array.from({length:Math.min(6,pending.length)},worker));
  return {...report,rows:report.rows.map(row=>replacements.get(row.id) ?? applyEvidence(row))};
}

export function riskInfo(row) {
  const e = currentEvidence(row);
  return {
    known:e?.exploitation==='known',
    score:Number.isFinite(e?.maxCvss) ? e.maxCvss : null,
    fix:e?.fixStatus==='available' ? '有修正資訊' : e?.fixStatus==='details' ? '請核對 Cisco 修正說明' : '修正狀態待確認',
    conflict:Array.isArray(e?.conflicts) ? e.conflicts : [],
    evidence:e
  };
}
export function uniqueCves(rows) {
  return new Set(rows.flatMap(r=>r.cves.map(cve=>cve.toUpperCase()))).size;
}
