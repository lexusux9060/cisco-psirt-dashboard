import {advisorySources,canonicalProducts,normalizeProductText,tagsFor,toAdvisory,matchesRevision,ciscoTimeoutMs} from './catalog.mjs';
import {riskInfo} from './risk.mjs';

export const devicePlatforms=['IOS-XE','IOS','IOS XR','NX-OS','ACI','ASA','FTD','FMC','FXOS','MDS 9000','ISE','WLC','SD-WAN'];
export const softwareChecker='https://sec.cloudapps.cisco.com/security/center/softwarechecker.x';
const normalize=value=>normalizeProductText(String(value??'')).trim().toLowerCase().replace(/\s+/g,' ');
const validVersion=value=>/^[0-9]+(?:[.][0-9]+)*(?:\([0-9a-z]+\)[0-9]*)?(?:[a-z][0-9a-z]*|[-_+][0-9a-z]+(?:[.\-_+][0-9a-z]+)*)?$/i.test(value)&&value.length<=80&&/[1-9]/.test(value);
const modelKey=value=>normalize(value).replace(/^cisco\s+/,'').replace(/^asa\s+(?=\d)/,'').replace(/\s+(?:series(?:\s+firewalls?)?|firewalls?|switches|routers|appliances)$/,'').trim();
const modelMatches=(name,input)=>Boolean(input)&&modelKey(name)===modelKey(input);
const versionKey=value=>normalize(value).replace(/\(([0-9a-z]+)\)(\d*)$/i,(_,part,patch)=>'.'+part+(patch?'.'+patch:''));
const releaseTrain=value=>versionKey(value).match(/^\d+\.\d+/)?.[0]??'';
const hardwareFamilies=['Nexus','Firepower','UCS','MDS 9000','WLC'];
export function validateDevice(input) {
  const platform=devicePlatforms.find(p=>normalize(p)===normalize(input.platform));
  const version=String(input.version??'').trim();
  const model=String(input.model??'').trim();
  if(!devicePlatforms.includes(platform)||!validVersion(version)||model.length>120)throw Error('請輸入 Cisco 產品平台與有效軟體版本。');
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

export function assessIndex(index,row,input){
  const device=validateDevice(input);
  validateDeviceIndex(index,row);
  const facts=index.dictionary.map(([platforms,version,range,model])=>({platforms,version,range,model}));
  const affected=[],possible=[],safe=[],unresolved=[],fixes=new Set();
  const vulnerabilities=index.vulnerabilities;
  for(const vulnerability of vulnerabilities){
    const cve=vulnerability.cve??row.id;
    const status=vulnerability.statuses;
    const exact=Object.fromEntries(groups.map(group=>[group,(status[group]??[]).map(id=>facts[id]).filter(f=>matches(f,device))]));
    const confirmed=exact.known_affected.filter(f=>device.model||!f.model);
    const candidate=exact.known_affected.filter(f=>!device.model&&f.model);
    if(confirmed.length)affected.push(cve);
    else if(candidate.length)possible.push(cve);
    else if(exact.under_investigation.length)unresolved.push(cve);
    else if([...exact.fixed,...exact.first_fixed,...exact.known_not_affected].some(f=>device.model||!f.model))safe.push(cve);
    else unresolved.push(cve);
    for(const id of status.first_fixed??[]){
      const fact=facts[id];
      // First Fixed remains vendor evidence, with model and release branch attached.
      if(fact?.platforms.includes(device.platform)&&fact.version&&!fact.range&&releaseTrain(fact.version)===releaseTrain(device.version)&&(!fact.model||modelMatches(fact.model,device.model)))fixes.add(fact.version+(fact.model?' · '+fact.model:''));
    }
  }
  const evidence=riskInfo(row).evidence;
  const sourceConflict=(evidence?.articleNotAffected??[]).includes(device.platform)&&(evidence?.conflicts??[]).includes(device.platform);
  const conditional=(evidence?.conditionalProducts??[]).includes(device.platform);
  const state=affected.length&&!sourceConflict&&!conditional?'affected':affected.length||possible.length?'possible':safe.length&&unresolved.length===0&&vulnerabilities.length&&!sourceConflict&&!conditional?'fixed':'unknown';
  return {row,state,affected:[...new Set([...affected,...possible])],unresolved:[...new Set(unresolved)],safe:[...new Set(safe)],firstFixed:[...fixes].slice(0,20),sourceConflict,conditional,checkedAt:new Date().toISOString()};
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
      results[index]??={row,state:'unknown',affected:[],firstFixed:[],unavailable:true,reason:'source-unavailable'};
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

export function parseInventory(text) {
  if(text.length>128000)throw Error('CSV 檔案太大。');
  const records=[];
  let line=[],value='',quoted=false;
  for(let i=0;i<text.length;i++){
    const char=text[i];
    if(char==='"'){
      if(quoted&&text[i+1]==='"'){value+='"';i++;}
      else quoted=!quoted;
    }else if(char===','&&!quoted){line.push(value);value='';}
    else if((char==='\n'||char==='\r')&&!quoted){
      if(char==='\r'&&text[i+1]==='\n')i++;
      line.push(value);records.push(line);line=[];value='';
    }else value+=char;
  }
  if(quoted)throw Error('CSV 引號不完整。');
  if(line.length||value){line.push(value);records.push(line);}
  const lines=records.filter(row=>row.some(cell=>cell.trim()));
  const headers=lines.shift()?.map(value=>value.replace(/^\ufeff/,'').trim().toLowerCase());
  if(!headers||!headers.includes('platform')||!headers.includes('version'))throw Error('CSV 需有 platform、version 欄位，可加 model。');
  if(lines.length>100)throw Error('一次最多匯入 100 項設備。');
  return lines.map(row=>validateDevice({platform:row[headers.indexOf('platform')],version:row[headers.indexOf('version')],model:row[headers.indexOf('model')]}));
}
