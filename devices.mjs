import {advisorySources,canonicalProducts,normalizeProductText,tagsFor,toAdvisory,matchesRevision,ciscoTimeoutMs} from './catalog.mjs';
import {riskInfo} from './risk.mjs';

export const devicePlatforms=['IOS-XE','IOS','IOS XR','NX-OS','ACI','ASA','FTD','FMC','FXOS','MDS 9000','ISE','WLC','SD-WAN'];
export const softwareChecker='https://sec.cloudapps.cisco.com/security/center/softwarechecker.x';
const normalize=value=>normalizeProductText(String(value??'')).trim().toLowerCase().replace(/\s+/g,' ');
const validVersion=value=>/^[0-9]+(?:[.][0-9]+)*(?:\([0-9a-z]+\)[0-9]*)?(?:[a-z][0-9a-z]*|[-_+][0-9a-z]+(?:[.\-_+][0-9a-z]+)*)?$/i.test(value)&&value.length<=80&&/[1-9]/.test(value);
const modelKey=value=>normalize(value).replace(/^cisco\s+/,'').replace(/^asa\s+(?=\d)/,'').replace(/\s+(?:series(?:\s+firewalls?)?|firewalls?|switches|routers|appliances)$/,'').trim();
const modelMatches=(name,input)=>Boolean(input)&&modelKey(name)===modelKey(input);
const versionKey=value=>normalize(value).replace(/\s+patch\s+(\d+)$/i,'p$1').replace(/\(([0-9a-z]+)\)(\d*)$/i,(_,part,patch)=>'.'+part+(patch?'.'+patch:''));
const releaseTrain=value=>versionKey(value).match(/^\d+\.\d+/)?.[0]??'';
const hardwareFamilies=['Nexus','Firepower','Secure Firewall','Industrial Security','UCS','MDS 9000','WLC'];
export function validateDevice(input) {
  const platformName=normalize(input.platform);
  const platform=devicePlatforms.find(p=>normalize(p)===platformName);
  const version=String(input.version??'').trim();
  const model=String(input.model??'').trim();
  if(!platform)throw Error(platformName?'不支援這個 Cisco 產品平台。':'未填寫 Cisco 產品平台。');
  if(!validVersion(version.replace(/\s+patch\s+(\d+)$/i,'p$1')))throw Error('軟體版本無效。');
  if(model.length>120)throw Error('型號不可超過 120 個字元。');
  return {platform,version,model};
}

// Resolve explicit CSAF product IDs, including an OS version installed on a
// particular hardware platform. Never infer a safe range from an absent ID.
export function productFacts(document) {
  const byId=new Map();
  function walk(nodes,parents=[]){
    for(const branch of nodes??[]){
      const path=[...parents,{name:branch.name,category:branch.category}];
      if(branch.product?.product_id){
        const version=[...path].reverse().find(p=>['product_version','service_pack','patch','product_version_range'].includes(p.category));
        const names=path.filter(p=>['product_name','product_family'].includes(p.category)).map(p=>p.name);
        byId.set(branch.product.product_id,{name:branch.product.name,platforms:tagsFor(names.join(' · ')+' '+branch.product.name),version:version?.name??'',range:version?.category==='product_version_range',model:''});
      }
      walk(branch.branches,path);
    }
  }
  walk(document.product_tree?.branches);
  for(const product of document.product_tree?.full_product_names??[]){
    if(!byId.has(product.product_id)){
      byId.set(product.product_id,{name:product.name,platforms:tagsFor(product.name),version:'',range:false,model:''});
    }
  }
  for(const relationship of document.product_tree?.relationships??[]){
    const left=byId.get(relationship.product_reference),right=byId.get(relationship.relates_to_product_reference),full=relationship.full_product_name;
    if(relationship.category!=='installed_on'||!full?.product_id||!left||!right)continue;
    const os=left.version?left:right.version?right:null;
    const hardware=os===left?right:left;
    if(!os)continue;
    byId.set(full.product_id,{name:full.name,platforms:canonicalProducts([...os.platforms,...hardware.platforms.filter(p=>hardwareFamilies.includes(p))]),version:os.version,range:os.range,model:hardware.name??''});
  }
  return byId;
}
const groups=['known_affected','fixed','first_fixed','known_not_affected','under_investigation'];
function matches(fact,device) {
  if(!fact||!fact.platforms.includes(device.platform)||fact.range||versionKey(fact.version)!==versionKey(device.version))return false;
  return !device.model||!fact.model||modelMatches(fact.model,device.model);
}

export function assessAdvisory(document,row,input) {
  const device=validateDevice(input);
  if(!matchesRevision(toAdvisory(document),row))throw Error('Cisco advisory revision mismatch');
  return assessIndex(makeDeviceIndex(document,row),row,device);
}

// Keep only explicitly referenced version/status tuples. The public index is
// revision-bound and can be used without downloading the full Cisco document.
export function makeDeviceIndex(document,row) {
  if(!matchesRevision(toAdvisory(document),row))throw Error('Cisco advisory revision mismatch');
  const facts=productFacts(document), dictionary=[], seen=new Map();
  const vulnerabilities=(document.vulnerabilities??[]).map(v=>{
    const statuses={};
    for(const group of groups){
      const indices=new Set();
      for(const id of v.product_status?.[group]??[]){
        const fact=facts.get(id);
        if(!fact||!fact.platforms.length)continue;
        const tuple=[fact.platforms,fact.version,fact.range,fact.model];
        const key=JSON.stringify(tuple);
        if(!seen.has(key)){seen.set(key,dictionary.length);dictionary.push(tuple);}
        indices.add(seen.get(key));
      }
      if(indices.size)statuses[group]=[...indices];
    }
    return {cve:v.cve??row.id,statuses};
  });
  return {schema:1,id:row.id,revision:row.modified,dictionary,vulnerabilities};
}

export function deviceIndexPath(row){
  return 'data/device-index/'+row.id.toLowerCase()+'-'+Date.parse(row.modified)+'.json';
}

export function validateDeviceIndex(index,row){
  if(index?.schema!==1||typeof index.id!=='string'||index.id.toLowerCase()!==row.id.toLowerCase()||index.revision!==row.modified||
    !Array.isArray(index.dictionary)||!Array.isArray(index.vulnerabilities)||
    index.dictionary.some(f=>!Array.isArray(f)||f.length!==4||!Array.isArray(f[0])||!f[0].every(p=>typeof p==='string')||typeof f[1]!=='string'||typeof f[2]!=='boolean'||typeof f[3]!=='string')||
    index.vulnerabilities.some(v=>typeof v.cve!=='string'||!v.statuses||Object.values(v.statuses).some(ids=>!Array.isArray(ids)||ids.some(id=>!Number.isInteger(id)||id<0||id>=index.dictionary.length))))throw Error('Invalid device index');
  return index;
}

// Only a revision-checked original product table with an unambiguous generic
// software name and explicit affected release is usable as advisory-level evidence.
const genericSoftware={ISE:/^(?:Cisco )?(?:Identity Services Engine(?: \(ISE\))?|ISE)(?: Software)?$/i,
  'IOS-XE':/^(?:Cisco )?IOS[ -]XE Software$/i,'IOS XR':/^(?:Cisco )?IOS XR Software$/i,
  'NX-OS':/^(?:Cisco )?NX-OS Software$/i,ASA:/^(?:Cisco )?(?:Secure Firewall )?(?:Adaptive Security Appliance \(ASA\)|ASA) Software$/i,
  FTD:/^(?:Cisco )?(?:Secure Firewall )?(?:Threat Defense \(FTD\)|FTD) Software$/i};
export function articleVersionEvidence(row,input){
  const device=validateDevice(input),evidence=riskInfo(row).evidence,pattern=genericSoftware[device.platform];
  if(!pattern||!evidence?.article||evidence.articleMode!=='product-table')return null;
  const scopes=(evidence.productScopes??[]).filter(s=>pattern.test(s.product));
  if(scopes.some(s=>s.status!=='affected'))return null;
  const matches=scopes.flatMap(s=>{
    const version=s.detail?.match(/^Only Release (\d+(?:\.\d+)+) is affected(?:\s+CSC[a-z]{2}\d{5})*\.?$/i)?.[1];
    if(!version)return [];
    const key=versionKey(device.version);
    if(key===versionKey(version))return [{exact:true,scope:s}];
    if(key.startsWith(versionKey(version)+'.')||new RegExp('^'+version.replaceAll('.','\\.')+'p\\d+$','i').test(key))return [{exact:false,scope:s}];
    return [];
  });
  if(matches.length!==1)return null;
  return {...matches[0],fixPlan:(evidence.fixPlan??[]).filter(f=>pattern.test(f.product)).map(f=>f.detail),url:row.url};
}

const preparedIndexes=new WeakMap();
function preparedIndex(index,row){
  if(index?.id?.toLowerCase()!==row.id.toLowerCase()||index.revision!==row.modified)throw Error('Invalid device index');
  let prepared=preparedIndexes.get(index);
  if(prepared)return prepared;
  validateDeviceIndex(index,row);
  const facts=index.dictionary.map(([platforms,version,range,model])=>({platforms,version,range,model}));
  prepared=index.vulnerabilities.map(v=>({cve:v.cve,statuses:Object.fromEntries(groups.map(group=>[group,(v.statuses[group]??[]).map(id=>facts[id])]))}));
  preparedIndexes.set(index,prepared);
  return prepared;
}

export function assessIndex(index,row,input){
  const device=validateDevice(input);
  const vulnerabilities=preparedIndex(index,row);
  const affected=[],possible=[],safe=[],unresolved=[],fixes=new Set();
  for(const vulnerability of vulnerabilities){
    const cve=vulnerability.cve??row.id;
    const status=vulnerability.statuses;
    const exact=Object.fromEntries(groups.map(group=>[group,status[group].filter(f=>matches(f,device))]));
    const confirmed=exact.known_affected.filter(f=>device.model||!f.model);
    const candidate=exact.known_affected.filter(f=>!device.model&&f.model);
    if(confirmed.length)affected.push(cve);
    else if(candidate.length)possible.push(cve);
    else if(exact.under_investigation.length)unresolved.push(cve);
    else if([...exact.fixed,...exact.first_fixed,...exact.known_not_affected].some(f=>device.model||!f.model))safe.push(cve);
    else unresolved.push(cve);
    for(const fact of status.first_fixed){
      // First Fixed remains vendor evidence, with model and release branch attached.
      if(fact?.platforms.includes(device.platform)&&fact.version&&!fact.range&&releaseTrain(fact.version)===releaseTrain(device.version)&&(!fact.model||modelMatches(fact.model,device.model)))fixes.add(fact.version+(fact.model?' · '+fact.model:''));
    }
  }
  const evidence=riskInfo(row).evidence;
  const sourceConflict=(evidence?.articleNotAffected??[]).includes(device.platform)&&(evidence?.conflicts??[]).includes(device.platform);
  const conditional=(evidence?.conditionalProducts??[]).includes(device.platform);
  const article=articleVersionEvidence(row,device);
  const articleConflict=Boolean(article&&(!affected.length&&safe.length||sourceConflict));
  const state=(affected.length||article?.exact)&&!sourceConflict&&!conditional&&!articleConflict?'affected':affected.length||possible.length||article?'possible':safe.length&&unresolved.length===0&&vulnerabilities.length&&!sourceConflict&&!conditional?'fixed':'unknown';
  return {row,state,affected:[...new Set([...affected,...possible])],unresolved:[...new Set(unresolved)],safe:[...new Set(safe)],firstFixed:[...fixes].slice(0,20),sourceConflict:sourceConflict||articleConflict,conditional,article,checkedAt:new Date().toISOString()};
}
export function candidateRows(rows,device) {
  return rows.filter(row=>row.impact!=='Informational'&&(row.products.includes(device.platform) || (device.platform==='NX-OS'&&row.products.includes('Nexus')) || riskInfo(row).evidence?.csafProducts?.includes(device.platform)));
}
const indexes=new Map();
export async function checkDevices(rows,input,{fetcher=fetch,indexFetcher=typeof window==='undefined'?null:fetch,signal,onProgress=()=>{},budgetMs=45000}={}) {
  const device=validateDevice(input);
  const candidates=candidateRows(rows,device).sort((a,b)=>Number(b.impact==='Critical')-Number(a.impact==='Critical')||b.modified.localeCompare(a.modified));
  const results=Array(candidates.length);
  let next=0,done=0;
  const deadline=Date.now()+budgetMs;
  async function worker(){
    while(next<candidates.length&&!signal?.aborted&&Date.now()<deadline){
      const index=next++,row=candidates[index];
      const path=deviceIndexPath(row);
      const cached=indexFetcher&&indexes.get(path);
      if(cached){
        results[index]=assessIndex(cached,row,device);
        onProgress(++done,candidates.length);
        continue;
      }
      if(indexFetcher){
        try{
          const timeout=AbortSignal.timeout(Math.max(1,Math.min(4000,deadline-Date.now())));
          const response=await indexFetcher('./'+path,{signal:signal?AbortSignal.any([signal,timeout]):timeout});
          if(response.ok){
            const indexData=validateDeviceIndex(await response.json(),row);
            results[index]=assessIndex(indexData,row,device);
            indexes.set(path,indexData);
          }
        }catch{}
      }
      for(const url of results[index]?[]:advisorySources(row)){
        if(signal?.aborted||Date.now()>=deadline)break;
        try{
          const timeout=AbortSignal.timeout(Math.max(1,Math.min(ciscoTimeoutMs,deadline-Date.now())));
          const response=await fetcher(url,{credentials:'omit',signal:signal?AbortSignal.any([signal,timeout]):timeout});
          if(!response.ok)continue;
          const indexData=makeDeviceIndex(await response.json(),row);
          results[index]=assessIndex(indexData,row,device);
          if(indexFetcher)indexes.set(path,indexData);
          break;
        }catch{}
      }
      if(indexes.size>160)indexes.delete(indexes.keys().next().value);
      const article=articleVersionEvidence(row,device);
      results[index]??={row,state:article?'possible':'unknown',affected:[],firstFixed:[],article,unavailable:true,reason:article?'article-only':'source-unavailable'};
      onProgress(++done,candidates.length);
    }
  }
  await Promise.all(Array.from({length:Math.min(4,candidates.length)},worker));
  signal?.throwIfAborted();
  return candidates.map((row,i)=>results[i]??{row,state:'unknown',affected:[],firstFixed:[],unavailable:true,reason:'budget'});
}
export function deviceResultChanges(previous,results){
  const before=new Map((previous??[]).map(r=>[r.id,r]));
  return results.map(result=>{
    const id=result.row.id.toLowerCase(), prior=before.get(id);
    const current={id,revision:result.row.modified,state:result.state,affected:result.affected??[]};
    const changed=prior&&(prior.revision!==current.revision||prior.state!==current.state||[...prior.affected].sort().join()!==[...current.affected].sort().join());
    const label=!prior?'首次查核':changed?'狀態或修訂變更':'';
    return {result,current,label,prior,show:Boolean(label)||current.state==='unknown'};
  });
}

export const repairStatuses=['待確認','評估中','修補中','已處理'];
export function repairKey(device,row,cve){
  return JSON.stringify([device.platform,device.version,device.model,row.id.toLowerCase(),row.modified,cve]);
}
export function repairRecord(records,device,row,cve){
  const stored=records[repairKey(device,row,cve)];
  return {status:repairStatuses.includes(stored?.status)?stored.status:repairStatuses[0],updatedAt:typeof stored?.updatedAt==='string'?stored.updatedAt:''};
}

export function parseInventory(text) {
  if(text.length>128000)throw Error('CSV 檔案太大。');
  text=text.replace(/^\ufeff/,'');
  const records=[];
  let cells=[],value='',quoted=false,line=1,rowStart=1;
  const finishRow=()=>{
    cells.push(value);
    if(cells.some(cell=>cell.trim()))records.push({cells,rowStart});
    cells=[];value='';
  };
  const rowError=(row,reason)=>Error(`CSV 第 ${row} 列：${reason}`);
  for(let i=0;i<text.length;i++){
    const char=text[i];
    if(char==='"'){
      if(quoted&&text[i+1]==='"'){value+='"';i++;}
      else quoted=!quoted;
    }else if(char===','&&!quoted){cells.push(value);value='';}
    else if(char==='\n'||char==='\r'){
      const newline=char==='\r'&&text[i+1]==='\n'?char+text[++i]:char;
      line++;
      if(quoted)value+=newline;
      else{finishRow();rowStart=line;}
    }else value+=char;
  }
  if(quoted)throw rowError(rowStart,'引號不完整。');
  finishRow();
  const header=records.shift();
  const headers=header?.cells.map(value=>value.trim().toLowerCase())??[];
  const platform=headers.indexOf('platform'),version=headers.indexOf('version'),model=headers.indexOf('model');
  const missingHeader='需有 platform、version 欄位，可加 model。';
  if(platform<0||version<0)throw (header?rowError(header.rowStart,missingHeader):Error('CSV '+missingHeader));
  if(records.length>100)throw Error('一次最多匯入 100 項設備。');
  return records.map(({cells,rowStart})=>{
    try{return validateDevice({platform:cells[platform],version:cells[version],model:cells[model]});}
    catch(error){throw rowError(rowStart,error.message);}
  });
}
