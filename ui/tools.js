import {archivedWeek, publishedEdition, shareLink} from './share.mjs';
import {compareReports, comparisonTables, csvText, exportTables, filterRows, rangeLabel, timestamp} from './report-data.mjs';
import {dayMs, isoStart, localKey, summarize} from './summary.mjs';
import {riskInfo} from './risk.mjs';

const $ = id=>document.getElementById(id);
const el = (tag,text)=>{
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
};
const signed = n=>n>0?'+'+n:String(n);
const listFilters = state=>filterRows(state).map(([,value],i)=>i===3 ? (value==='不限'?'':'搜尋「'+value+'」') : value).filter(Boolean).join(' · ');

function metricsTable(metrics) {
  const table = document.createElement('table');
  const header = table.createTHead().insertRow();
  for (const title of ['項目','基準','比較','差額']) header.append(el('th',title));
  const body = table.createTBody();
  for (const [name,a,b,diff] of metrics) {
    const row = body.insertRow();
    row.append(el('th',name.replace(/^產品 · /,'')),el('td',a),el('td',b),el('td',signed(diff)));
  }
  return table;
}

function renderComparison({metrics,records,left,right}) {
  const [,a,b,diff] = metrics[0];
  $('compare-total').textContent = '基準 '+a+' 則 → 比較 '+b+' 則　差額 '+signed(diff);
  const panel = $('compare-result');
  const products = document.createElement('details');
  const grouped = metrics.filter(([label])=>label.startsWith('產品 · '));
  products.append(el('summary','產品差異（'+grouped.length+'）'),metricsTable(grouped));
  const dates = el('p','基準 '+rangeLabel(left)+'，比較 '+rangeLabel(right)+'。僅基準週出現不代表已修復。');
  dates.className = 'caption';
  panel.append(metricsTable(metrics.filter(([label])=>!label.startsWith('產品 · '))));
  if (grouped.length) panel.append(products);
  panel.append(dates);
  const details = document.createElement('details');
  details.append(el('summary','逐筆核對公告（'+records.length+'）'));
  for (const {row,label,type,a,b} of records) {
    const item = document.createElement('article');
    item.dataset.type = type;
    const link = el('a',row.title+' ↗');
    link.href = row.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    item.append(el('strong',label+' · '+row.id),link);
    for (const [name,value] of [['基準',a],['比較',b]]) {
      if (value) {
        const risk=riskInfo(value);
        item.append(el('div',name+' · '+(value.impact || '未評級')+' · '+value.products.join('、')+' · '+localKey(Date.parse(value.modified))));
        if(type==='updated'&&value.impact!=='Informational')item.append(el('div',name+' · '+(risk.score===null?'CVSS 待確認':'CVSS '+risk.score.toFixed(1))+' · '+risk.exploitation+' · '+risk.fix));
      }
    }
    details.append(item);
  }
  if (records.length) panel.append(details);
}

function buildLink(ctx) {
  const {state,archive,entries,published,localOnly,now} = ctx;
  const entry = archive && entries.find(item=>item.week===state.week);
  const snapshot = archive?.snapshot ?? published;
  const query = $('share-query').checked;
  const filters = {...state,query:query ? state.query : ''};
  $('group-label').hidden = state.product!=='watched';
  $('query-label').hidden = !state.query.trim();
  $('share-url').value = '';
  $('file-status').textContent = '';
  $('share-note').textContent = '';
  $('share-summary').textContent = '';
  $('copy-url').disabled = true;
  if (state.product==='watched') {
    if (!$('share-group').checked) {
      $('share-title').textContent = '要分享這些關注產品嗎？';
      $('share-summary').textContent = [...state.watched].join('、');
      $('share-note').textContent = '勾選後才會建立連結。收件人的關注清單會保持原樣。';
      return;
    }
    filters.product = 'group';
    filters.group = [...state.watched];
  }
  try {
    const view = summarize(snapshot,filters,now);
    if (state.detail && (ctx.view.from!==view.from || ctx.view.until!==view.until)) throw new Error('Local period');
    const url = shareLink(location.href,filters,snapshot,entry,now,query);
    $('share-title').textContent = rangeLabel(view)+' · '+(view.complete?'明細 ':'已核對 ')+view.matching.length+' 則';
    $('share-summary').textContent = listFilters(filters)+(state.detail?' · 指定 '+rangeLabel({from:state.detail.start,until:state.detail.end}):'');
    $('share-note').textContent = (localOnly?'本機查核結果可能不同。':'')+'連結固定於 '+timestamp(snapshot.checkedAt)+' 的'+(archive?'封存週報':'公開版本')+'。';
    $('share-url').value = url;
    $('copy-url').disabled = false;
  } catch {
    $('share-title').textContent = '無法建立這個檢視的連結';
    $('share-note').textContent = query ? '請縮短搜尋文字或取消勾選後再試。' :
      '請確認共用版本可用，或移除本機查核專屬的日期限制。';
  }
}

function download(blob,filename) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),60000);
}

export function openHub(ctx) {
  const {state,view,selection,live,liveSource,now,entries,weeks} = ctx;
  const dialog = $('report-hub');
  if (dialog.open) return;
  const mode = $('compare-mode'), base = $('base-week'), target = $('target-week');
  const choices = $('file-scope'), format = $('file-format');
  const status = $('file-status');
  let tables, filename, generation = 0;
  function ready(next, name) {
    tables = next;
    filename = name;
    status.textContent = '';
    $('file-xlsx').disabled = $('file-csv').disabled = !tables;
  }
  function extract() {
    const chosen = choices.value==='chosen', perCVE = format.value==='cve';
    const rows = chosen ? selection : view.matching;
    const output = exportTables(ctx,chosen,perCVE);
    $('file-total').textContent = rows.length+' 則公告 · '+output[1].rows.length+' 列'+
      (rows.length?'':'，請調整條件或選取公告');
    $('file-context').textContent = (chosen ? '含其他頁及其他期間的勾選項目。' :
      rangeLabel(view)+' · '+listFilters(state)+' · 含所有分頁'+(state.detail?'，限 '+rangeLabel({from:state.detail.start,until:state.detail.end}):'')+
      (view.complete?'。':'。資料涵蓋尚未完整。'))+' '+ctx.source+' · '+timestamp(ctx.snapshot.checkedAt);
    ready(rows.length?output:null,(chosen?'selected':localKey(view.from)+'-'+localKey(view.until-1))+(perCVE?'-CVE':'-advisories'));
  }

  let versions = [];
  const editionWeek = $('edition-week');
  async function setWeeks() {
    const selection = ++generation;
    const editionMode = mode.value==='edition';
    $('edition-week-field').hidden = !editionMode;
    $('base-label-text').textContent = editionMode ? '基準版本' : '基準週';
    $('target-label-text').textContent = editionMode ? '比較版本' : '比較週';
    if (editionMode) {
      ready(null);
      $('compare-result').replaceChildren();
      $('compare-total').textContent = '正在讀取公開版本…';
      try {
        const response = await fetch('./data/editions.json',{signal:AbortSignal.timeout(8000)});
        if (!response.ok) throw Error();
        const index = await response.json();
        if (selection!==generation) return;
        editionWeek.replaceChildren(...weeks.filter(w=>isoStart(w)+7*dayMs<=now).map(w=>new Option(w,w)));
        if (editionWeek.querySelector('option[value="'+state.week+'"]')) editionWeek.value=state.week;
        function setVersions() {
          const week = editionWeek.value;
          versions = index.filter(e=>e.coverageStart<=week && Date.parse(e.coveredThrough)>=isoStart(week)+7*dayMs);
          for (const control of [base,target]) control.replaceChildren(...versions.map(v=>new Option(timestamp(v.checkedAt)+' · '+v.id.slice(0,8),v.id)));
          $('base-field').hidden = false;
          target.selectedIndex=0; base.selectedIndex=versions.length>1?1:-1;
          compare();
        }
        editionWeek.onchange=setVersions;
        setVersions();
      } catch { if (selection===generation) $('compare-total').textContent='無法讀取公開版本索引。'; }
      return;
    }
    const options = mode.value==='live' ? weeks : entries.map(entry=>entry.week);
    const chosen = options.includes(state.week) ? state.week : options[0];
    for (const select of [target,base]) {
      select.replaceChildren(...options.map(week=>new Option(week,week)));
    }
    $('base-field').hidden = mode.value==='revision';
    target.value = chosen;
    base.value = chosen ? localKey(isoStart(chosen)-7*dayMs) : '';
    if (!base.value) base.value = options.find(week=>week<chosen) || '';
    compare();
  }

  async function compare() {
    const id = ++generation;
    const revision = mode.value==='revision';
    const editionMode=mode.value==='edition';
    const start = revision ? target.value : base.value;
    const end = target.value;
    const result = $('compare-total');
    ready(null);
    $('compare-result').replaceChildren();
    const context = listFilters(state)+'。依週次比較，不套用趨勢指定日期。';
    $('compare-context').textContent = context;
    if (!start || !end || (!revision && (editionMode ? versions.findIndex(v=>v.id===start)<=versions.findIndex(v=>v.id===end) : start>=end))) {
      result.textContent = '請選擇早於比較週的基準週。';
      return;
    }
    result.textContent = '正在核對兩份週報…';
    async function source(week,frozen) {
      if (!frozen) return {week,snapshot:live,source:liveSource};
      const archive = await archivedWeek(entries,week);
      return {week,snapshot:archive.snapshot,source:'封存週報'};
    }
    try {
      const [before,after] = await (editionMode
        ? Promise.all([start,end].map(async id=>({week:editionWeek.value,snapshot:await publishedEdition(id),source:'公開版本 '+id.slice(0,8)})))
        : Promise.all([source(start,mode.value!=='live'),source(end,mode.value==='archive')]));
      if (id!==generation) return;
      const report = compareReports(before,after,state,now);
      if (!report) {
        result.textContent = '資料未完整涵蓋所選週次，請改選其他週。';
        return;
      }
      const stamp = item=>item.source+' '+timestamp(item.snapshot.checkedAt);
      $('compare-context').textContent = context+' '+stamp(before)+(stamp(before)===stamp(after)?'':' → '+stamp(after))+
        (report.right.current?'。本週尚未結束，差額為截至查核時的結果。':'');
      renderComparison(report);
      ready(comparisonTables(report,before,after,state),'diff-'+mode.value+'-'+(editionMode?editionWeek.value+'-'+start.slice(0,8)+'-'+end.slice(0,8):start+'-'+end));
    } catch {
      if (id===generation) result.textContent = '未能驗證封存資料，請重新選擇週次再試。';
    }
  }

  const buttons = dialog.querySelectorAll('[data-tool]');
  function switchTool(tool) {
    generation++;
    ready(null);
    for (const button of buttons) {
      const active = button.dataset.tool===tool;
      button.setAttribute('aria-pressed',active);
      $(button.dataset.tool+'-panel').hidden = !active;
    }
    dialog.querySelector('.hub-body').scrollTop = 0;
    $('file-xlsx').hidden = $('file-csv').hidden = tool==='share';
    $('copy-url').hidden = tool!=='share';
    if (tool==='share') buildLink(ctx);
    else if (tool==='compare') setWeeks();
    else extract();
  }
  for (const button of buttons) button.onclick = ()=>switchTool(button.dataset.tool);
  choices.value = 'matching';
  choices.options[0].text = '目前明細（'+view.matching.length+'）';
  choices.options[1].text = '已選公告（'+selection.length+'）';
  choices.options[1].disabled = !selection.length;
  format.value = 'advisory';
  choices.onchange = format.onchange = extract;
  mode.options[1].disabled = entries.length<2;
  mode.options[2].disabled = !entries.length;
  mode.value = ctx.archive ? 'revision' : 'live';
  mode.onchange = setWeeks;
  base.onchange = target.onchange = compare;
  $('share-group').checked = false;
  $('share-group').onchange = ()=>buildLink(ctx);
  $('share-query').checked = false;
  $('share-query').onchange = ()=>buildLink(ctx);
  $('share-url').onclick = event=>event.target.select();
  $('copy-url').onclick = async ()=>{
    try {
      await navigator.clipboard.writeText($('share-url').value);
      status.textContent = '已複製連結';
    } catch {
      $('share-url').focus();
      $('share-url').select();
      status.textContent = '已選取網址，請手動複製';
    }
  };
  for (const ext of ['csv','xlsx']) {
    $('file-'+ext).onclick = async ()=>{
      const current = tables;
      if (!current) return;
      try {
        const blob = ext==='csv' ? new Blob([csvText(current[1])],{type:'text/csv;charset=utf-8'}) :
          (await import('./workbook.mjs')).workbook(current);
        if (current!==tables) return;
        download(blob,'Cisco-PSIRT-'+filename+'.'+ext);
        status.textContent = '已產生 '+current[1].rows.length+' 列明細';
      } catch {
        status.textContent = '產生檔案失敗，請重試。';
      }
    };
  }
  dialog.onclose = ()=>{ generation++; tables = null; };
  switchTool('extract');
  dialog.showModal();
}
