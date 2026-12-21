import {riskInfo, uniqueCves} from './evidence.mjs';
import {sortedRecords, weeklyDue} from './summary.mjs';
import {csvText, timestamp} from './report-data.mjs';

const $ = id=>document.getElementById(id);
const make = (tag,text)=>Object.assign(document.createElement(tag),{textContent:text});
const key = 'psirt-personal-review-v1';
const statuses = ['待確認','評估中','已處理'];
let saved = {};
try { saved = JSON.parse(localStorage.getItem(key)) ?? {}; } catch {}
function statusFor(row) {
  const value = saved[row.id.toLowerCase()];
  return value?.revision===row.modified && statuses.includes(value.status) ? value.status : statuses[0];
}
function setStatus(row,status) {
  saved[row.id.toLowerCase()] = {revision:row.modified,status};
  try { localStorage.setItem(key,JSON.stringify(saved)); }
  catch { $('worklist-note').textContent = '瀏覽器儲存不可用，狀態只保留於目前頁面。'; }
}
function download(blob,name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href=url; link.download=name; link.click();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
}
export function openWorklist(rows,period) {
  const dialog = $('worklist-dialog');
  const ordered = sortedRecords(rows,'priority');
  let visible = [];
  const note = $('worklist-note');
  note.textContent = '處理進度保存在本機瀏覽器。公告修訂時回到待確認。';
  $('worklist-period').textContent = period+' · '+rows.length+' 則公告 · '+uniqueCves(rows)+' 個不重複 CVE';
  $('worklist-filter').value = '';
  $('worklist-evidence').value = '';
  $('worklist-search').value = '';
  function render() {
    const filter = $('worklist-filter').value;
    const query = $('worklist-search').value.toLowerCase().trim();
    const evidenceFilter = $('worklist-evidence').value;
    visible = ordered.filter(r=> (!evidenceFilter || (evidenceFilter==='conflict' ? riskInfo(r).conflict.length : !riskInfo(r).evidence?.csaf || !riskInfo(r).evidence?.article)) && (!filter||statusFor(r)===filter) && (!query||[r.title,r.id,...r.cves,...r.products].some(s=>s.toLowerCase().includes(query))));
    const list = $('worklist-rows');
    list.replaceChildren();
    for (const row of visible) {
      const item = make('article','');
      const head = make('div','');
      const link = make('a',row.title+' ↗');
      link.href=row.url; link.target='_blank'; link.rel='noopener noreferrer';
      head.append(make('strong',row.impact || '等級待核對'),link);
      const {known,score,fix,conflict} = riskInfo(row);
      const detail = make('p',[row.products.join('、'),known?'已知利用':'利用狀態待確認',score===null?'CVSS 待確認':'CVSS '+score.toFixed(1),fix].join(' · '));
      const select = document.createElement('select');
      for (const status of statuses) select.add(new Option(status,status));
      select.value = statusFor(row);
      select.setAttribute('aria-label',row.id+' 處理進度');
      select.onchange = ()=>{setStatus(row,select.value);if (filter) render();};
      item.append(head,detail,make('p',row.cves.join('、') || row.id));
      if (conflict.length) item.append(make('p','來源差異 · '+conflict.join('、')));
      item.append(select);
      list.append(item);
    }
    $('worklist-count').textContent = '顯示 '+visible.length+' 則';
    $('worklist-csv').disabled = !visible.length;
    $('worklist-xlsx').disabled = !visible.length;
  }
  function table() {
    return {name:'處理工作清單',widths:[38,60,18,28,18,26,32,26,30,28,26,30],
      header:['公告 ID','公告標題','風險','影響產品','CVSS','利用狀態','修正狀態','處理進度','CVE','來源差異','最後更新','公告連結'],
      rows:visible.map(row=>{
        const {score,known,fix,conflict} = riskInfo(row);
        return [row.id,row.title,row.impact || '',row.products.join('、'),score ?? '未確認',known?'已知利用':'未確認',fix,statusFor(row),row.cves.join('、'),conflict.join('、'),timestamp(row.modified),row.url];
      })};
  }
  $('worklist-search').oninput = $('worklist-evidence').onchange = $('worklist-filter').onchange = render;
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
  const due = weeklyDue(Date.now());
  const latestDue = Date.now()<due ? due-604800000 : due;
  const delay = Math.max(0,Date.parse(snapshot?.checkedAt)-latestDue);
  status.textContent = snapshot ? '共用資料最後查核 '+timestamp(snapshot.checkedAt)+'（台灣時間） · 本週更新'+
    (Date.parse(snapshot.checkedAt)>=latestDue?'距排程 '+Math.round(delay/60000)+' 分鐘':'尚待查核') : '共用資料未載入';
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
    for (const entry of history.slice(0,8)) {
      const retry = entry.retries.length ? entry.retries.map(r=>r.code+'（'+Math.round(r.delay/1000)+'s）').join('、') : '無重試';
      log.append(make('li',timestamp(entry.checkedAt)+' · '+entry.trigger+' · '+entry.retries.length+' 次重試 · '+retry+' · CSAF '+entry.verifiedEvidence+'/'+entry.total));
    }
  } catch { log.append(make('li','建置查核紀錄暫時無法取得。')); }
}
