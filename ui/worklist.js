import {riskInfo, uniqueCves,needsEvidence,evidenceCounts} from './risk.mjs';
import {normalizeProductText} from './catalog.mjs';
import {firstWeeklySuccess,CHECK_HISTORY_URL,verifiedCheckHistory} from './health.mjs';
import {sortedRecords, weeklyDue} from './summary.mjs';
import {csvText, timestamp} from './report-data.mjs';

const $ = id=>document.getElementById(id);
const make = (tag,text)=>Object.assign(document.createElement(tag),{textContent:text});
const key = 'psirt-personal-review-v1';
const statuses = ['待確認','評估中','已處理'];
let saved = {};
try { saved = JSON.parse(localStorage.getItem(key)) ?? {}; } catch {}
function recordFor(row) {
  const value=saved[row.id.toLowerCase()];
  return value?.revision===row.modified ? value : {revision:row.modified,status:statuses[0],note:'',due:''};
}
function statusFor(row) {return statuses.includes(recordFor(row).status)?recordFor(row).status:statuses[0];}
function updateRecord(row,changes) {
  try {const latest=JSON.parse(localStorage.getItem(key));if(latest&&typeof latest==='object'&&!Array.isArray(latest))saved={...saved,...latest};}catch{}
  saved[row.id.toLowerCase()]={...recordFor(row),...changes,revision:row.modified};
  try {localStorage.setItem(key,JSON.stringify(saved));}
  catch {$('worklist-note').textContent='瀏覽器儲存不可用，狀態只保留於目前頁面。';}
}
function setStatus(row,status){updateRecord(row,{status});}
function download(blob,name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href=url; link.download=name; link.click();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
}
export function openWorklist(rows,period) {
  const dialog = $('worklist-dialog');
  const ordered = sortedRecords(rows,'priority');
  let visible=[],page=0;
  const pageSize=15;
  const note = $('worklist-note');
  note.textContent = '處理進度保存在本機瀏覽器。公告修訂時回到待確認。';
  $('worklist-period').textContent = period+' · '+rows.length+' 則公告 · '+uniqueCves(rows)+' 個不重複 CVE';
  $('worklist-filter').value = '';
  $('worklist-evidence').value = '';
  $('worklist-search').value = '';
  function render() {
    const filter = $('worklist-filter').value;
    const query = normalizeProductText($('worklist-search').value).toLowerCase().trim();
    const evidenceFilter = $('worklist-evidence').value;
    const evidenceMatches=r=>!evidenceFilter || (evidenceFilter==='conflict'&&riskInfo(r).conflict.length) || (evidenceFilter==='pending'&&needsEvidence(r)) || (evidenceFilter==='exploited'&&riskInfo(r).known) || (evidenceFilter==='fix-pending'&&r.impact!=='Informational'&&riskInfo(r).evidence?.fixStatus!=='available') || (evidenceFilter==='info'&&r.impact==='Informational');
    visible = ordered.filter(r=> evidenceMatches(r) && (!filter||statusFor(r)===filter) && (!query||[r.title,r.id,...r.cves,...r.products].some(s=>normalizeProductText(s).toLowerCase().includes(query))));
    const list = $('worklist-rows');
    list.replaceChildren();
    const pages=Math.max(1,Math.ceil(visible.length/pageSize));
    page=Math.min(page,pages-1);
    for (const row of visible.slice(page*pageSize,(page+1)*pageSize)) {
      const item = make('article','');
      const head = make('div','');
      const link = make('a',row.title+' ↗');
      link.href=row.url; link.target='_blank'; link.rel='noopener noreferrer';
      head.append(make('strong',row.impact || '等級待核對'),link);
      const {known,score,fix,conflict} = riskInfo(row);
      const detail = make('p',[row.products.slice(0,3).join('、')+(row.products.length>3?' 等 '+row.products.length+' 類':''),...(known?[riskInfo(row).exploitation]:[]),...(score===null?[]:['CVSS '+score.toFixed(1)]),...(row.impact==='Informational'?[]:[fix])].join(' · '));
      const select = document.createElement('select');
      for (const status of statuses) select.add(new Option(status,status));
      select.value = statusFor(row);
      select.setAttribute('aria-label',row.id+' 處理進度');
      select.onchange = ()=>{setStatus(row,select.value);if (filter) render();};
      const evidence=make('details','');
      evidence.append(make('summary',row.cves.length+' 項 CVE · 詳細資訊'),make('p',row.cves.join('、')||row.id),make('p',row.products.join('、')));
      if(conflict.length)evidence.append(make('p','來源差異 · '+conflict.join('、')));
      item.append(head,detail,evidence);
      item.append(select);
      const savedRecord=recordFor(row);
      const details=make('details','');details.className='work-note';
      const due=savedRecord.due;
      const overdue=due&&Date.parse(due+'T23:59:59+08:00')<Date.now()&&statusFor(row)!=='已處理';
      details.append(make('summary',overdue?'處理備註 · 已逾期':due?'處理備註 · '+due:'處理備註'));
      const noteLabel=make('label','備註');noteLabel.className='control';
      const notes=document.createElement('textarea');notes.rows=2;notes.maxLength=500;notes.value=typeof savedRecord.note==='string'?savedRecord.note:'';
      noteLabel.append(notes);
      const dateLabel=make('label','提醒日期');dateLabel.className='control';
      const date=document.createElement('input');date.type='date';date.value=due??'';dateLabel.append(date);
      const save=make('button','儲存備註');save.type='button';save.className='button';
      save.onclick=()=>{updateRecord(row,{note:notes.value,due:date.value});details.querySelector('summary').textContent='處理備註'+(date.value?' · '+date.value:'');$('worklist-note').textContent='處理備註已更新。';};
      details.append(noteLabel,dateLabel,save);item.append(details);
      list.append(item);
    }
    $('worklist-count').textContent = '顯示 '+visible.length+' 則'+(pages>1?' · 第 '+(page+1)+'/'+pages+' 頁':'');
    $('worklist-pager').hidden=pages<=1;
    $('worklist-prev').disabled=page===0;$('worklist-next').disabled=page>=pages-1;
    $('worklist-csv').disabled = !visible.length;
    $('worklist-xlsx').disabled = !visible.length;
  }
  function table() {
    return {name:'處理工作清單',widths:[38,60,18,28,18,26,32,26,30,28,26,45,20,30],
      header:['公告 ID','公告標題','風險','影響產品','CVSS','利用狀態','修正狀態','處理進度','CVE','來源差異','最後更新','處理備註','提醒日期','公告連結'],
      rows:visible.map(row=>{
        const {score,known,fix,conflict} = riskInfo(row);
        return [row.id,row.title,row.impact || '',row.products.join('、'),score ?? '未確認',riskInfo(row).exploitation,fix,statusFor(row),row.cves.join('、'),conflict.join('、'),timestamp(row.modified),recordFor(row).note??'',recordFor(row).due??'',row.url];
      })};
  }
  $('worklist-search').oninput = $('worklist-evidence').onchange = $('worklist-filter').onchange = ()=>{page=0;render();};
  $('worklist-prev').onclick=()=>{page--;render();};$('worklist-next').onclick=()=>{page++;render();};
  const sync=event=>{if(event.key===key){try{saved=JSON.parse(event.newValue)??{};}catch{}if(dialog.open)render();}};
  window.addEventListener('storage',sync);
  dialog.onclose=()=>window.removeEventListener('storage',sync);
  $('worklist-backup').onclick=()=>download(new Blob([JSON.stringify(saved,null,2)],{type:'application/json'}),'Cisco-PSIRT-worklist-backup.json');
  $('worklist-restore').onchange=async event=>{
    try{const file=event.target.files?.[0];if(!file)return;if(file.size>200000)throw Error();const values=JSON.parse(await file.text());if(!values||typeof values!=='object'||Array.isArray(values))throw Error();
      const entries=Object.entries(values);if(entries.length>1000||entries.some(([id,v])=>!/^cisco-sa-[a-z0-9.-]+$/.test(id)||!Number.isFinite(Date.parse(v?.revision))||!statuses.includes(v.status)||typeof(v.note??'')!=='string'||(v.note??'').length>500||!(/^\d{4}-\d{2}-\d{2}$/.test(v.due??'')||!v.due)))throw Error();
      saved={...saved,...Object.fromEntries(entries)};localStorage.setItem(key,JSON.stringify(saved));note.textContent='已匯入處理進度。';render();
    }catch{note.textContent='無法匯入備份，請確認檔案格式。';}finally{event.target.value='';}
  };
  $('worklist-csv').onclick = ()=>download(new Blob([csvText(table())],{type:'text/csv;charset=utf-8'}),'Cisco-PSIRT-worklist.csv');
  $('worklist-xlsx').onclick = async()=>{
    try {
      const {workbook} = await import('./workbook.mjs');
      download(await workbook([table()]),'Cisco-PSIRT-worklist.xlsx');
    } catch { note.textContent='Excel 匯出失敗，請重新嘗試。'; }
  };
  render(); dialog.showModal();
}

export async function openHealth(snapshot,runs) {
  const dialog = $('health-dialog');
  const status = $('health-details');
  const list = $('health-runs');
  const log = $('health-log');
  status.textContent = '正在讀取更新紀錄…';
  list.replaceChildren(); log.replaceChildren();
  dialog.showModal();
  const coverage=snapshot?evidenceCounts(snapshot.rows):null;
  status.textContent = snapshot ? '最近共用更新 '+timestamp(snapshot.checkedAt)+' · 風險證據 '+coverage.verified+'/'+coverage.eligible+(coverage.pending?' · '+coverage.pending+' 則待補查':'') : '共用資料未載入';
  for (const run of runs.slice(0,6)) {
    const item = make('li','');
    const link = make('a',timestamp(run.created_at)+' · '+(run.conclusion || run.status)+' ↗');
    if (Number.isSafeInteger(run.id)) {
      link.href='https://github.com/lexusux9060/cisco-psirt-dashboard/actions/runs/'+run.id;
      link.target='_blank'; link.rel='noopener noreferrer';
    }
    item.append(link,make('span',' · '+run.event));
    const button = make('button','查看階段');
    button.type='button'; button.className='button';
    const details = make('p','');
    button.onclick = async()=>{
      button.disabled=true;
      try {
        const response = await fetch('https://api.github.com/repos/lexusux9060/cisco-psirt-dashboard/actions/runs/'+run.id+'/jobs',{signal:AbortSignal.timeout(8000)});
        if (!response.ok) throw Error();
        const {jobs} = await response.json();
        details.textContent = jobs.map(job=>job.name+' · '+(job.conclusion || job.status)).join(' / ');
      } catch { details.textContent='階段紀錄暫時無法讀取，請開啟 GitHub 執行連結。'; }
      finally {button.disabled=false;}
    };
    item.append(button,details); list.append(item);
  }
  if (!runs.length) list.append(make('li','目前無法取得 GitHub Actions 執行資訊。'));
  try {
    const response = await fetch('./data/update-health.json',{cache:'no-store',signal:AbortSignal.timeout(8000)});
    if (!response.ok) throw Error();
    const history = await response.json();
    const first=firstWeeklySuccess(history);
    const second=history[0]?.sourceChecks?.secondary;
    if(second?.state==='difference')status.textContent+=' · Cisco 第二來源有 '+second.count+' 項差異待核對';
    if(second?.state==='unavailable')status.textContent+=' · 第二來源暫時無法查詢';
    if(second?.state==='not-configured')status.textContent+=' · OpenVuln 第二來源未設定';
    const reconciliation=snapshot?.sourceChecks?.reconciliation;
    if(reconciliation?.missing?.length||reconciliation?.different?.length)status.textContent+=' · 原廠清單待核對 '+(reconciliation.missing?.length??0)+' 則缺項、'+(reconciliation.different?.length??0)+' 則欄位差異';
    if(first) status.textContent += ' · 本週有紀錄的最早查核 '+timestamp(first.checkedAt)+'（目標後 '+first.delayMinutes+' 分鐘'+(first.delayMinutes>30?'，超過 08:30 目標':'')+'）';
    for (const entry of history.slice(0,8)) {
      const retry = entry.retries.length ? entry.retries.map(r=>r.code+'（'+Math.round(r.delay/1000)+'s）').join('、') : '無重試';
      log.append(make('li',timestamp(entry.checkedAt)+' · '+entry.retries.length+' 次重試 · '+retry+' · 證據 '+entry.verifiedEvidence+'/'+(entry.eligibleEvidence??entry.total)));
    }
  } catch { log.append(make('li','建置查核紀錄暫時無法取得。')); }
  try{
    const response=await fetch(CHECK_HISTORY_URL+'?check='+Date.now(),{cache:'no-store',signal:AbortSignal.timeout(8000)});
    if(!response.ok)throw Error();
    const checks=verifiedCheckHistory(await response.json(),snapshot?.edition);
    for(const entry of checks.slice(0,6)){
      const node=make('li',timestamp(entry.checkedAt)+' · 查核成功，無公告變更 ');
      const link=make('a','執行紀錄 ↗');link.href='https://github.com/lexusux9060/cisco-psirt-dashboard/actions/runs/'+entry.runId;link.target='_blank';link.rel='noopener noreferrer';node.append(link);log.prepend(node);
    }
  }catch{}
}
