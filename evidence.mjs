import {currentEvidence, evidenceSchema, evidenceDue, needsEvidence} from './risk.mjs';
export {currentEvidence,riskInfo,uniqueCves} from './risk.mjs';
import {advisorySources, canonicalProducts, ciscoTimeoutMs, knownProductNames, matchesRevision, tagsFor, toAdvisory} from './catalog.mjs';
import {productFacts, makeDeviceIndex, devicePlatforms} from './devices.mjs';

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

export function evidenceFromCsaf(doc, row) {
  const detail = toAdvisory(doc);
  if (!matchesRevision(detail,row)) throw new Error('Cisco evidence revision mismatch');
  const vulnerabilities = doc.vulnerabilities ?? [];
  const ratings = vulnerabilities.flatMap(v=>(v.scores ?? []).flatMap(score =>
    ['cvss_v4','cvss_v3','cvss_v2'].map(key=>score[key]?.baseScore)
  )).filter(score=>Number.isFinite(score) && score>=0 && score<=10);
  const affectedNames = knownProductNames(doc);
  const facts=productFacts(doc);
  const affectedIds=vulnerabilities.flatMap(v=>v.product_status?.known_affected??[]);
  const factProducts=canonicalProducts(affectedIds.flatMap(id=>facts.get(id)?.platforms??[]));
  const osProducts=canonicalProducts(affectedIds.flatMap(id=>{
    const fact=facts.get(id);
    return fact?.version?fact.platforms.filter(p=>devicePlatforms.includes(p)):[];
  }));
  const csafProducts = factProducts.length?factProducts:tagsFor(affectedNames.join(' · '));
  const unmappedNames=affectedNames.filter(name=>!tagsFor(name).length && !/^(?:Cisco|All|All versions|All products)$/i.test(name));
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
    revision:row.modified, csaf:true, schema:evidenceSchema, checkedAt:new Date().toISOString(),
    csafProducts, osProducts, affectedNames:affectedNames.slice(0,120), unmappedNames:unmappedNames.slice(0,100),
    maxCvss:ratings.length ? Math.max(...ratings) : null,
    cvssByCve:vulnerabilities.filter(v=>/^CVE-\d{4}-\d{4,}$/i.test(v.cve ?? '')).map(v=>({cve:v.cve,scores:(v.scores??[]).flatMap(s=>['cvss_v4','cvss_v3','cvss_v2'].flatMap(k=>Number.isFinite(s[k]?.baseScore)?[{version:s[k].version??k,score:s[k].baseScore}]:[])).filter(s=>s.score>=0&&s.score<=10)})),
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
  const affected=new Set(), unaffected=new Set(), unmapped=new Set(), fixPlan=[], scopes=[], explicitExcluded=new Set(), conditional=new Set();
  for (const table of html.matchAll(/<table\b[^>]*>[\s\S]*?<\/table>/gi)) {
    if (!/Cisco Product\s+Status or Bug ID/i.test(articleText(table[0]))) continue;
    for (const tr of table[0].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const cells=[...tr[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(c=>articleText(c[1]));
      if (cells.length<2) continue;
      const [name,status]=cells;
      const target=/^Not affected\b/i.test(status) ? unaffected :
        /\b(?:CSC[a-z]{2}\d{5}|Affected)\b/i.test(status) && !/\b(?:not|investigating|under investigation)\b/i.test(status) ? affected : null;
      if (target) {
        const labels=tagsFor(name);
        scopes.push({product:name,status:target===affected?'affected':'not-affected',detail:status});
        if(target===unaffected&&labels.length===1&&/^(?:Cisco\s+)?(?:IOS(?:[ -](?:XE|XR))?|NX[ -]OS|(?:Secure Firewall )?(?:ASA|FTD|FMC)|ISE|FXOS) Software$/i.test(name))explicitExcluded.add(labels[0]);
        for (const product of labels) target.add(product);
        if (target===affected && !labels.length && name.trim()) unmapped.add(name);
        if(target===affected&&cells[2]&&cells[2]!=='-'&&fixPlan.length<40){
          const detail=cells[2].slice(0,180);
          const state=/cloud remediated|no customer action/i.test(detail)?'cloud-remediated':/TBD|\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+20\d\d\b/i.test(detail)?'date-listed':'version-listed';
          fixPlan.push({product:name,state,detail});
        }
      }
    }
  }
  const headings=[...html.matchAll(/<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/gi)];
  const section=title=>{
    const index=headings.findIndex(h=>articleText(h[1]).toLowerCase()===title.toLowerCase());
    if(index<0)return '';
    const heading=headings[index];
    return articleText(html.slice(heading.index+heading[0].length,headings[index+1]?.index??html.length));
  };
  const vulnerable=section('Vulnerable Products');
  const notVulnerable=section('Products Confirmed Not Vulnerable');
  const positiveText=vulnerable.match(/(?:This vulnerability|These vulnerabilities|The vulnerability) affects? Cisco[^.!?]+/i)?.[0]??'';
  const negativeText=notVulnerable.match(/(?:Cisco has confirmed that|Cisco confirms that) (?:this vulnerability|these vulnerabilities) (?:does|do) not affect[^.!?]+/i)?.[0]??'';
  const proseAffected=tagsFor(positiveText.split(/\b(?:if|when|that is|that are)\b/i)[0]);
  const proseExcluded=tagsFor(negativeText);
  if(positiveText)scopes.push({product:positiveText,status:'affected',detail:'原文適用條件'});
  if(negativeText)scopes.push({product:negativeText,status:'not-affected',detail:'原文排除條件'});
  if(/\b(?:if|when|unless|configured|enabled)\b/i.test(vulnerable+' '+negativeText)){
    for(const p of [...proseAffected,...tagsFor(negativeText)])conditional.add(p);
  }
  // A model or configuration exception does not exclude an entire platform.
  const broadExcluded=proseExcluded.filter(p=>{
    const named=negativeText.replace(/^.*?do(?:es)? not affect\s+/i,'');
    return !/\b(?:if|when|unless|configured|enabled|and|or|series|PIC|controller|virtual)\b/i.test(named)&&
      tagsFor(named).length===1&&/\bsoftware\b/i.test(named);
  });
  const tableFound=affected.size||unaffected.size||unmapped.size;
  for(const product of proseAffected)affected.add(product);
  for(const product of broadExcluded)unaffected.add(product);
  const exploitationSection=section('Exploitation and Public Announcements')||text.match(/Exploitation and Public Announcements\s+([\s\S]*?)(?:Source|Revision History|URL|Legal Disclaimer)/i)?.[1]||'';
  const clauses=exploitationSection.split(/[.!?;]|\b(?:but|however)\b/i);
  const known=clauses.some(clause=>/\b(?:aware of (?:active|malicious) exploitation|has been exploited|observed exploitation|actively exploited)\b/i.test(clause)&&! /\b(?:not aware|no evidence|unaware|not been|no known)\b/i.test(clause));
  const hasKnownException=/\b(?:known to be actively exploited|known to have been exploited)\b/i.test(text)&&/\bexcept as (?:otherwise )?noted\b/i.test(exploitationSection);
  const relatedAdvisories=hasKnownException?[...new Set([...html.matchAll(/href=["'](?:https:\/\/sec\.cloudapps\.cisco\.com)?\/security\/center\/content\/CiscoSecurityAdvisory\/(cisco-sa-[\w.-]+)["'][^>]*>([^<]*(?:Static Credential|Authentication Bypass)[^<]*)<\/a>/gi)].map(m=>m[1]).filter(id=>id.toLowerCase()!==row.id.toLowerCase()))]:[];
  return {articleCheckedAt:new Date().toISOString(), articleAffected:[...affected], productScopes:scopes, explicitExcluded:[...explicitExcluded].filter(p=>!affected.has(p)), conditionalProducts:[...conditional], relatedAdvisories,
    articleNotAffected:[...unaffected].filter(p=>!affected.has(p)),articleUnmapped:[...unmapped],article:true,
    articleMode:tableFound?'product-table':proseAffected.length||proseExcluded.length?'explicit-prose':'revision',fixPlan,...(known?{exploitation:'known'}:hasKnownException?{exploitation:'contains-known'}:/\b(?:not aware of (?:any )?(?:public announcements|malicious use|exploitation)|no evidence of exploitation)\b/i.test(exploitationSection)?{exploitation:'not-reported'}:{})};
}

export function applyEvidence(row, csafEvidence = currentEvidence(row), articleEvidence = null) {
  const review = articleReviews.get(row.id.toLowerCase());
  const article = review?.revision===row.modified ? review : null;
  if (!csafEvidence && !article && !articleEvidence) return row;
  const evidence = {...csafEvidence,...articleEvidence, revision:row.modified};
  evidence.article = Boolean(article || evidence.article);
  if(['known','contains-known'].includes(csafEvidence?.exploitation)&&articleEvidence?.exploitation==='not-reported'){
    evidence.exploitation=csafEvidence.exploitation;evidence.exploitationConflict=true;
  }
  if (article || articleEvidence) evidence.articleCheckedAt = articleEvidence?.articleCheckedAt ?? evidence.articleCheckedAt ?? new Date().toISOString();
  if (article) {
    evidence.articleAffected = [...new Set([...(evidence.articleAffected ?? []),...article.affected])];
    evidence.articleNotAffected = [...new Set([...(evidence.articleNotAffected ?? []),...article.unaffected])];
    evidence.articleNote = article.note;
    if (article.exploitation) evidence.exploitation = article.exploitation;
  }
  // Source labels are derived from structured status relationships. Raw hardware
  // names remain in evidence for review without reintroducing a false OS tag.
  if(!evidence.csafProducts?.length){
    const mapped=tagsFor((evidence.affectedNames??[]).join(' · '));
    if(mapped.length)evidence.csafProducts=canonicalProducts(mapped);
  }
  // Reclassify formerly unmapped exact product names using the new catalog.
  // Hardware labels remain separate from OS/version inference in device checks.
  const mapped=canonicalProducts((evidence.unmappedNames??[]).flatMap(name=>tagsFor(name)));
  if (mapped.length) evidence.csafProducts=canonicalProducts([...(evidence.csafProducts??[]),...mapped]);
  const sourceProducts = evidence.csafProducts?.length ? evidence.csafProducts : row.products;
  const excluded = [...new Set([...(article?.unaffected??[]),...(evidence.explicitExcluded??[])])].filter(p=>sourceProducts.includes(p));
  const additions = (evidence.articleAffected ?? []).filter(p=>!sourceProducts.includes(p));
  const negative = (evidence.articleNotAffected ?? []).filter(p=>sourceProducts.includes(p));
  evidence.sourceAdditions=additions;
  evidence.conflicts = [...new Set([...excluded,...negative])];
  const retained = row.productEvidence==='Cisco 公告原文'&&!evidence.csafProducts?.length ? row.products : [];
  const products = canonicalProducts([...sourceProducts,...retained,...(evidence.articleAffected ?? [])].filter(p=>!excluded.includes(p)));
  evidence.unmappedNames=[...new Set([...(evidence.unmappedNames??[]),...(evidence.articleUnmapped??[])])].filter(n=>!tagsFor(n).length);
  if (evidence.unmappedNames.length && !products.includes('其他')) products.push('其他');
  return {...row, evidence, products:products.length ? products : ['其他'],
    productEvidence:article ? 'Cisco 公告原文複核' : evidence.csafProducts?.length ? 'Cisco CSAF' : evidence.articleAffected?.length?'Cisco 公告產品表':row.productEvidence,
    ...(article || evidence.csafProducts?.length || evidence.articleAffected?.length ? {productsVerifiedAt:row.modified,productAttempts:0} : {})};
}

export async function enrichEvidence(report, fetcher = fetch, {limit=32,budgetMs=75000,now=Date.now(),signal,onIndex,forceIds=new Set()}={}) {
  const pending=report.rows.filter(r=>evidenceDue(r,now)||(forceIds.has(r.id)&&!(Date.parse(currentEvidence(r)?.retryAt)>now))).sort((a,b)=>
    (currentEvidence(a)?.attempts??0)-(currentEvidence(b)?.attempts??0) ||
    Number(b.impact==='Critical')-Number(a.impact==='Critical') ||
    b.modified.localeCompare(a.modified)).slice(0,limit);
  const replacements = new Map();
  const deadline=Date.now()+budgetMs;
  let cursor=0;
  async function request(url,kind,row) {
    // One bounded attempt per source. Next scheduled batch handles transient failure.
    if (Date.now()>=deadline || signal?.aborted) throw Error('budget');
    const timeout=AbortSignal.timeout(Math.max(1,Math.min(ciscoTimeoutMs,deadline-Date.now())));
    const response=await fetcher(url,{credentials:'omit',signal:signal?AbortSignal.any([signal,timeout]):timeout});
    if (!response.ok) throw Error('http-'+response.status);
    if(kind==='article')return evidenceFromArticle(await response.text(),row);
    const doc=await response.json();
    const evidence=evidenceFromCsaf(doc,row);
    if(onIndex)await onIndex(row,makeDeviceIndex(doc,row));
    return evidence;
  }
  async function worker() {
    while (Date.now()<deadline && cursor<pending.length && !signal?.aborted) {
      const row=pending[cursor++];
      let csaf=currentEvidence(row), article=null, csafError=null, articleError=null;
      const migration=csaf?.schema!==evidenceSchema;
      const priorAttempts=csaf?.attempts??0;
      for (const source of csaf?.csaf&&!migration&&!forceIds.has(row.id)?[]:advisorySources(row)) {
        if (Date.now()>=deadline || signal?.aborted) break;
        try {
          const result=await request(source,'csaf',row);
          csaf={...csaf,...result};
          csafError=null;
          break;
        } catch (err) {csafError=String(err.message).startsWith('http-')?err.message:'source-unavailable';}
      }
      if ((!csaf?.article || migration || !csaf?.articleMode) && Date.now()<deadline&&!signal?.aborted) {
        try {article=await request(row.url,'article',row);}
        catch(err){articleError=String(err.message).startsWith('http-')?err.message:'source-unavailable';}
      }
      const result=applyEvidence(row,csaf??{revision:row.modified},article);
      const e=result.evidence;
      const attemptedAt=new Date(now).toISOString();
      if (needsEvidence(result)||csafError||articleError||!e.articleMode) {
        e.attempts=priorAttempts+1;
        e.attemptedAt=attemptedAt;
        e.retryAt=new Date(now+Math.min(8*3600000,15*60000*2**Math.min(5,priorAttempts))).toISOString();
        e.errors=[csafError,articleError].filter(Boolean);
        // A previous schema is still readable but does not count as newly verified.
        if (!e.articleMode) e.article=false;
      } else {
        e.attempts=0;
        e.attemptedAt=attemptedAt;
        delete e.retryAt;
        delete e.errors;
      }
      replacements.set(row.id,result);
    }
  }
  await Promise.all(Array.from({length:Math.min(6,pending.length)},worker));
  return {...report,rows:report.rows.map(row=>replacements.get(row.id)??applyEvidence(row))};
}
