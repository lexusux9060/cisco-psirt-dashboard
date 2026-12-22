import {devicePlatforms,softwareChecker,validateDevice,parseInventory,checkDevices,deviceResultChanges} from './devices.mjs';
import {csvText,timestamp} from './report-data.mjs';

const $=id=>document.getElementById(id);
const el=(tag,value,cls)=>{const node=document.createElement(tag);if(value!=null)node.textContent=value;if(cls)node.className=cls;return node;};
const labels={affected:'版本符合受影響條件',possible:'可能受影響',fixed:'明確修正或不受影響',unknown:'待核對'};
const key='psirt-devices-v1';
let devices=[],lastInput=null;
const historyKey='psirt-device-results-v1';
function readHistory(){try{const saved=JSON.parse(localStorage.getItem(historyKey));return saved&&typeof saved==='object'&&!Array.isArray(saved)?saved:{};}catch{return {};}}
function saveHistory(value){try{localStorage.setItem(historyKey,JSON.stringify(value));}catch{}}
try {const saved=JSON.parse(localStorage.getItem(key));if(Array.isArray(saved))devices=saved.slice(0,100).map(validateDevice);}catch{}
function persist() {
  try{localStorage.setItem(key,JSON.stringify(devices));return true;}
  catch{return false;}
}
function download(table,name){
  const url=URL.createObjectURL(new Blob([csvText(table)],{type:'text/csv;charset=utf-8'}));
  const link=el('a');link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),30000);
}
function link(title,url){const anchor=el('a',title);anchor.href=url;anchor.target='_blank';anchor.rel='noopener noreferrer';return anchor;}
const idFor=d=>[d.platform,d.version,d.model].join('|');
export function openDeviceChecker(snapshot,{batch=false}={}) {
  const dialog=$('device-dialog');
  if(dialog.open)return;
  const platform=$('device-platform'),version=$('device-version'),model=$('device-model');
  const form=$('device-form'),list=$('device-results'),status=$('device-status'),inventory=$('device-inventory'),filter=$('device-result-filter');
  let controller=null,results=[],device=null,generation=0,batchRows=[];
  platform.replaceChildren(...devicePlatforms.map(p=>new Option(p,p)));
  if(lastInput){platform.value=lastInput.platform;version.value=lastInput.version;model.value=lastInput.model;}
  else {version.value='';model.value='';}
  const selected=()=>validateDevice({platform:platform.value,version:version.value,model:model.value});
  function updateInventory(){
    inventory.replaceChildren(new Option('選擇已儲存的設備',''),...devices.map(d=>new Option(d.platform+' '+d.version+(d.model?' · '+d.model:''),idFor(d))));
    inventory.value='';
    $('device-remove').disabled=true;
    $('device-inventory-export').disabled=!devices.length;
  }
  function fill(d){platform.value=d.platform;version.value=d.version;model.value=d.model;lastInput=d;}
  const visibleResults=()=>{const order=['affected','possible','unknown','fixed'];return results.filter(r=>!filter.value||r.state===filter.value).sort((a,b)=>order.indexOf(a.state)-order.indexOf(b.state));};
  function render(){
    const counts=Object.keys(labels).map(state=>({state,count:results.filter(r=>r.state===state).length}));
    $('device-summary').replaceChildren(...counts.map(({state,count})=>{
      const button=el('button',null,'device-metric');
      button.type='button';
      button.dataset.state=state;
      button.setAttribute('aria-pressed',String(filter.value===state));
      button.append(el('strong',count),el('span',labels[state]));
      button.onclick=()=>{filter.value=filter.value===state?'':state;render();};
      return button;
    }));
    list.replaceChildren();
    const selected=visibleResults();
    for(const result of selected){
      const item=el('article',null,'device-result');
      item.dataset.state=result.state;
      item.append(el('strong',labels[result.state]),link(result.row.title+' ↗',result.row.url));
      const detail=[result.row.impact,result.affected.length?'符合條件 CVE '+result.affected.join('、'):'公告 CVE '+result.row.cves.join('、')].filter(Boolean);
      item.append(el('p',detail.join(' · '),'caption'));
      if(result.firstFixed.length){
        const more=el('details');more.append(el('summary','原廠 First Fixed · 請核對版本分支'),el('p',result.firstFixed.join('、')));item.append(more);
      }
      if(result.sourceConflict)item.append(el('p','Cisco 產品來源有差異，請核對原文與型號。','caption'));
      if(result.conditional)item.append(el('p','需核對原廠列出的設備設定條件。','caption'));
      if(result.unavailable)item.append(el('p',result.reason==='budget'?'本次查核尚未完成，可重試。':'原廠資料暫時無法取得，請查看公告。','caption'));
      list.append(item);
    }
    if(device&&!selected.length)list.append(el('p','目前資料中沒有符合這個結果篩選器的公告。','caption'));
    $('device-export').disabled=!selected.length;
    $('device-export').textContent='下載 '+selected.length+' 則 CSV';
    $('device-export-all').hidden=!filter.value||!results.length;
    $('device-export-all').disabled=!results.length;
    $('device-retry').hidden=!results.some(r=>r.unavailable);
  }
  function stop(){
    generation++;
    controller?.abort();
    controller=null;
    $('device-check').disabled=false;
    $('device-cancel').hidden=true;
    $('device-batch-stop').hidden=true;
    $('device-batch-run').disabled=false;
  }
  function clear(){stop();results=[];device=null;filter.value='';$('device-filter-wrap').hidden=true;status.textContent='輸入設備版本後開始查核。';$('device-summary').replaceChildren();list.replaceChildren();$('device-export').disabled=true;$('device-export-all').hidden=true;$('device-retry').hidden=true;$('device-form-fields').hidden=false;$('device-edit').hidden=true;}
  updateInventory();clear();
  $('device-coverage').textContent='涵蓋 '+snapshot.coverageStart+' 至 '+timestamp(snapshot.checkedAt)+'（台灣時間）';
  $('device-official').href=softwareChecker;
  inventory.onchange=()=>{const d=devices.find(item=>idFor(item)===inventory.value);if(d){fill(d);clear();}$('device-remove').disabled=!d;};
  form.oninput=event=>{if([platform,version,model].includes(event.target)){lastInput={platform:platform.value,version:version.value,model:model.value};inventory.value='';$('device-remove').disabled=true;if(controller||device)clear();}};
  $('device-save').onclick=()=>{
    try{const d=selected();if(!devices.some(v=>idFor(v)===idFor(d))){if(devices.length>=100)throw Error('最多儲存 100 項設備。');devices.push(d);}const stored=persist();updateInventory();inventory.value=idFor(d);$('device-remove').disabled=false;status.textContent=stored?'設備已儲存於此瀏覽器。':'設備只保留於本次頁面。';}
    catch(error){status.textContent=error.message;}
  };
  $('device-remove').onclick=()=>{devices=devices.filter(d=>idFor(d)!==inventory.value);persist();updateInventory();status.textContent='已移除該設備。';};
  $('device-import').onchange=async event=>{
    try{const file=event.target.files?.[0];if(!file)return;if(file.size>128000)throw Error('CSV 檔案太大。');
      const parsed=parseInventory(await file.text());
      const merged=[...new Map([...devices,...parsed].map(d=>[idFor(d),d])).values()];
      if(merged.length>100)throw Error('最多儲存 100 項設備。');
      devices=merged;const stored=persist();updateInventory();status.textContent=(stored?'已匯入':'本次頁面已匯入')+' '+parsed.length+' 項設備。';
    }catch(error){status.textContent=error.message;}finally{event.target.value='';}
  };
  $('device-inventory-export').onclick=()=>download({header:['platform','version','model'],rows:devices.map(d=>[d.platform,d.version,d.model])},'Cisco-device-inventory.csv');
  const completeResults=()=>{
    $('device-filter-wrap').hidden=true;
    status.textContent=device.platform+' '+device.version+(device.model?' · '+device.model:'')+' · '+results.length+' 則相關公告。';
    if(!results.length)status.textContent+=' 本站收錄範圍內無候選，請核對原廠。';
    const pending=results.filter(r=>r.unavailable).length;
    if(pending)status.textContent+=' '+pending+' 則尚未取得版本資料。';
    $('device-form-fields').hidden=true;
    $('device-edit').hidden=false;
    render();
    $('device-summary').scrollIntoView({block:'nearest'});
  };
  async function run(retry=false){
    if(controller)return;
    if(!retry){clear();try{device=selected();lastInput=device;}catch(error){status.textContent=error.message;return;}}
    const targets=retry?results.filter(r=>r.unavailable).map(r=>r.row):snapshot.rows;
    controller=new AbortController();
    const id=++generation,signal=controller.signal;
    $('device-check').disabled=true;$('device-cancel').hidden=false;
    status.textContent='正在核對 Cisco 版本資料…';
    try{
      const next=await checkDevices(targets,device,{signal,onProgress:(done,total)=>{if(id===generation)status.textContent='已查核 '+done+' / '+total+' 則公告…';}});
      if(id!==generation)return;
      if(retry){const updated=new Map(next.map(r=>[r.row.id,r]));results=results.map(r=>updated.get(r.row.id)??r);}else results=next;
      completeResults();
    }catch(error){if(id===generation&&!signal.aborted)status.textContent='暫時無法完成查核，請稍後重試。';}
    finally{if(id===generation){controller=null;$('device-check').disabled=false;$('device-cancel').hidden=true;}}
  }
  form.onsubmit=event=>{event.preventDefault();run();};
  $('device-cancel').onclick=()=>{stop();status.textContent='已停止查核，可重新開始。';};
  $('device-edit').onclick=()=>{$('device-form-fields').hidden=false;$('device-edit').hidden=true;platform.focus();};
  $('device-retry').onclick=()=>run(true);
  filter.onchange=render;
  function exportResults(rows){
    download({header:['設備平台','版本','型號','公告 ID','狀態','符合條件 CVE','公告全部 CVE','First Fixed（核對分支）','查核時間','公告修訂','判定依據','Cisco 公告'],
      rows:rows.map(r=>[device.platform,device.version,device.model,r.row.id,labels[r.state],r.affected.join('、'),r.row.cves.join('、'),r.firstFixed.join('、'),timestamp(r.checkedAt??new Date().toISOString()),r.row.modified,r.unavailable?'尚未完成':r.conditional?'需核對設定':r.sourceConflict?'來源差異':'Cisco CSAF 明確版本',r.row.url])},'Cisco-PSIRT-device-check.csv');
  }
  $('device-export').onclick=()=>exportResults(visibleResults());
  $('device-export-all').onclick=()=>exportResults(results);
  const single=$('device-single'), batchPanel=$('device-batch'), body=$('device-batch-results');
  function setMode(mode){
    clear();single.hidden=mode==='batch';batchPanel.hidden=mode!=='batch';
    $('device-export').hidden=mode==='batch';
    $('device-delta-export').hidden=mode!=='batch'||!batchRows.length;
    $('device-batch-status').textContent=devices.length?'已儲存 '+devices.length+' 台設備。':'請先透過「查核單台」儲存或匯入設備。';
    $('device-batch-run').disabled=!devices.length;
    $('device-single-tab').setAttribute('aria-pressed',String(mode==='single'));
    $('device-batch-tab').setAttribute('aria-pressed',String(mode==='batch'));
  }
  $('device-single-tab').onclick=()=>setMode('single');
  $('device-batch-tab').onclick=()=>setMode('batch');
  $('device-batch-run').onclick=async()=>{
    if(controller||!devices.length)return;
    controller=new AbortController();
    const id=++generation,signal=controller.signal,history=readHistory();
    body.replaceChildren();batchRows=[];
    $('device-delta-export').hidden=true;$('device-batch-run').disabled=true;$('device-batch-stop').hidden=false;
    try{
      for(let i=0;i<devices.length;i++){
        const d=devices[i],key=idFor(d);
        $('device-batch-status').textContent='查核 '+(i+1)+' / '+devices.length+' · '+d.platform+' '+d.version;
        const next=await checkDevices(snapshot.rows,d,{signal});
        if(generation!==id)return;
        const previous=Object.prototype.hasOwnProperty.call(history,key)?history[key]:null;
        const changes=deviceResultChanges(previous?.rows,next);
        const group=el('section',null,'device-batch-group');
        group.append(el('h3',d.platform+' '+d.version+(d.model?' · '+d.model:'')));
        const visible=changes.filter(c=>c.show&&(c.result.state!=='fixed'||c.prior));
        const present=new Set(next.map(r=>r.row.id.toLowerCase()));
        const outOfScope=(previous?.rows??[]).filter(prior=>!present.has(prior.id)&&prior.state!=='fixed');
        if(outOfScope.length)group.append(el('p',outOfScope.length+' 則前次公告本次未涵蓋，請核對原廠範圍。','caption'));
        group.append(el('p',visible.length+' 項首次／異動或待核對 · '+next.length+' 則候選','caption'));
        for(const {result:r,label,prior} of visible){
          const item=el('article',null,'device-result');
          item.append(el('strong',[label,labels[r.state]].filter(Boolean).join(' · ')),link(r.row.title+' ↗',r.row.url));
          group.append(item);
          batchRows.push([d.platform,d.version,d.model,r.row.id,label,prior?labels[prior.state]:'',labels[r.state],r.affected.join('、'),r.row.modified,r.row.url]);
        }
        body.append(group);
        // Keep previous confirmed evidence when a network request fails.
        const priorRows=new Map((previous?.rows??[]).map(v=>[v.id,v]));
        for(const c of changes)if(!c.result.unavailable||!priorRows.has(c.current.id))priorRows.set(c.current.id,c.current);
        history[key]={checkedAt:new Date().toISOString(),rows:[...priorRows.values()]};
        saveHistory(history);
      }
      if(id===generation)$('device-batch-status').textContent='已完成 '+devices.length+' 台設備 · '+batchRows.length+' 項需要檢視。';
    }catch{if(id===generation)$('device-batch-status').textContent='查核中斷，已完成的結果仍可下載。';}
    finally{if(id===generation){controller=null;$('device-batch-run').disabled=false;$('device-batch-stop').hidden=true;$('device-delta-export').hidden=!batchRows.length;}}
  };
  $('device-batch-stop').onclick=()=>{stop();$('device-batch-status').textContent='已停止，保留已完成的結果。';$('device-delta-export').hidden=!batchRows.length;};
  $('device-delta-export').onclick=()=>download({header:['設備平台','版本','型號','公告 ID','異動','前次','本次','符合 CVE','修訂','Cisco 公告'],rows:batchRows},'Cisco-PSIRT-device-changes.csv');
  dialog.onclose=()=>{lastInput={platform:platform.value,version:version.value,model:model.value};stop();};
  setMode(batch?'batch':'single');
  dialog.showModal();
}
