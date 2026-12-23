import {SIR, advisoryUrl, normalizeProductText} from './catalog.mjs';
import {summarize, localKey} from './summary.mjs';
import {riskInfo,riskChanges} from './risk.mjs';

export const rangeLabel = ({from,until}) => localKey(from)+' 至 '+localKey(until-1);
export const timestamp = time => new Date(Date.parse(time)+28800000).toISOString().slice(0,19).replace('T',' ');
const key = row=>row.id.toLowerCase();
const names = list=>[...new Set(list)].sort().join('、');
const distinctCVEs = rows=>new Set(rows.flatMap(r=>r.cves.map(id=>id.toUpperCase()))).size;
const count = (rows,predicate)=>rows.filter(predicate).length;

function groups(rows) {
  return [
    ['公告總數',items=>items.length],
    ['不重複 CVE',distinctCVEs],
    ['已知利用',items=>count(items,r=>riskInfo(r).known)],
    ...['首次發布','修訂'].map(change=>[change,items=>count(items,r=>r.change===change)]),
    ...[...SIR,null].map(level=>[level || '未評級',items=>count(items,r=>r.impact===level)]),
    ...[...new Set(rows.flatMap(r=>r.products))].sort().map(name=>
      ['產品 · '+name,items=>count(items,r=>r.products.includes(name))])
  ];
}

export function filterRows(state) {
  return [['產品',state.product==='watched' ? names(state.watched) : state.product==='group' ? names(state.group) : state.product || '全部產品'],
    ['風險',state.severity || '全部級別'],['公告變更',state.change || '全部變更'],['關鍵字',state.query.trim() || '不限']];
}

function tables(summary, details, conditions) {
  return [summary,details,{name:'查詢條件',widths:[24,80],header:['項目','內容'],
    rows:[...conditions,['時區','台灣時間 UTC+8'],['產品統計','一則公告可涉及多個產品，各產品分別計數。']]}];
}

export function exportTables({state,view,selection,source,snapshot}, chosen, perCVE) {
  const rows = chosen ? selection : view.matching;
  const lines = [];
  for (const row of rows) {
    const ids = [...new Set(row.cves.map(id=>id.toUpperCase()))];
    for (const cve of perCVE && ids.length ? ids : [ids.join('、')]) {
      lines.push([row.id,cve,row.impact || '未評級',chosen ? row.selection : row.change,
        timestamp(row.published),timestamp(row.modified),names(row.products),normalizeProductText(row.title),
        row.productEvidence || '',advisoryUrl(row.id),riskInfo(row).score ?? '待確認',riskInfo(row).exploitation,riskInfo(row).fix,riskInfo(row).conflict.join('、'),riskInfo(row).evidence?.checkedAt ?? '']);
    }
  }
  const summary = {name:'Summary',widths:[40,18],header:['統計項目','數量'],
    rows:[['輸出列數',lines.length],...groups(rows).filter(([name])=>!chosen || !['首次發布','修訂'].includes(name))
      .map(([name,get])=>[name,get(rows)])]};
  const details = {name:perCVE?'CVE 明細':'公告明細',widths:[40,28,17,chosen?43:16,23,23,32,74,32,18,12,18,22,32,26],
    header:['公告 ID','CVE','風險等級',chosen?'勾選期間與變更':'公告變更','首次發布 (UTC+8)','最後更新 (UTC+8)',
      '影響產品','公告標題','分類依據','公告連結','公告最高 CVSS','利用狀態','修正資訊','來源差異','證據查核 UTC'],rows:lines};
  const conditions = [['來源',source],['資料查核時間',timestamp(snapshot.checkedAt)],
    ['範圍',chosen?'已選公告，含其他頁及期間':'符合明細條件的所有頁面'],
    ['排序',state.sort==='priority'?'優先處理':state.sort==='risk'?'依風險':'依更新時間'],['格式',perCVE?'一列一 CVE，未列 CVE 的公告保留一列':'一列一公告']];
  if (!chosen) conditions.push(['統計期間',rangeLabel(view)],['資料涵蓋',view.complete?'已核對':'未完整，僅列已知公告'],
    ['趨勢指定日期',state.detail ? rangeLabel({from:state.detail.start,until:state.detail.end}) : '不限'],...filterRows(state));
  return tables(summary,details,conditions);
}

// Both sides use the dashboard's own date, product, risk and keyword semantics.
// In a live comparison there is just one latest row per ID. Its activity in
// each week determines first publication vs. revision.
export function compareReports(baseline,target,state,now) {
  const weekView = item=>summarize(item.snapshot,{...state,week:item.week,days:7,rolling:false,detail:null},now);
  const left = weekView(baseline), right = weekView(target);
  if (!left.complete || !right.complete) return null;
  const sameWeek = baseline.week===target.week;
  const old = new Map(left.matching.map(row=>[key(row),row]));
  const next = new Map(right.matching.map(row=>[key(row),row]));
  const records = [];
  for (const id of new Set([...next.keys(),...old.keys()])) {
    const a = old.get(id), b = next.get(id);
    const reasons = [];
    if (a && b) {
      if (names(a.products)!==names(b.products)) reasons.push('產品變更');
      if (a.impact!==b.impact) reasons.push('等級變更');
      if (a.title!==b.title || names(a.cves)!==names(b.cves)) reasons.push('內容變更');
      if (a.published!==b.published || a.modified!==b.modified) reasons.push('日期變更');
      reasons.push(...riskChanges(a,b));
    }
    if (!sameWeek && b?.change==='修訂') reasons.unshift('修訂');
    const type = !b ? 'removed' : reasons.length ? 'updated' : !a ? 'new' : 'same';
    const label = {removed:sameWeek?'移出篩選結果':'僅基準週',updated:reasons.join('、'),
      new:sameWeek?'新增收錄':'首次發布',same:'無變更'}[type];
    records.push({type,label,a,b,row:b??a});
  }
  const order = ['updated','new','removed','same'];
  records.sort((a,b)=>order.indexOf(a.type)-order.indexOf(b.type));
  const metrics = groups([...left.matching,...right.matching]).map(([name,get])=>{
    const before = get(left.matching), after = get(right.matching);
    return [name,before,after,after-before];
  });
  return {left,right,metrics,records};
}

export function comparisonTables(result,baseline,target,state) {
  const {records,metrics,left,right} = result;
  const summary = {name:'Summary',widths:[40,19,19,14],header:['統計項目','基準','比較','差額'],rows:metrics};
  const details = {name:'週報差異',widths:[24,40,24,18,18,30,30,23,23,68,28,28,18,12,12,22,22,22,22],
    header:['差異','公告 ID','CVE','基準等級','比較等級','基準產品','比較產品','基準最後更新','比較最後更新','公告標題','基準週與來源','比較週與來源','公告連結','基準 CVSS','比較 CVSS','基準利用狀態','比較利用狀態','基準修正資訊','比較修正資訊'],
    tones:records.map(item=>item.type),rows:records.map(({label,a,b,row})=>[
      label,row.id,names(row.cves),a ? a.impact || '未評級':'',b ? b.impact || '未評級':'',
      a ? names(a.products):'',b ? names(b.products):'',a?timestamp(a.modified):'',b?timestamp(b.modified):'',
      normalizeProductText(row.title),baseline.week+' · '+baseline.source,target.week+' · '+target.source,advisoryUrl(row.id),a?riskInfo(a).score??'待確認':'',b?riskInfo(b).score??'待確認':'',a?riskInfo(a).exploitation:'',b?riskInfo(b).exploitation:'',a?riskInfo(a).fix:'',b?riskInfo(b).fix:''])};
  return tables(summary,details,[['基準',baseline.source+' · '+rangeLabel(left)],['基準查核時間',timestamp(baseline.snapshot.checkedAt)],
    ['比較',target.source+' · '+rangeLabel(right)],['比較查核時間',timestamp(target.snapshot.checkedAt)],
    ['比較範圍','依週次與明細搜尋比較，不套用趨勢指定日期。僅出現在基準的公告不代表已修復。'],
    ...filterRows(state)]);
}

export function csvText({header,rows}) {
  function cell(value) {
    const text = String(value);
    const safe = /^[\s\u0000-\u001f\u200b-\u200f]*[=+\-@＝＋－＠]/u.test(text) ? "'"+text : text;
    return '"'+safe.replaceAll('"','""')+'"';
  }
  return '\ufeff'+[header,...rows].map(row=>row.map(cell).join(',')).join('\r\n')+'\r\n';
}
