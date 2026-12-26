import {evidenceCounts} from './risk.mjs';
import {firstWeeklySuccess,CHECK_HISTORY_URL,verifiedCheckHistory} from './health.mjs';
import {timestamp} from './report-data.mjs';

const $ = id=>document.getElementById(id);
const make = (tag,text)=>Object.assign(document.createElement(tag),{textContent:text});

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
