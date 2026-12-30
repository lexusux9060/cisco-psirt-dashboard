// Interactive requests share the same time limit as the Pages build.
export const ciscoTimeoutMs = 12000;
export const CSAF = 'https://www.cisco.com/.well-known/csaf/';
const advisoryBase = 'https://sec.cloudapps.cisco.com/security/center/content/CiscoSecurityAdvisory/';
const productRules = [
  ['Nexus',/\bNexus\b/i], ['ACI',/\bACI\b|Application (?:Centric Infrastructure|Policy Infrastructure Controller)|\bAPIC\b/i],
  ['IOS-XE',/\bIOS[ -]?XE\b/i], ['Duo',/\bDuo\b/i],
  ['Cisco SASE',/\bSASE\b|\bSecure Access\b|\bUmbrella\b/i],
  ['ASA',/Adaptive Security Appliance|\bASA\b|\bASAv\b/i], ['FTD',/Threat Defense|\bFTD\b/i],
  ['Firepower',/\bFirepower\b/i], ['ISE',/Identity Services Engine|\bISE\b/i],
  ['Secure Firewall',/\bSecure Firewall\s+(?:200|1200|3100|4200|6100)\s+Series\b/i],
  ['Industrial Security',/\b3000 Series Industrial Security Appliances\b/i],
  ['WLC',/Wireless (?:LAN )?Controller|\bWLC\b|Catalyst 9800/i],
  ['IOS',/\bIOS\b(?![ -](?:XE|XR))/i], ['IOS XR',/\bIOS[ -]XR\b/i], ['NX-OS',/\bNX[ -]OS\b/i],
  ['FMC',/Firewall Management Center|\bFMC\b/i], ['SD-WAN',/\bSD[ -]WAN\b|\bvManage\b|\bvSmart\b|\bvBond\b/i],
  ['UCS',/\bUCS\b|Unified Computing System/i], ['Expressway',/\bExpressway\b|\bVCS\b/i],
  ['URWB',/\bURWB\b|Ultra-Reliable Wireless Backhaul/i],
  ['Secure Email',/\b(?:Secure Email|Email Security Appliance|ESA)\b/i],
  ['Secure Endpoint',/\b(?:Secure Endpoint|AMP for Endpoints)\b/i],
  ['Secure Client',/\b(?:Secure Client|AnyConnect)\b/i],
  ['Meraki',/\bMeraki\b/i],
  ['Unified Communications',/\b(?:Unified Communications|CUCM|Unity Connection|Emergency Responder)\b/i],
  ['Contact Center',/\b(?:Finesse|Unified Contact Center|Unified Intelligence Center|UCCX|UCCE|CUIC|Unified Customer Voice Portal)\b/i],
  ['BroadWorks',/\bBroadWorks\b/i],
  ['SSM On-Prem',/\b(?:License(?: \(Smart Software Manager\))?|Smart Software Manager|SSM) On[- ]Prem\b/i],
  ['ThousandEyes',/\bThousandEyes\b/i],
  ['Snort',/\bOpen Source Snort(?:\s*[23])?\b|\bUTD SNORT IPS Engine\b/i],
  ['Secure Workload',/\bSecure Workload\b/i],
  ['Secure Network Analytics',/\bSecure Network Analytics\b/i],
  ['Intersight',/\bIntersight\b/i],
  ['Catalyst Center',/\b(?:Catalyst Center|DNA Center)\b/i],
  ['MDS 9000',/\bMDS\s*9000\b/i],
  ['Crosswork',/\bCrosswork\b/i],
  ['FXOS',/\b(?:FXOS|Firepower eXtensible Operating System)\b/i],
  ['Smart PHY',/\bSmart PHY\b/i],
  ['Business Process Automation',/\bBusiness Process Automation\b/i],
  ['Private 5G',/\bPrivate 5G\b/i],
  ['NFVIS',/\b(?:NFVIS|Enterprise Network Function Virtualization Infrastructure Software)\b/i],
  ['Optical Network Controller',/\bOptical Network Controller\b/i],
  ['Developer Sandbox',/\bDeveloper Sandbox\b/i],
  ['Webex',/\bWebex\b/i]
];
export const SIR = ['Critical','High','Medium','Low','Informational'];
export const PRODUCTS = [...productRules.map(([name]) => name), '其他'];

export function normalizeProductText(text) {
  return text.replace(/\bIOS[\s‐‑–-]*XE\b/gi, 'IOS-XE');
}

export function canonicalProducts(names) {
  const labels = new Set(names.map(normalizeProductText));
  const known = PRODUCTS.filter(name => name !== '其他' && labels.has(name));
  return known.length || !labels.has('其他') ? known : ['其他'];
}

export function tagsFor(text) {
  const normalized = normalizeProductText(text);
  return productRules.filter(([, rule]) => rule.test(normalized)).map(([label]) => label);
}
export const isAdvisoryId = id => typeof id==='string' && /^cisco-sa-[a-z\d_.-]+$/i.test(id);
export function advisoryUrl(id) {
  if(!isAdvisoryId(id))throw new Error('Invalid advisory ID');
  return advisoryBase+id;
}
export function knownProductNames(doc) {
  const ids=new Set((doc.vulnerabilities??[]).flatMap(v=>v.product_status?.known_affected??[]));
  const labels=new Map(), relations=new Map();
  function walk(nodes,prior=[]){
    for(const b of nodes??[]){
      const names=['product_family','product_name'].includes(b.category)?[...prior,b.name]:prior;
      if(b.product?.product_id)labels.set(b.product.product_id,names.length?names:[b.product.name]);
      walk(b.branches,names);
    }
  }
  walk(doc.product_tree?.branches);
  for(const p of doc.product_tree?.full_product_names??[])if(p.product_id)labels.set(p.product_id,[p.name]);
  for(const r of doc.product_tree?.relationships??[]){
    if(r.full_product_name?.product_id)relations.set(r.full_product_name.product_id,[r.product_reference,r.relates_to_product_reference]);
  }
  const found=new Set(), visited=new Set();
  function visit(id){
    if(visited.has(id))return;
    visited.add(id);
    for(const name of labels.get(id)??[])if(name)found.add(name);
    for(const link of relations.get(id)??[])visit(link);
  }
  for(const id of ids)visit(id);
  return [...found];
}
export function toAdvisory(csaf) {
  const document = csaf.document;
  const tracking = document?.tracking;
  const published = Date.parse(tracking?.initial_release_date);
  if (!tracking?.id || !Number.isFinite(published) || !document.title) {
    throw new Error('Invalid Cisco advisory document');
  }
  const names = knownProductNames(csaf);
  const products = tagsFor(names.length ? names.join(' · ') : document.title);
  const severity = String(document.aggregate_severity?.text ?? '').toLowerCase();
  const impact = SIR.find(name => name.toLowerCase() === severity);
  return {
    id: tracking.id, title: document.title, url: advisoryUrl(tracking.id),
    published: new Date(published).toISOString(),
    revision: Date.parse(tracking.current_release_date),
    impact: impact ?? (document.category === 'csaf_informational_advisory' ? 'Informational' : null),
    products: products.length ? products : ['其他'],
    cves: [...new Set((csaf.vulnerabilities ?? []).map(item => item.cve)
      .filter(cve => /^CVE-\d{4}-\d{4,}$/.test(cve ?? '')))],
    productEvidence: names.length ? 'Cisco 受影響產品資料' : 'Cisco 公告標題'
  };
}

export function advisorySources(row) {
  const year = new Date(row.published).getUTCFullYear();
  return [advisoryUrl(row.id) + '/csaf/' + row.id + '.json',
    CSAF + year + '/' + row.id.toLowerCase() + '.json'];
}

// Cisco's listing may contain seconds omitted by CSAF. Both product labels
// and report text must describe the same revision as the selected row.
export function matchesRevision(detail, row) {
  return detail.id.toLowerCase() === row.id.toLowerCase() &&
    detail.published === row.published && Number.isFinite(detail.revision) &&
    Math.floor(detail.revision / 60000) === Math.floor(Date.parse(row.modified) / 60000);
}
