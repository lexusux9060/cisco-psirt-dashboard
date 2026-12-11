export const CSAF = 'https://www.cisco.com/.well-known/csaf/';
const advisoryBase = 'https://sec.cloudapps.cisco.com/security/center/content/CiscoSecurityAdvisory/';
const productRules = [
  ['Nexus',/\bNexus\b/i], ['ACI',/\bACI\b|Application (?:Centric Infrastructure|Policy Infrastructure Controller)|\bAPIC\b/i],
  ['IOS XE',/\bIOS[ -]XE\b/i], ['Duo',/\bDuo\b/i],
  ['Cisco SASE',/\bSASE\b|\bSecure Access\b|\bUmbrella\b/i],
  ['ASA',/Adaptive Security Appliance|\bASA\b/i], ['FTD',/Threat Defense|\bFTD\b/i],
  ['Firepower',/\bFirepower\b/i], ['ISE',/Identity Services Engine|\bISE\b/i],
  ['WLC',/Wireless (?:LAN )?Controller|\bWLC\b|Catalyst 9800/i],
  ['IOS',/\bIOS\b(?![ -](?:XE|XR))/i], ['IOS XR',/\bIOS[ -]XR\b/i], ['NX-OS',/\bNX[ -]OS\b/i],
  ['FMC',/Firewall Management Center|\bFMC\b/i], ['SD-WAN',/\bSD[ -]WAN\b|\bvManage\b|\bvSmart\b|\bvBond\b/i],
  ['UCS',/\bUCS\b|Unified Computing System/i], ['Expressway',/\bExpressway\b|\bVCS\b/i],
  ['URWB',/\bURWB\b|Ultra-Reliable Wireless Backhaul/i]
];
const SIR = ['Critical','High','Medium','Low','Informational'];
export function tagsFor(text) {
  return productRules.filter(([,rule])=>rule.test(text)).map(([label])=>label);
}
export function advisoryUrl(id) {
  if(!/^cisco-sa-[a-z\d.-]+$/i.test(id))throw new Error('Invalid advisory ID');
  return advisoryBase+id;
}
export function parseChanges(csv) {
  const records = new Map();
  for(const line of csv.split(/\r?\n/)){
    const [path,stamp]=line.trim().replaceAll('"','').split(',');
    if(!/^\d{4}\/cisco-sa-[a-z\d.-]+\.json$/i.test(path??'')||!Number.isFinite(Date.parse(stamp)))continue;
    if(!records.has(path)||records.get(path)<stamp)records.set(path,stamp);
  }
  if(records.size<100)throw new Error('Cisco returned an incomplete index');
  return [...records].map(([path,stamp])=>({path,stamp})).sort((a,b)=>b.stamp.localeCompare(a.stamp));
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
const visibleText=(html)=>html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,' ').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi,' ').replace(/<[^>]*>/g,' ').replace(/&nbsp;|&#160;/gi,' ').replace(/\s+/g,' ');
export function publisherImpact(html,id) {
  const text=visibleText(html);
  const match=text.match(/\b(Critical|High|Medium|Low|Informational)\s+(?:Advisory|Publication)\s*ID\s*:\s*(cisco-sa-[a-z\d.-]+)\b/i);
  return match?.[2]?.toLowerCase()===id.toLowerCase() ? SIR.find(s=>s.toLowerCase()===match[1].toLowerCase()) : null;
}
export function toAdvisory(csaf,html='') {
  const d=csaf.document,t=d?.tracking;
  if(!t?.id||!Number.isFinite(Date.parse(t.initial_release_date))||!d.title)throw new Error('Invalid Cisco advisory document');
  const url=advisoryUrl(t.id);
  const exact=publisherImpact(html,t.id);
  const aggregate=SIR.find(s=>s.toLowerCase()===String(d.aggregate_severity?.text??'').toLowerCase());
  const impact=exact??aggregate??(d.category==='csaf_informational_advisory'?'Informational':null);
  const names=knownProductNames(csaf);
  const officialAffected=visibleText(html).match(/Status of Affected Cisco Products([\s\S]*?)(?:##|Products Confirmed Not Vulnerable|Workarounds|Fixed Software|Exploitation and Public Announcements)/i)?.[1]??'';
  const products=tagsFor([...(names.length?names:[t.id,d.title]),officialAffected].join(' · '));
  return {id:t.id,title:d.title,published:new Date(t.initial_release_date).toISOString(),impact,products:products.length?products:['其他'],url,
    cves:[...new Set((csaf.vulnerabilities??[]).map(v=>v.cve).filter(v=>/^CVE-\d{4}-\d{4,}$/.test(v??'')))],
    productEvidence:names.length||officialAffected?'Cisco 受影響產品資料':'Cisco 公告標題'};
}
