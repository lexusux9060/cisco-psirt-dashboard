import {devicePlatforms,softwareChecker,validateDevice,parseInventory,checkDevices} from './devices.mjs';
import {csvText,timestamp} from './report-data.mjs';

const $=id=>document.getElementById(id);
const el=(tag,value,cls)=>{const node=document.createElement(tag);if(value!=null)node.textContent=value;if(cls)node.className=cls;return node;};
const labels={affected:'版本符合受影響條件',possible:'可能受影響',fixed:'明確修正或不受影響',unknown:'待核對'};
const key='psirt-devices-v1';
let devices=[];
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
export function openDeviceChecker(snapshot) {
  const dialog=$('device-dialog');
  if(dialog.open)return;
  const platform=$('device-platform'),version=$('device-version'),model=$('device-model');
  const form=$('device-form'),list=$('device-results'),status=$('device-status'),inventory=$('device-inventory'),filter=$('device-result-filter');
  let controller=null,results=[],device=null,generation=0;
  platform.replaceChildren(...devicePlatforms.map(p=>new Option(p,p)));
  const selected=()=>validateDevice({platform:platform.value,version:version.value,model:model.value});
  function updateInventory(){
    inventory.replaceChildren(new Option('選擇已儲存的設備',''),...devices.map(d=>new Option(d.platform+' '+d.version+(d.model?' · '+d.model:''),idFor(d))));
    inventory.value='';
    $('device-remove').disabled=true;
    $('device-inventory-export').disabled=!devices.length;
  }
  function fill(d){platform.value=d.platform;version.value=d.version;model.value=d.model;}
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
    const selected=filter.value?results.filter(r=>r.state===filter.value):results;
    const order=['affected','possible','unknown','fixed'];
    for(const result of [...selected].sort((a,b)=>order.indexOf(a.state)-order.indexOf(b.state))){
      const item=el('article',null,'device-result');
      item.dataset.state=result.state;
      item.append(el('strong',labels[result.state]),link(result.row.title+' ↗',result.row.url));
      const detail=[result.row.impact,result.affected.join('、')||result.row.cves.join('、')].filter(Boolean);
      item.append(el('p',detail.join(' · '),'caption'));
      if(result.firstFixed.length){
        const more=el('details');more.append(el('summary','原廠 First Fixed 資訊'),el('p',result.firstFixed.join('、')));item.append(more);
      }
      if(result.sourceConflict)item.append(el('p','Cisco 產品來源有差異，請核對原文與型號。','caption'));
      if(result.unavailable)item.append(el('p','原廠資料暫時無法取得，請查看公告。','caption'));
      list.append(item);
    }
    if(device&&!selected.length)list.append(el('p','目前資料中沒有符合這個結果篩選器的公告。','caption'));
    $('device-export').disabled=!results.length;
  }
  function stop(){
    generation++;
    controller?.abort();
    controller=null;
    $('device-check').disabled=false;
    $('device-cancel').hidden=true;
  }
  function clear(){stop();results=[];device=null;filter.value='';$('device-filter-wrap').hidden=true;status.textContent='輸入設備版本後開始查核。';$('device-summary').replaceChildren();list.replaceChildren();$('device-export').disabled=true;}
  updateInventory();clear();
  $('device-coverage').textContent='涵蓋 '+snapshot.coverageStart+' 至 '+timestamp(snapshot.checkedAt)+'（台灣時間）';
  $('device-official').href=softwareChecker;
  inventory.onchange=()=>{const d=devices.find(item=>idFor(item)===inventory.value);if(d){fill(d);clear();}$('device-remove').disabled=!d;};
  form.oninput=event=>{if([platform,version,model].includes(event.target)){inventory.value='';$('device-remove').disabled=true;if(controller||device)clear();}};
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
  form.onsubmit=async event=>{
    event.preventDefault();
    clear();
    try{device=selected();}catch(error){status.textContent=error.message;return;}
    controller=new AbortController();
    const id=++generation,signal=controller.signal;
    $('device-check').disabled=true;$('device-cancel').hidden=false;
    status.textContent='正在核對 Cisco 版本資料…';
    try{
      const next=await checkDevices(snapshot.rows,device,{signal,onProgress:(done,total)=>{if(id===generation)status.textContent='已查核 '+done+' / '+total+' 則公告…';}});
      if(id!==generation)return;
      results=next;
      $('device-filter-wrap').hidden=false;
      status.textContent=device.platform+' '+device.version+(device.model?' · '+device.model:'')+' · '+results.length+' 則相關公告。';
      if(!results.length)status.textContent+=' 請以 Cisco Software Checker 補查。';
      render();
    }catch(error){if(id===generation&&!signal.aborted)status.textContent='暫時無法完成查核，請稍後重試。';}
    finally{if(id===generation){controller=null;$('device-check').disabled=false;$('device-cancel').hidden=true;}}
  };
  $('device-cancel').onclick=()=>{stop();status.textContent='已停止查核，可重新開始。';};
  filter.onchange=render;
  $('device-export').onclick=()=>download({header:['設備平台','版本','型號','公告 ID','狀態','CVE','First Fixed','Cisco 公告'],
    rows:results.map(r=>[device.platform,device.version,device.model,r.row.id,labels[r.state],r.row.cves.join('、'),r.firstFixed.join('、'),r.row.url])},'Cisco-PSIRT-device-check.csv');
  dialog.onclose=stop;
  dialog.showModal();
}
