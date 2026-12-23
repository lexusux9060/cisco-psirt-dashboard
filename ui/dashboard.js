import {compareWeek, isWeek, newerSnapshot, verifyArchive} from './archives.mjs';
import { PRODUCTS as products, SIR as severities, canonicalProducts, advisoryUrl } from './catalog.mjs';
import { advisoryActivityInRange, fetchCiscoListing, fetchCiscoProductDetails, mergeCiscoListing, readSnapshot, listingErrorMessage } from './cisco-listing.mjs';
import { trendBins, dailyTrend, refreshChanges, selectionCounts, dayMs, displayCount, inPeriod, isoStart, localKey, sortedRecords, summarize, updatePending, sharedUpdateState, weekStart } from './summary.mjs';


import {riskInfo, uniqueCves} from './risk.mjs';
import {CHECK_HISTORY_URL,verifiedCheckHistory} from './health.mjs';

const byId = (id) => document.getElementById(id);
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const watchKey = 'cisco-psirt-favorites';
const state = { days: 7, rolling: false, week: '', product: '', severity: '', change: '', query: '', sort:'priority', trendMode:'first', page: 0, watched:new Set() };
const quickRanges = [7,14,30,90];
let reportSelection = new Map();
const selections = new Map([['',reportSelection]]);
let archive = null, archiveRequest = null;
const refreshCacheKey = 'cisco-psirt-pages-report-v1';
const nodes = { metrics: new Map(), products: new Map(), ring: new Map() };
const dateFmt = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric' });
const stampFmt = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', dateStyle: 'short', timeStyle: 'short' });
const timeFmt = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', hour:'2-digit', minute:'2-digit', hourCycle:'h23' });
const shortRange = (from, until) => dateFmt.format(from) + '–' + dateFmt.format(until - 1);
const ink = (severity) => 'var(--' + (severities.includes(severity) ? severity.toLowerCase() : 'unrated') + ')';
const timers = new WeakMap();
let data, trendFrame, trendValues, trendMax, trendWidth;
let plotGeneration = 0, dashboardGeneration = 0, hasRendered = false, refreshing = false;

let shared, local, view, edition;
let showAllProducts = false;
let loadingReport = false;
let pageRows = [], changes = [], bins = [];
let pinnedStart = null;
let panePositions = {};
let dismissTooltip = () => {};
let revisionIndex;
async function showRevisionHistory(row,container) {
  if(container.dataset.loaded)return;
  container.dataset.loaded='true';
  container.textContent='正在讀取已保留版本…';
  try {
    revisionIndex??=fetch('./data/revisions.json',{signal:AbortSignal.timeout(10000)}).then(response=>{if(!response.ok)throw Error();return response.json();}).catch(error=>{revisionIndex=null;throw error;});
    const index=await revisionIndex;
    const entries=(index[row.id.toLowerCase()]??[]).filter(e=>e.modified<=row.modified);
    container.replaceChildren(el('p','caption','公開版本中已留存的修訂。'));
    for(const entry of entries)container.append(el('p',null,(entry.modified===entry.published?'首次發布':'修訂')+' · '+stampFmt.format(Date.parse(entry.modified))+' · '+(entry.impact??'未評級')));
    if(!entries.some(e=>e.modified===row.modified))container.append(el('p',null,'目前版本 · '+stampFmt.format(Date.parse(row.modified))));
  } catch {delete container.dataset.loaded;container.textContent='修訂紀錄暫時無法取得，重新展開可再試。';}
}

async function withReports(open) {
  // Native imports share one module instance even after several exports.
  if (loadingReport) return;
  loadingReport = true;
  try {
    const reports = await import('./reports.js');
    await open(reports);
  } catch {
    refreshMessage('error', '無法開啟報告，請確認網路連線後重新載入。');
  } finally {
    loadingReport = false;
  }
}

function initAppearance() {
  const control = byId('appearance');
  const meta = document.querySelector('meta[name="color-scheme"]');
  const appearanceKey = 'psirt-appearance';
  const apply = value => {
    const theme = value === 'light' || value === 'dark' ? value : 'system';
    control.value = theme;
    const next = theme === 'system' ? 'light dark' : theme;
    if (next === meta.content) return;
    // Switch foreground and background together, including during hover.
    document.documentElement.classList.add('changing-theme');
    meta.content = next;
    requestAnimationFrame(() => requestAnimationFrame(() => document.documentElement.classList.remove('changing-theme')));
  };
  apply(meta.content);
  control.addEventListener('change', () => {
    apply(control.value);
    try {
      if (control.value === 'system') localStorage.removeItem(appearanceKey);
      else localStorage.setItem(appearanceKey,control.value);
    } catch {}
  });
  window.addEventListener('storage', event => {
    if (event.key === appearanceKey || event.key === null) apply(event.newValue);
  });
}

function el(tag, cls, value) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (value !== undefined) node.textContent = value;
  return node;
}
function svg(tag, attr = {}) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  Object.entries(attr).forEach(([name,value]) => node.setAttribute(name, value));
  return node;
}
function swatch(severity) {
  const node = el('i','swatch');
  node.setAttribute('aria-hidden','true');
  node.style.setProperty('--ink',ink(severity));
  return node;
}
function countTo(node, end, initial = false) {
  if (!initial) {
    updateNumber(node, end ?? '—');
    const pending = timers.get(node);
    if (pending) cancelAnimationFrame(pending);
    timers.delete(node);
    return;
  }
  const frame = timers.get(node);
  if (frame) cancelAnimationFrame(frame);
  const start = 0;
  if (end === null || reducedMotion.matches || start === end) {
    node.textContent = end ?? '—';
    return;
  }
  let begin;
  const tick = (now) => {
    begin ??= now;
    const t = Math.min(1,(now-begin)/800);
    node.textContent = Math.round(start+(end-start)*(1-(1-t)**3));
    if (t < 1) timers.set(node,requestAnimationFrame(tick));
  };
  node.textContent = start;
  timers.set(node,requestAnimationFrame(tick));
}
function connectChoice(node, action) {
  node.type='button';
  node.setAttribute('aria-pressed','false');
  node.addEventListener('click',action);
}
const activeData = () => archive?.snapshot ?? edition?.snapshot ?? data;
const sourceName = () => archive ? archiveLabel() : edition ? '分享版本' : data===local ? '本機查核' : '共用查核';

async function openTools() {
  try {
    const {openHub} = await import('./tools.js');
    const now = edition?.now ?? Date.now();
    openHub({
      state:{...state},view,now,selection:selectionRows(),snapshot:activeData(),source:sourceName(),
      entries:archiveOptions(),archive,live:edition?.snapshot ?? data,
      liveSource:edition ? '分享版本' : data===local ? '本機查核' : '共用查核',
      published:edition?.snapshot ?? shared, localOnly:!archive && !edition && data===local,
      weeks:[...byId('week').options].map(option=>option.value).filter(isWeek)
    });
  } catch {
    refreshMessage('error','無法開啟報表與分享，請重新載入後再試。');
  }
}

function clearShare() {
  if (byId('shared-view').hidden) return;
  byId('shared-view').hidden = true;
  if (location.hash.startsWith('#view=')) history.replaceState(null,'',location.pathname+location.search);
  if (edition) {
    edition = null;
    showArchive(null);
    setWeeks();
  }
}

async function openShare() {
  try {
    const {restoreLink} = await import('./share.mjs');
    const link = await restoreLink(location.hash,archiveOptions());
    Object.assign(state,link.filters);
    if (state.product==='group') {
      byId('product').add(new Option('分享產品（'+state.group.join('、')+'）','group'),1);
    }
    byId('search').value = state.query;
    pinnedStart = state.detail?.start ?? null;
    if (link.archive) showArchive(link.archive);
    else {
      edition = link.edition;
      if (![...byId('week').options].some(item=>item.value===state.week)) {
        byId('week').add(new Option(state.week,state.week));
      }
      reportSelection = new Map();
      byId('refresh').disabled = true;
      byId('local-note').textContent = '回到最新資料後可立即更新';
    }
    byId('shared-label').textContent = '分享檢視 · '+stampFmt.format(Date.parse(activeData().checkedAt))+
      ' 的資料。'+(state.product==='group' ? '產品篩選為 '+state.group.join('、')+'。' : '')+'切換期間可返回最新資料。';
    render(true);
  } catch {
    byId('shared-label').textContent = '未能驗證分享連結或指定版本。以下為預設檢視，未套用分享條件。';
  }
  byId('shared-view').hidden = false;
}
const archiveLabel = () => {
  const version = archive.version.startsWith('v') ? archive.version : '快照 ' + archive.version.slice(0,7);
  return '發布當時 · ' + version;
};
function archiveOptions() {
  const options = shared?.archives ?? data.archives;
  return Array.isArray(options) ? options.filter(entry=>isWeek(entry?.week)) : [];
}

function showArchive(next) {
  archive = next;
  const week = next?.week ?? '';
  if (!selections.has(week)) selections.set(week,new Map());
  reportSelection = selections.get(week);
  byId('archive').options[0].text = next ? '返回最新資料' : '歷史週報';
  byId('archive').value = week;
  byId('archive-info').hidden = !next;
  byId('archive-message').hidden = true;
  byId('refresh').disabled = Boolean(edition);
  byId('local-note').textContent = next ? '立即更新會回到最新資料' : '立即更新僅適用於此瀏覽器';
  if (!next) return;
  byId('refresh-result').hidden = true;
  byId('archive-source').textContent='封存';
  byId('archive-source').setAttribute('aria-label','封存週報，沿用當時分類');
  const diff = compareWeek(next,data);
  const list = byId('archive-list');
  list.replaceChildren();
  byId('archive-changes').open = false;
  byId('archive-summary').textContent=diff?'差異 '+diff.changes.length+' 則':'差異待核對';
  if(diff)list.append(el('li','caption','當時封存 '+diff.frozen+' 則 · 最新重算 '+diff.current+' 則。'));
  for (const {row,reason} of diff?.changes ?? []) {
    const item = el('li',null,reason+'　');
    const link = el('a',null,row.title);
    link.href = row.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    item.append(link,el('small',null,'　'+row.id));
    list.append(item);
  }
  if (!list.children.length) list.append(el('li',null,diff ? '本週公告、日期、級別與產品皆相同。' : '請稍後再查。'));
}

function leaveArchive() {
  clearShare();
  archiveRequest?.abort();
  archiveRequest = null;
  byId('archive-message').hidden = true;
  if (archive) showArchive(null);
  byId('archive').value = '';
}

async function selectArchive(week) {
  archiveRequest?.abort();
  if (!week) {
    setFilter('week',state.week,false);
    return;
  }
  const item = archiveOptions().find(entry=>entry.week===week);
  if (!item || refreshing) return;
  const request = archiveRequest = new AbortController();
  const message = byId('archive-message');
  message.hidden = false;
  message.textContent = '正在核對封存週報…';
  try {
    const response = await fetch('./data/archives/'+week+'.json',{
      signal:AbortSignal.any([request.signal,AbortSignal.timeout(15000)]),cache:'no-cache'
    });
    if (!response.ok) throw new Error('Archive unavailable');
    const next = await verifyArchive(await response.arrayBuffer(),item);
    if (request.signal.aborted) return;
    clearShare();
    state.days = 7;
    state.rolling = false;
    state.week = week;
    state.page = 0;
    state.detail = null;
    pinnedStart = null;
    panePositions = {};
    showArchive(next);
    render(true);
  } catch {
    if (request.signal.aborted) return;
    byId('archive').value = archive?.week ?? '';
    message.textContent = '未能驗證這份封存，已保留原畫面。請重新選取週報再試。';
  } finally {
    if (archiveRequest === request) archiveRequest = null;
  }
}

function setFilter(key, value, useArchive=true) {
  if (key === 'week' || key === 'days') {
    leaveArchive();
    state.detail = null;
    pinnedStart = null;
    state.rolling = key === 'days';
    if (state.rolling) state.week = localKey(weekStart(Date.now()));
    else state.days = 7;
  }
  if(key==='trendMode'){state.detail=null;pinnedStart=null;}
  if (key !== 'sort') panePositions = {};
  state[key] = value;
  state.page = 0;
  render();
  if(useArchive&&key==='week'&&archiveOptions().some(entry=>entry.week===state.week))selectArchive(state.week);
}
function toggle(key, value) { setFilter(key, state[key] === value ? '' : value); }
function periodOption() {
  return state.rolling || state.days !== 7 ? 'range:'+state.days : state.week;
}
function setWeeks() {
  const current = weekStart(Date.now());
  const knownWeeks = Math.min(52,Math.max(1,Math.ceil((current-isoStart(data.coverageStart))/dayMs/7)));
  const select = byId('week');
  select.replaceChildren(new Option('本週至今',localKey(current)));
  for (let i=1;i<=knownWeeks;i++) {
    const start = current-i*7*dayMs;
    select.add(new Option(i===1?'最近完整週':shortRange(start,start+7*dayMs),localKey(start)));
  }
  for (const entry of archiveOptions()) {
    if (![...select.options].some(option=>option.value===entry.week)) {
      select.add(new Option(entry.week,entry.week));
    }
  }
  if (state.rolling) state.week = localKey(current);
  else if (![...select.options].some(option=>option.value===state.week)) state.week=select.options[1].value;
  for (const days of quickRanges) select.add(new Option('近 '+days+' 天','range:'+days));
  select.value=periodOption();
  select.disabled=false;
}

function renderQuickRanges() {
  const group = byId('liquid-ranges');
  const index = state.rolling ? quickRanges.indexOf(state.days) : -1;
  const previous = Number(group.dataset.rangeIndex ?? -1);
  group.dataset.rangeIndex = String(index);
  group.toggleAttribute('data-active',index >= 0);
  if (index >= 0) group.style.setProperty('--range-index',index);
  for (const button of group.querySelectorAll('[data-range]')) {
    button.setAttribute('aria-pressed',String(index >= 0 && Number(button.dataset.range) === state.days));
  }
  if (index >= 0 && previous >= 0 && index !== previous && !reducedMotion.matches) {
    const shape = group.querySelector('.liquid-indicator > span');
    for (const animation of shape.getAnimations()) animation.cancel();
    shape.animate([{transform:'scaleX(.94)'},{transform:'scaleX(1.12)',offset:.42},{transform:'scaleX(1)'}],
      {duration:360,easing:'cubic-bezier(.2,.75,.3,1)'});
  }
}

function setWatched(names) {
  state.watched = new Set(canonicalProducts(names));
  const select = byId('product');
  select.querySelector('option[value="watched"]')?.remove();
  if (state.watched.size) select.add(new Option('我的關注', 'watched'), 1);
  byId('watch-open').textContent = state.watched.size ? '★ 關注 ' + state.watched.size : '☆ 關注產品';
}

function initWatch() {
  try {
    const saved = JSON.parse(localStorage.getItem(watchKey));
    if (Array.isArray(saved)) setWatched(saved);
  } catch { /* Browsing without storage still supports session filters. */ }
  const dialog = byId('watch-dialog');
  byId('watch-open').addEventListener('click', () => {
    const choices = products.map(name => {
      const label = el('label');
      const input = el('input');
      input.type = 'checkbox';
      input.value = name;
      input.checked = state.watched.has(name);
      label.append(input, name);
      return label;
    });
    byId('watch-list').replaceChildren(...choices);
    dialog.showModal();
  });
  byId('watch-form').addEventListener('submit', event => {
    if (event.submitter?.value !== 'save') return;
    const names = [...dialog.querySelectorAll('input:checked')].map(input => input.value);
    setWatched(names);
    try { localStorage.setItem(watchKey, JSON.stringify(names)); }
    catch { refreshMessage('error','目前只能在此頁保留關注產品。'); }
    setFilter('product', names.length ? 'watched' : '');
  });
}

function updateNumber(node, value) {
  const text = String(value);
  if (node.textContent === text) return;
  const changed = node.textContent !== '';
  node.textContent = text;
  if (changed && !reducedMotion.matches) {
    node.getAnimations().forEach(animation => animation.cancel());
    node.animate([{backgroundColor:'var(--chart-fill)'},{backgroundColor:'transparent'}],{duration:200,easing:'ease-out'});
  }
}

function switchPane(next, jump = false) {
  const workspace = byId('workspace');
  const previous = workspace.dataset.pane;
  const mobile = byId('pane-switch').getClientRects().length > 0;
  if (mobile && previous !== next) panePositions[previous] = window.scrollY;
  workspace.dataset.pane = next;
  for (const name of ['list','charts']) {
    byId('pane-'+name).setAttribute('aria-pressed',String(name === next));
  }
  dismissTooltip();
  if (jump) {
    const target = byId(next === 'list' ? 'records-title' : 'trend-period');
    if (next === 'charts') byId('trend-panel').open = true;
    target.focus({preventScroll:true});
    byId(next === 'list' ? 'records-tools' : 'trend-panel').scrollIntoView({block:'start'});
  } else if (mobile && next !== previous) {
    const headerBottom = byId('metrics').getBoundingClientRect().bottom + window.scrollY;
    window.scrollTo(0, panePositions[next] ?? Math.min(window.scrollY,headerBottom));
  }
}

function renderDetailScope() {
  const query = state.query.trim();
  const {matching, complete} = view;
  const total = displayCount(matching.length,complete);
  updateNumber(byId('detail-total'),total);
  const hasBase = view.allCount !== view.selected.length;
  const hasDetail = matching.length !== view.selected.length;
  byId('grade-scope').parentElement.hidden = !hasBase;
  byId('detail-total').parentElement.hidden = !hasDetail;
  byId('scope-flow').classList.toggle('single-count',!hasBase && !hasDetail);
  const mainLabel = state.severity === 'Informational' ? 'Info' : state.severity;
  byId('match-label').textContent = mainLabel ? '符合 '+mainLabel :
    state.product || state.change ? '篩選後公告' : '公告總數';
  byId('detail-label').textContent = query ? '搜尋結果' : '指定日期';
  byId('detail-limits').hidden = !state.detail;
  if (state.detail) {
    byId('remove-date').textContent = detailLabel(state.detail) + ' ×';
    byId('remove-date').setAttribute('aria-label','移除明細期間 ' + detailLabel(state.detail));
  }
  const noResults = !matching.length;
  byId('jump').toggleAttribute('data-clear',noResults && Boolean(query || state.detail));
  byId('jump').textContent = noResults && query ? '清除明細搜尋' :
    noResults && state.detail ? '移除日期限制' : '查看明細 ↓';
  byId('unique-cves').textContent = (complete?'':'已核對 ') + uniqueCves(matching)+' 個 CVE';
  byId('record-count').hidden=!query&&!state.detail;
  byId('watch-summary').hidden = !state.watched.size;
  byId('record-count').textContent = query||state.detail?'找到 '+total+' / '+displayCount(view.selected.length,complete)+' 則':total+' 則公告';
}

function clearDetailLimit() {
  if (state.query.trim()) {
    byId('search').value = '';
    setFilter('query','');
    switchPane('list');
    byId('search').focus();
  } else {
    if (state.detail) setFilter('detail',null);
    else resetFilters();
    switchPane('list',true);
  }
}

function detailLabel(bin) {
  return dailyTrend(state.days) ? dateFmt.format(bin.start) : shortRange(bin.start, bin.end);
}

function searchCount(bin) {
  return view.searchMatches ? ' · 搜尋相符 ' + displayCount(bin.hits,bin.known) + ' 則' : '';
}

function updateTrendSearch() {
  const query = state.query.trim();
  const caption = byId('trend-search');
  caption.hidden = !query;
  caption.textContent = query ? '折線顯示總數，圓點標出符合「'+query+'」的時段。' : '';
  const picker = byId('trend-period');
  const targets = byId('plot').querySelectorAll('.hit');
  const dots = byId('plot').querySelectorAll('.search-dot');
  bins.forEach((bin,i)=>{
    const count = bin.known ? bin.n+' 則' : bin.n ? bin.n+' 則已核對' : '資料待核對';
    const label = detailLabel(bin)+' · '+count+searchCount(bin);
    targets[i].setAttribute('aria-label',label);
    dots[i].setAttribute('visibility',query && bin.hits ? 'visible' : 'hidden');
    if (picker.options[i+1]) picker.options[i+1].text = label;
  });
  pinBin(bins.findIndex(b=>b.start === pinnedStart));
}

function pinBin(index) {
  const b = bins[index];
  pinnedStart = b?.start ?? null;
  byId('trend-period').value = b ? String(index) : '';
  const drill = byId('drill');
  drill.disabled = !b?.n;
  drill.textContent = b?.n && view.searchMatches ? '保留搜尋，查看明細' : '查看明細';
  const all = byId('drill-all');
  all.hidden = !b?.n || !view.searchMatches;
  if (!all.hidden) all.textContent = '清除搜尋，查看該'+(dailyTrend(state.days)?'日':'週')+'全部 '+b.n+' 則';
  byId('trend-note').textContent = b
    ? detailLabel(b)+' · 共 '+displayCount(b.n,b.known)+' 則'+searchCount(b)+'。首次發布 '+
      displayCount(b.first,b.known)+'　修訂 '+displayCount(b.revised,b.known)+
      (!b.known ? ' · 資料待核對' : b.n ? '' : ' · 無公告')
    : '點選圖表或選擇日期，查看首次發布與修訂筆數。';
  byId('plot').querySelectorAll('.hit').forEach((hit,i)=>{
    hit.setAttribute('aria-pressed',String(i===index));
  });
}

function initNavigation() {
  byId('pane-list').addEventListener('click',()=>switchPane('list'));
  byId('pane-charts').addEventListener('click',()=>switchPane('charts'));
  byId('jump').addEventListener('click',()=>{
    if (!view.matching.length && (state.query.trim() || state.detail)) clearDetailLimit();
    else switchPane('list', true);
  });
  byId('remove-date').addEventListener('click',()=>{
    setFilter('detail',null);
    switchPane('list',true);
  });
  byId('back-trend').addEventListener('click',()=>switchPane('charts',true));
  byId('trend-period').addEventListener('change',event=>pinBin(event.target.selectedIndex - 1));
  function drillIntoPeriod(clearSearch) {
    const bin = bins.find(b=>b.start === pinnedStart);
    if (!bin?.n) return;
    if (clearSearch) state.query = byId('search').value = '';
    setFilter('detail',{start:bin.start,end:bin.end});
    switchPane('list',true);
  }
  byId('drill').addEventListener('click',()=>drillIntoPeriod(false));
  byId('drill-all').addEventListener('click',()=>drillIntoPeriod(true));
}

function init() {
  initPresets();
  byId('device-delta-open').addEventListener('click',async()=>{try{(await import('./devices.js')).openDeviceChecker(data ?? activeData(),{batch:true});}catch{refreshMessage('error','設備異動暫時無法開啟。');}});
  byId('device-open').addEventListener('click',async()=>{
    try { (await import('./devices.js')).openDeviceChecker(data ?? activeData()); }
    catch { refreshMessage('error','設備版本查核暫時無法開啟。'); }
  });
  byId('trend-mode').addEventListener('change',event=>setFilter('trendMode',event.target.value));
  byId('worklist-open').addEventListener('click',async()=>{
    try { (await import('./worklist.js')).openWorklist(view.matching,periodLabel()); }
    catch { refreshMessage('error','工作清單暫時無法開啟。'); }
  });
  byId('health-open').addEventListener('click',async()=>{
    try {
      await checkWorkflowStatus();
      (await import('./worklist.js')).openHealth(shared,workflowRuns);
    } catch { refreshMessage('error','更新紀錄暫時無法開啟。'); }
  });
  byId('watch-summary').addEventListener('click',()=>{
    if (archive || edition) { setFilter('product','watched'); return; }
    if (!state.rolling) state.days=7;
    setFilter('product','watched');
  });
  byId('archive').addEventListener('change',event=>selectArchive(event.target.value));
  byId('latest-week').addEventListener('click',()=>{
    setFilter('week',state.week,false);
    byId('week').focus();
  });
  setWeeks();
  byId('week').addEventListener('change',e=>{const value=e.target.value;if(value.startsWith('range:'))setFilter('days',Number(value.slice(6)));else setFilter('week',value);});
  for (const p of products) {
    byId('product').add(new Option(p,p));
    const button=el('button','product'), amount=el('strong',null,'0'), track=el('span','track'), bar=el('i');
    track.append(bar);button.append(el('span',null,p),amount,track);
    connectChoice(button,()=>toggle('product',p));
    nodes.products.set(p,{button,amount,bar});byId('products').append(button);
  }
  const ring = svg('svg',{viewBox:'0 0 118 118',class:'ring',role:'img','aria-label':'各 Impact 公告數分布'});
  ring.append(svg('circle',{cx:59,cy:59,r:43,stroke:'var(--ring-track)'}));
  const center=svg('text',{x:59,y:60});
  const legend=el('ul','legend');
  for (const name of severities) {
    byId('severity').add(new Option(name,name));
    const button=el('button','metric'), kpi=el('strong',null,'0'), delta=el('small');
    button.dataset.impact=name.toLowerCase();
    const label=el('span','metric-label');label.append(swatch(name),document.createTextNode(name));
    if (name === 'Informational') {
      label.lastChild.replaceWith(el('span','long-name',name), el('span','short-name','Info'));
    }
    button.append(label,kpi,delta);connectChoice(button,()=>toggle('severity',name));
    byId('metrics').append(button);nodes.metrics.set(name,{button,kpi,delta});
    const arc=svg('circle',{cx:59,cy:59,r:43,pathLength:100,stroke:ink(name),'stroke-dasharray':'0 100',transform:'rotate(-90 59 59)'});
    ring.append(arc);
    const li=el('li'), key=el('button','legend-button'), amount=el('strong',null,'0');
    connectChoice(key,()=>toggle('severity',name));key.append(swatch(name),el('span',null,name),amount);li.append(key);legend.append(li);
    nodes.ring.set(name,{arc,key,amount});
  }
  ring.append(center);nodes.center=center;byId('mix').append(ring,legend);
  byId('severity').addEventListener('change',e=>setFilter('severity',e.target.value));
  byId('product').addEventListener('change',e=>setFilter('product',e.target.value));
  initWatch();
  for (const name of ['sort', 'change']) {
    byId(name).addEventListener('change', event => setFilter(name, event.target.value));
  }
  byId('search').addEventListener('input', event => {
    state.query = event.target.value;
    state.page = 0;
    view = summarize(activeData(), state, edition?.now ?? Date.now());
    bins = trendBins(activeData(),view,state.days);
    updateTrendSearch();
    renderRecords();
  });
  for (const [id, other, offset] of [['previous', 'next', -1], ['next', 'previous', 1]]) {
    const control = byId(id);
    control.addEventListener('click', () => {
      const hadFocus = document.activeElement === control;
      state.page += offset;
      renderRecords({pageOnly:true});
      if (hadFocus && control.disabled) byId(other).focus({preventScroll:true});
    });
  }
  const ranges = [...byId('liquid-ranges').querySelectorAll('[data-range]')];
  ranges.forEach((button,index) => {
    button.addEventListener('click', () => {
      if (!state.rolling || state.days !== Number(button.dataset.range) || edition) setFilter('days',Number(button.dataset.range));
    });
    button.addEventListener('keydown',event=>{
      const next = {ArrowLeft:Math.max(0,index-1),ArrowRight:Math.min(ranges.length-1,index+1),Home:0,End:ranges.length-1}[event.key];
      if (next === undefined) return;
      event.preventDefault();
      ranges[next].focus({preventScroll:true});
      ranges[next].click();
    });
  });
  // Keep keyboard navigation in the same order as the visible controls.
  const filterToggle = byId('filter-toggle');
  let mobileLayout;
  const arrangeControls = () => {
    const narrow = matchMedia('(max-width:900px)').matches;
    if (narrow === mobileLayout) return;
    mobileLayout = narrow;
    const reset = byId('reset');
    const extra = byId('more-filters');
    extra.inert = narrow&&filterToggle.getAttribute('aria-expanded')!=='true';
    const input = byId('search');
    input.placeholder = narrow ? '搜尋產品、CVE…' : '搜尋標題、公告 ID、產品或 CVE';
    const localNote = byId('local-note');
    if (narrow) {
      extra.before(reset);
      byId('top-actions').append(localNote);
    } else {
      extra.after(reset);
      byId('refresh-action').prepend(localNote);
    }
  };
  arrangeControls();
  new ResizeObserver(arrangeControls).observe(filterToggle);
  filterToggle.addEventListener('click', () => {
    const expanded = filterToggle.getAttribute('aria-expanded') !== 'true';
    filterToggle.setAttribute('aria-expanded', String(expanded));
    byId('more-filters').inert = !expanded;
    filterToggle.textContent = expanded ? '收合篩選' : '篩選與排序';
  });
  byId('select-page').addEventListener('change', event => {
    for (const row of pageRows) {
      const key = row.id.toLowerCase();
      if (!event.target.checked) reportSelection.delete(key);
      else if (!reportSelection.has(key)) reportSelection.set(key, {from:view.from, until:view.until});
    }
    for (const check of byId('records').querySelectorAll('input')) check.checked = event.target.checked;
    renderReportSelection();
  });
  byId('reset').addEventListener('click', resetFilters);
  byId('show-products').addEventListener('click', () => {
    showAllProducts = !showAllProducts;
    renderProducts();
  });
  initNavigation();
  byId('show-changes').addEventListener('click', renderChanges);
  byId('changes-review').addEventListener('click',()=>{
    byId('changes-dialog').close();
    showSelection();
  });
  byId('trend-panel').addEventListener('toggle', event => {
    if (!event.target.open) {
      dismissTooltip();
      cancelAnimationFrame(trendFrame);
    } else {
      trendValues = null;
      trendWidth = 0;
      plotTrend();
    }
  });
  for (const [panel, selector] of [['product-panel','.track i'], ['mix-panel','.ring circle[pathLength]']]) {
    byId(panel).addEventListener('toggle', event => {
      if (!event.target.open || reducedMotion.matches) return;
      const start = panel === 'mix-panel' ? {strokeDasharray:'0 100'} : {transform:'scaleX(0)'};
      const visible = [...event.target.querySelectorAll(selector)].filter(node => !node.closest('[hidden]'));
      visible.forEach((node, index) => {
        node.getAnimations().forEach(animation => animation.cancel());
        node.animate([start, {}], {duration:500, delay:index * 32, easing:'ease-out', fill:'backwards'});
      });
    });
  }
  window.addEventListener('scroll', () => dismissTooltip(), {passive:true});
  document.addEventListener('keydown', event => { if (event.key === 'Escape') dismissTooltip(); });
  new ResizeObserver(([entry]) => {
    if (!hasRendered || !entry.contentRect.width || Math.abs(entry.contentRect.width - trendWidth) < 2) return;
    plotTrend(true,entry.contentRect.width);
  }).observe(byId('plot'));
}

function initPresets(){
  const key='psirt-filter-presets-v1',select=byId('preset-select'),name=byId('preset-name'),status=byId('preset-status');
  let presets=[];
  try{const stored=JSON.parse(localStorage.getItem(key));if(Array.isArray(stored))presets=stored.filter(x=>typeof x?.name==='string'&&x.name.length<=40&&x.filters&&typeof x.filters==='object').slice(0,20);}catch{}
  const redraw=chosen=>{select.replaceChildren(new Option('選擇條件',''),...presets.map((p,i)=>new Option(p.name,String(i))));select.value=chosen??'';};
  const persist=()=>{try{localStorage.setItem(key,JSON.stringify(presets));return true;}catch{return false;}};
  redraw();
  byId('preset-save').onclick=()=>{
    const label=name.value.trim();
    if(!label){status.textContent='請輸入條件名稱。';return;}
    if(state.product==='group'){status.textContent='請先選取個人產品或全部產品。';return;}
    const existing=presets.findIndex(p=>p.name===label);
    if(existing<0&&presets.length>=20){status.textContent='最多儲存 20 組常用篩選。';return;}
    const filters=Object.fromEntries(['week','days','rolling','product','severity','change','query','sort','trendMode'].map(k=>[k,state[k]]));
    const index=existing<0?presets.length:existing;presets[index]={name:label,filters};redraw(String(index));
    status.textContent=persist()?'已儲存目前條件。':'本次頁面已儲存，瀏覽器無法永久保存。';
  };
  byId('preset-apply').onclick=()=>{
    const item=select.value!==''?presets[Number(select.value)]:null;
    if(!item){status.textContent='請選擇已儲存條件。';return;}
    const f=item.filters,rolling=f.rolling===true;
    if(!quickRanges.includes(f.days)||(!rolling&&f.days!==7)||!['priority','risk','updated'].includes(f.sort)||!['first','latest'].includes(f.trendMode)||typeof f.query!=='string'||f.query.length>250||
      !['product','severity','change'].every(k=>[...byId(k).options].some(o=>o.value===f[k]))||(!rolling&&![...byId('week').options].some(o=>o.value===f.week))){status.textContent='其中部分條件已不可用，請重新儲存。';return;}
    leaveArchive();Object.assign(state,{days:f.days,rolling,week:rolling?localKey(weekStart(Date.now())):f.week,product:f.product,severity:f.severity,change:f.change,query:f.query,sort:f.sort,trendMode:f.trendMode,detail:null,page:0});pinnedStart=null;panePositions={};byId('search').value=state.query;render();
    if(!rolling&&archiveOptions().some(e=>e.week===state.week))selectArchive(state.week);
    status.textContent='已套用 '+item.name+'。';
  };
  byId('preset-remove').onclick=()=>{if(select.value==='')return;presets.splice(Number(select.value),1);redraw();status.textContent=persist()?'已移除條件。':'本次頁面已移除。';};
}

function resetFilters() {
  leaveArchive();
  pinnedStart = null;
  panePositions = {};
  Object.assign(state, {detail:null, days:7, rolling:false, week:byId('week').options[1].value, product:'', severity:'', change:'', query:'', sort:'priority',trendMode:'first', page:0});
  byId('search').value = '';
  render();
  if(archiveOptions().some(entry=>entry.week===state.week))selectArchive(state.week);
}

function renderActiveFilters() {
  const container = byId('active-filters');
  container.replaceChildren();
  for (const key of ['product','severity','change']) {
    if (!state[key]) continue;
    const label = state[key] === 'watched' ? '我的關注' : state[key] === 'group' ? '分享產品' : state[key];
    const button = el('button', 'button', label + ' ×');
    button.type = 'button';
    button.setAttribute('aria-label', '移除篩選 ' + label);
    button.addEventListener('click', () => {
      setFilter(key, '');
      byId('filter-toggle').focus();
    });
    container.append(button);
  }
}

function renderProducts() {
  const grid = byId('products');
  const focused = grid.contains(document.activeElement) ? document.activeElement : null;
  const ordered=[...view.products].sort((a,b)=>Number(a.name==='其他')-Number(b.name==='其他'));
  const max = Math.max(1,...ordered.filter((p,i)=>showAllProducts||i<5||p.name===state.product).map(p=>p.total));
  const generation = dashboardGeneration;
  ordered.forEach(({name,total,display}, index) => {
    const p = nodes.products.get(name);
    p.button.setAttribute('aria-pressed', state.product === name);
    p.button.hidden = state.product !== name && !showAllProducts && (index >= 5 || total === 0);
    if (grid.children[index] !== p.button) grid.insertBefore(p.button, grid.children[index]);
    p.amount.textContent = display;
    p.bar.style.transitionDelay = hasRendered || reducedMotion.matches ? '0ms' : index * 25 + 'ms';
    const setBar = () => {
      if (generation === dashboardGeneration) p.bar.style.transform = 'scaleX(' + total/max + ')';
    };
    if (!hasRendered && !reducedMotion.matches) requestAnimationFrame(() => requestAnimationFrame(setBar));
    else setBar();
  });
  const other = view.selected.filter(row=>row.products.includes('其他'));
  byId('other-note').hidden = !other.length;
  byId('other-note').textContent='其他 '+other.length+' 則 · '+(other.some(row=>row.impact!=='Informational')?'未映射產品可在公告詳情查看原名稱。':'一般資訊通知。');
  if (focused) (focused.hidden ? byId('show-products') : focused).focus({preventScroll:true});
  const button = byId('show-products');
  button.textContent = showAllProducts ? '收合產品清單' : '顯示全部 ' + products.length + ' 個平台';
  button.setAttribute('aria-expanded', showAllProducts);
}

function scopeName() {
  if (state.product === 'group') return state.group.join('、');
  if (state.product === 'watched') return '我的關注（' + [...state.watched].join('、') + '）';
  return state.product || '全部產品';
}

function periodLabel() {
  const { from, until, current, complete } = view;
  const time = current && complete ? ' ' + timeFmt.format(until) : '';
  return localKey(from) + ' 至 ' + localKey(until-1) + time + ' · 台灣時間';
}

function render(quiet = false) {
  const snapshot = activeData(), now = edition?.now ?? Date.now();
  view = summarize(snapshot, state, now);
  if (state.rolling && state.detail) {
    const bin = trendBins(snapshot,view,state.days).find(item=>item.start===state.detail.start);
    if (!bin || bin.end!==state.detail.end) {
      state.detail = bin ? {start:bin.start,end:bin.end} : null;
      if (!bin) pinnedStart = null;
      view = summarize(snapshot,state,now);
    }
  }
  const generation = ++dashboardGeneration;
  const {selected,complete,unknown,allCount} = view;
  for (const name of ['product','severity','change','sort']) byId(name).value = state[name];
  byId('week').value=periodOption();
  byId('trend-mode').value=state.trendMode;
  renderQuickRanges();
  renderActiveFilters();
  const total = displayCount(selected.length, complete);
  const overview = (complete ? '符合 ' : '已核對 ') + total + ' 則';
  const summary = '首次發布 ' + displayCount(view.first,complete) + '　修訂 ' + displayCount(view.revised,complete);
  byId('change-counts').textContent = summary;
  byId('comparison-note').hidden = complete && view.priorComplete;
  updateNumber(byId('total'),total);
  const label = periodLabel();
  byId('period').replaceChildren(document.createTextNode(label.split(' · ')[0]),
    el('span','wide-label',' · 台灣時間'),document.createTextNode(unknown ? ' · '+unknown+' 則評級待確認' : ''));
  byId('period').setAttribute('aria-label',byId('period').textContent);
  byId('mix-description').textContent = '目前產品與變更條件，含所有級別。';
  byId('base-label').textContent = state.product || state.change ? '條件內全級別' : '期間全級別';
  updateNumber(byId('grade-scope'),displayCount(allCount,complete));
  const message = !complete ? '所選期間尚未完整核對。未能確認的數量以「—」表示。'
    : activeData().stale ? '目前顯示上次查核的資料，可按「立即更新」重試。' : '';
  byId('warning').textContent = message;
  byId('warning').hidden = !message;
  const classified = view.impact.reduce((sum,item) => sum + item.total,0);
  let rotation = 0;
  view.impact.forEach(({name,total:n,display,delta},i) => {
    const m = nodes.metrics.get(name), r = nodes.ring.get(name);
    const displayed = display === '—' ? null : n;
    m.button.setAttribute('aria-pressed',state.severity===name);
    m.button.setAttribute('aria-label',name+' '+(displayed===null?'未確認':display+' 則')+'，'+delta+'，篩選公告');
    const short = delta === '與前期持平' ? '持平' : delta === '前期資料待核對' ? '待核對' : delta.replace('較前期 ', '');
    m.delta.hidden = !complete || !view.priorComplete || delta==='與前期持平';
    m.delta.replaceChildren(el('span','long-name',delta),el('span','short-name',short));
    countTo(m.kpi,displayed,!hasRendered);
    const share=classified?n/classified*100:0;
    r.arc.style.strokeDashoffset=String(-rotation);
    r.arc.style.transitionDelay=hasRendered||reducedMotion.matches?'0ms':String(i*55)+'ms';
    if(!hasRendered&&!reducedMotion.matches) requestAnimationFrame(()=>requestAnimationFrame(()=>{if(generation===dashboardGeneration)r.arc.style.strokeDasharray=share+' '+(100-share);}));
    else r.arc.style.strokeDasharray=share+' '+(100-share);
    rotation+=share;
    r.key.setAttribute('aria-pressed',state.severity===name);
    r.amount.textContent=classified?Math.round(share)+'%':'—';
    r.key.setAttribute('aria-label',name+' '+(classified?r.amount.textContent+'，':'')+(displayed===null?'未確認':n+' 則'));
  });
  nodes.center.textContent = displayCount(classified,complete);
  if (classified < allCount) byId('mix-description').textContent += '另有 ' + (allCount - classified) + ' 則評級待核對。';
  renderProducts();
  plotTrend();
  renderRecords();
  if (!quiet) byId('announce').textContent = overview;
  hasRendered = true;
}
function plotTrend(resizing = false, measuredWidth) {
  const step=dailyTrend(state.days)?1:7;
  byId('trend-unit').textContent=(step===1?'每日':'每週')+'公告數 · '+(state.severity || '全級別');
  bins = trendBins(activeData(),view,state.days);
  const generation=++plotGeneration;
  cancelAnimationFrame(trendFrame);
  trendFrame = 0;
  const plot=byId('plot');
  // ResizeObserver supplies fresh dimensions. Avoid forcing layout on each filter change.
  trendWidth = Math.max(260, measuredWidth || trendWidth || plot.clientWidth || 600);
  const compact=trendWidth<460;
  const L=31,R=trendWidth-20,T=16,B=compact?146:184;
  const frame=svg('svg',{viewBox:'0 0 '+trendWidth+' '+(B+25),role:'group','aria-label':'公告發布與更新趨勢，可用方向鍵查看各點'});
  const high=Math.max(4,Math.ceil(Math.max(...bins.map(b=>b.n))/4)*4);
  const x=i=>bins.length===1?(L+R)/2:L+(R-L)*i/(bins.length-1);
  const y=n=>B-(B-T)*n/high;
  for(let tick=0;tick<=4;tick++){
    const yy=y(high*tick/4);
    frame.append(svg('line',{x1:L,y1:yy,x2:R,y2:yy,class:'grid'}));
    const label=svg('text',{x:L-9,y:yy+4,'text-anchor':'end',class:'axes'});label.textContent=String(high*tick/4);frame.append(label);
  }
  const gradient=svg('linearGradient',{id:'chart-fill',x1:'0%',y1:'0%',x2:'0%',y2:'100%'});
  gradient.append(svg('stop',{offset:'0%','stop-color':'var(--chart-fill)','stop-opacity':'.85'}),svg('stop',{offset:'100%','stop-color':'var(--chart-fill)','stop-opacity':'.08'}));
  const defs=svg('defs'), clip=svg('clipPath',{id:'trend-clip'}), rect=svg('rect',{x:L-6,y:0,width:R-L+12,height:B+6});
  clip.append(rect);defs.append(gradient,clip);frame.append(defs);
  const marks=svg('g',{'clip-path':'url(#trend-clip)'}), area=svg('path',{fill:'url(#chart-fill)'}), line=svg('path',{class:'trend-line'});
  marks.append(area,line);frame.append(marks);
  const vx=svg('line',{class:'guide'}), hy=svg('line',{class:'guide'}), marker=svg('circle',{class:'point',r:5});
  const guides=svg('g',{visibility:'hidden','aria-hidden':'true'});guides.append(vx,hy,marker);frame.append(guides);
  const tip=byId('tooltip');tip.hidden=true;
  const hide=()=>{guides.setAttribute('visibility','hidden');marker.removeAttribute('visibility');tip.hidden=true;};
  function show(i,event,hit){
    if (trendFrame) {
      cancelAnimationFrame(trendFrame);
      trendFrame = 0;
      rect.setAttribute('width', R-L+12);
      draw(target);
      trendValues = target;
    }
    const b=bins[i], xx=x(i), yy=y(b.n), bounds=hit.getBoundingClientRect();
    for(const [node,attrs] of [[vx,{x1:xx,x2:xx,y1:T,y2:B}],[hy,{x1:L,x2:R,y1:yy,y2:yy}],[marker,{cx:xx,cy:yy}]])Object.entries(attrs).forEach(([k,v])=>node.setAttribute(k,v));
    guides.setAttribute('visibility','visible');marker.setAttribute('visibility',b.known||b.n?'visible':'hidden');
    tip.textContent=(step===1?dateFmt.format(b.start):shortRange(b.start,b.end))+' · '+(b.known?b.n+' 則':b.n?b.n+' 則已核對':'資料待核對');
    tip.textContent += searchCount(b);
    tip.hidden=false;
    const left=event?.clientX??(bounds.left+bounds.width/2), top=event?.clientY??bounds.top+20;
    tip.style.left=Math.max(8,Math.min(innerWidth-tip.offsetWidth-8,left+13))+'px';
    tip.style.top=Math.max(8,Math.min(innerHeight-tip.offsetHeight-8,top+12))+'px';
  }
  dismissTooltip = hide;
  const previousFocus=plot.contains(document.activeElement)?Number(document.activeElement.getAttribute('data-point')):null;
  const hits=[], searchDots=[];
  const stride=Math.max(1,Math.ceil(bins.length/(compact?7:10)));
  const activate=i=>{
    for(const [index,hit] of hits.entries())hit.setAttribute('tabindex',index===i?0:-1);
    hits[i]?.focus({preventScroll:true});
  };
  const choose = i => {
    hide();
    pinBin(i);
  };
  bins.forEach((b,i)=>{
    if(i===bins.length-1||i%stride===0&&(stride===1||i<bins.length-2)){
      const label=svg('text',{x:x(i),y:B+18,'text-anchor':'middle',class:'axes'});
      label.textContent=dateFmt.format(b.start);frame.append(label);
    }
    const spacing=(R-L)/Math.max(bins.length-1,1);
    const left=Math.max(1,x(i)-spacing/2), right=Math.min(trendWidth-1,x(i)+spacing/2);
    const dot=svg('circle',{class:'search-dot',cx:x(i),cy:y(b.n),r:4.5,'aria-hidden':'true',visibility:'hidden'});
    searchDots.push(dot);
    marks.append(dot);
    const hit=svg('rect',{x:left,y:T,width:right-left,height:B-T+2,class:'hit','data-point':i,tabindex:i===0?0:-1,role:'button'});
    hit.addEventListener('pointermove',event=>show(i,event,hit));
    hit.addEventListener('pointerleave',()=>{if(document.activeElement!==hit)hide();});
    hit.addEventListener('focus',()=>show(i,null,hit));
    hit.addEventListener('blur',hide);
    hit.addEventListener('click',()=>choose(i));
    hit.addEventListener('keydown',event=>{
      let next=i;
      if(event.key==='ArrowLeft')next=Math.max(0,i-1);
      else if(event.key==='ArrowRight')next=Math.min(bins.length-1,i+1);
      else if(event.key==='Home')next=0;
      else if(event.key==='End')next=bins.length-1;
      else if(event.key==='Escape'){hide();return;}
      else if(event.key==='Enter'||event.key===' '){event.preventDefault();choose(i);return;}
      else return;
      event.preventDefault();activate(next);
    });
    hits.push(hit);frame.append(hit);
  });
  function draw(vals) {
    let stroke='', wash='', start=-1;
    for(let i=0;i<=bins.length;i++){
      const visible=i<bins.length&&(bins[i].known||bins[i].n>0);
      if(visible){const point=x(i)+' '+y(vals[i]);stroke+=(start<0?'M':' L')+point;if(start<0){start=i;wash+=' M'+x(i)+' '+B+' L'+point;}else wash+=' L'+point;}
      else if(start>=0){if(i-1===start)stroke+=' l0.1 0';wash+=' L'+x(i-1)+' '+B+' Z';start=-1;}
    }
    line.setAttribute('d',stroke);area.setAttribute('d',wash);
    searchDots.forEach((dot,i)=>dot.setAttribute('cy',y(vals[i])));
  }
  const target=bins.map(b=>b.n);
  const hadTrend=Boolean(trendValues?.length);
  const old=hadTrend ? target.map((_,i)=>{
    const pos=i*(trendValues.length-1)/Math.max(1,target.length-1), a=Math.floor(pos), b=Math.ceil(pos);
    return (trendValues[a]+(trendValues[b]-trendValues[a])*(pos-a))*high/trendMax;
  }) : target;
  trendMax=high;
  plot.replaceChildren(frame);
  if (!resizing || !byId('trend-period').options.length) {
    const options = bins.map((b,i)=>new Option('',String(i)));
    byId('trend-period').replaceChildren(new Option(step===1?'選擇日期':'選擇週次',''),...options);
  }
  updateTrendSearch();
  trendValues=target;
  if(previousFocus!==null)activate(Math.min(hits.length-1,Math.max(0,previousFocus)));
  if(previousFocus===null&&byId('trend-panel').open&&!resizing&&!reducedMotion.matches&&(!hadTrend||old.some((n,i)=>n!==target[i]))){
    if(!hadTrend)rect.setAttribute('width',0);
    draw(old);trendValues=old;
    let begin;
    function animate(now){
      if(generation!==plotGeneration)return;
      begin??=now;const t=Math.min(1,(now-begin)/(hadTrend?220:680)), eased=1-(1-t)**3;
      if(!hadTrend)rect.setAttribute('width',(R-L+12)*eased);
      trendValues=target.map((n,i)=>old[i]+(n-old[i])*eased);draw(trendValues);
      trendFrame=t<1 ? requestAnimationFrame(animate) : 0;
    }
    trendFrame=requestAnimationFrame(animate);
  } else draw(target);
}
function recordDate(label, value) {
  const time = el('time', null, label + ' ' + stampFmt.format(Date.parse(value)));
  time.dateTime = value;
  return time;
}
function selectionRows() {
  const matches = new Set(view.matching.map(row => row.id.toLowerCase()));
  const rows = [];
  for (const row of activeData().rows) {
    const key = row.id.toLowerCase();
    const period = reportSelection.get(key);
    if (!period) continue;
    const [item] = inPeriod([row], period.from, period.until);
    const reason = item ? item.change : '公告已再修訂';
    const selection = localKey(period.from) + ' 至 ' + localKey(period.until-1) + ' · ' + reason;
    rows.push({ ...row, selection, visible:matches.has(key), activity:item?.activity ?? Date.parse(row.modified) });
  }
  return sortedRecords(rows,state.sort);
}

function renderReportSelection() {
  const count = reportSelection.size;
  const {page:selectedHere, other, outside} = selectionCounts(reportSelection, pageRows, view.matching);
  const all = byId('select-page');
  all.disabled = !pageRows.length;
  all.checked = pageRows.length > 0 && selectedHere === pageRows.length;
  all.indeterminate = selectedHere > 0 && !all.checked;
  const label = '已選 ' + count + ' 則';
  const scope = '本頁 ' + selectedHere + ' · 其他頁 ' + other + ' · 條件外 ' + outside;
  byId('report-selection').textContent = label + '　' + scope;
  byId('changes-review').textContent = '檢視已選（' + count + '）';
  byId('changes-review').disabled = !count;
  byId('pane-context').textContent = count?'已選 '+count+' 則':'';
  byId('selection-bar').hidden = !count;
  document.body.classList.toggle('has-selection', count > 0);
}

function renderSelectionDialog() {
  const items = selectionRows();
  const visible = items.filter(row => row.visible).length;
  byId('selection-note').textContent = byId('report-selection').textContent + '。符合目前條件及搜尋共 ' + visible + ' 則。';
  byId('export-visible').disabled = !visible;
  byId('selection-list').replaceChildren(...items.map(row => {
    const line = el('div','choice-line');
    const title = el('div',null,row.title);
    const scope = !row.visible ? '條件外' : pageRows.some(item=>item.id===row.id) ? '本頁' : '其他頁';
    title.append(el('p','caption',scope + ' · ' + row.selection));
    const remove = el('button','button link-button','移除');
    remove.type = 'button';
    remove.addEventListener('click', () => {
      reportSelection.delete(row.id.toLowerCase());
      renderRecords();
      if (!reportSelection.size) byId('selection-dialog').close();
      else {
        renderSelectionDialog();
        byId('selection-close').focus();
      }
    });
    line.append(title,remove);
    return line;
  }));
}

function showSelection() {
  renderSelectionDialog();
  byId('selection-dialog').showModal();
}

function exportSelection(onlyVisible) {
  const items = selectionRows().filter(item => !onlyVisible || item.visible);
  if (!items.length) return;
  byId('selection-dialog').close();
  const source = (archive ? archiveLabel() : data===local ? '本機查核' : '共用查核')+' · '+stampFmt.format(Date.parse(activeData().checkedAt));
  withReports(reports => reports.openSelectedReport(items,source));
}

function createRecord(row, changedWeek = null) {
  const card = el('article','advisory');
  const content = el('div');
  const meta = el('div','record-meta');
  const tag = el('span','tag');
  tag.append(swatch(row.impact), row.impact || '評級待核對');
  meta.append(tag, recordDate(row.change, row.change === '首次發布' ? row.published : new Date(row.activity??Date.parse(row.modified)).toISOString()));
  if (row.productEvidence === 'Cisco 公告標題' && row.impact !== 'Informational') {
    meta.append(el('span','pending-label','依標題分類 · 待查核'));
  } else if (row.productEvidence === '產品待複核') meta.append(el('span','pending-label',row.productEvidence));
  const title = row.title;
  const detail = el('details','record-detail');
  const count = row.cves.length ? row.cves.length + ' 項 CVE' : '公告詳情';
  detail.append(el('summary',null,count));
  detail.append(el('p',null,row.id));
  if (row.cves.length) detail.append(el('p', null, row.cves.join('、')));
  detail.append(recordDate('首次發布',row.published), recordDate('最後更新',row.modified));
  const history=el('details','revision-detail');history.append(el('summary',null,'修訂歷程'));
  const events=el('div');history.append(events);history.addEventListener('toggle',()=>{if(history.open)showRevisionHistory(row,events);});detail.append(history);
  const evidence = row.impact === 'Informational' && row.products.includes('其他')
    ? '一般資訊通知，未指定產品平台' : row.productEvidence;
  detail.append(el('p',null,'分類依據 · ' + evidence));
  const risk = riskInfo(row);
  if (row.impact !== 'Informational') {
    const line = el('div','risk-evidence');
    if(risk.known)line.append(el('span','known-exploited',risk.exploitation));
    if(risk.score!==null)line.append(el('span',null,'CVSS '+risk.score.toFixed(1)));
    if(risk.evidence?.fixStatus==='available')line.append(el('span','fix-label secondary-evidence','有修正資訊'));
    if(risk.conflict.length)line.append(el('span','pending-label','分類待核對'));
    detail.append(el('p',null,[risk.exploitation,risk.score===null?'CVSS 待確認':'公告最高 CVSS '+risk.score.toFixed(1),risk.fix].join(' · ')));
    if(risk.conflict.length)detail.append(el('p',null,'來源差異 · '+risk.conflict.join('、')));
    if(risk.evidence?.sourceAdditions?.length)detail.append(el('p',null,'原廠產品補充 · '+risk.evidence.sourceAdditions.join('、')));
    for(const scope of risk.evidence?.productScopes??[])detail.append(el('p',null,scope.status==='affected'?'受影響條件 · '+scope.product:'排除條件 · '+scope.product));
    if(risk.evidence?.exploitationConflict)detail.append(el('p',null,'利用狀態來源存在差異，需核對原文。'));
    if(risk.evidence?.unmappedNames?.length)detail.append(el('p',null,'其他受影響產品 · '+risk.evidence.unmappedNames.join('、')));
    const heading=el('h3',null,title);
    content.append(meta,heading,line);
    if (risk.evidence?.checkedAt || risk.evidence?.articleCheckedAt) detail.append(el('p',null,'證據查核 · '+stampFmt.format(Date.parse(risk.evidence.articleCheckedAt ?? risk.evidence.checkedAt))));
    if (risk.evidence?.articleNote) detail.append(el('p',null,risk.evidence.articleNote));
    for(const id of risk.evidence?.relatedAdvisories??[]){const related=el('a',null,'相關公告 · '+id);related.href=advisoryUrl(id);related.target='_blank';related.rel='noopener noreferrer';const paragraph=el('p');paragraph.append(related);detail.append(paragraph);}
    if (risk.evidence?.csafProducts?.length) {
      const csaf = el('a',null,'CSAF 原始證據 ↗');
      csaf.href = row.url+'/csaf/'+row.id+'.json'; csaf.target='_blank'; csaf.rel='noopener noreferrer';
      detail.append(el('p',null,'CSAF 分類 · '+risk.evidence.csafProducts.join('、')),csaf);
    }
    if (risk.evidence?.fixedVersions?.length) detail.append(el('p',null,'CSAF 修正版本 · '+risk.evidence.fixedVersions.join('、')));
    if(risk.evidence?.articleMode)detail.append(el('p',null,'原文查核 · '+(risk.evidence.articleMode==='product-table'?'已解析產品狀態表':risk.evidence.articleMode==='explicit-prose'?'已解析原文產品說明':'已核對公告修訂')));
    for(const fix of risk.evidence?.fixPlan??[])detail.append(el('p',null,fix.product+' · '+(fix.state==='cloud-remediated'?'雲端已處理':fix.state==='date-listed'?'列有日期／待確認':'原廠版本資訊')+' · '+fix.detail));
  } else content.append(meta,el('h3',null,title));
  const info = el('div','record-products');
  const ordered=[...row.products].sort((a,b)=>Number(state.watched.has(b))-Number(state.watched.has(a)));
  const displayed=ordered.slice(0,4);
  info.append(el('span',null,displayed.join('、')+(row.products.length>4?' 等 '+row.products.length+' 類':'')),detail);
  if(row.products.length>4)detail.append(el('p',null,'全部影響產品 · '+row.products.join('、')));
  content.append(info);

  const link = el('a','source-link','查看 Cisco ↗');
  link.href = row.url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.setAttribute('aria-label','查看 Cisco 公告：' + title + '（新分頁）');
  const choice = el('label','record-check');
  const checkbox = el('input');
  const key = row.id.toLowerCase();
  checkbox.type = 'checkbox';
  checkbox.checked = reportSelection.has(key);
  checkbox.setAttribute('aria-label','勾選 ' + title);
  checkbox.addEventListener('change', () => {
    if (checkbox.checked) reportSelection.set(key, changedWeek === null ? {from:view.from,until:view.until}
      : {from:changedWeek,until:changedWeek + 7*dayMs});
    else reportSelection.delete(key);
    if (changedWeek !== null) {
      const index = pageRows.findIndex(item => item.id === row.id);
      if (index >= 0) byId('records').querySelectorAll('input')[index].checked = checkbox.checked;
    }
    renderReportSelection();
  });
  choice.append(checkbox);
  const body = el('div','record-body');
  body.append(choice,content);
  card.append(body,link);
  return card;
}

function renderRecords({pageOnly = false} = {}) {
  const sorted = view.matching;
  const pageSize = 8;
  const pages = Math.max(1,Math.ceil(sorted.length / pageSize));
  state.page = Math.max(0,Math.min(pages - 1,state.page));
  const list = byId('records');
  pageRows = sorted.slice(state.page * pageSize,(state.page + 1) * pageSize);
  list.replaceChildren(...pageRows.map(row=>createRecord(row)));
  if (!sorted.length) {
    let message = view.complete ? '所選條件沒有發布或更新的公告。' : '這段期間的資料仍待核對。';
    if (state.query.trim() && view.complete) message = '找不到符合搜尋條件的公告。';
    const empty = el('div','empty',message);
    const clearQuery = Boolean(state.query.trim());
    const reset = el('button','button link-button', clearQuery ? '清除明細搜尋' : state.detail ? '移除日期限制' : '重設篩選');
    reset.type = 'button';
    reset.addEventListener('click', clearDetailLimit);
    empty.append(reset);
    list.append(empty);
  }
  byId('records-scroll').scrollTop = 0;
  if (!pageOnly) renderDetailScope();
  byId('pager').hidden = pages <= 1;
  byId('page').textContent = '第 ' + (state.page+1) + ' / ' + pages + ' 頁';
  byId('previous').disabled = state.page === 0;
  byId('next').disabled = state.page === pages-1;
  renderReportSelection();
}

function dashboardReport({openDashboardReport}) {
  const { selected, complete, unknown } = view;
  plotTrend(true);
  const trend = byId('plot').querySelector('svg').cloneNode(true);
  trend.querySelectorAll('defs,.hit,.search-dot,g[aria-hidden],g[clip-path] > path[fill]').forEach(node => node.remove());
  trend.querySelector('g[clip-path]')?.removeAttribute('clip-path');
  trend.setAttribute('role','img');
  trend.setAttribute('aria-label','公告發布與更新趨勢');
  openDashboardReport({
    period:periodLabel(), checkedAt:stampFmt.format(Date.parse(activeData().checkedAt)),
    warning:[byId('warning').textContent, unknown ? unknown + ' 則評級待核對' : '',
      !archive && !edition && updatePending(shared,Date.now()) ? '共用週報待更新' : ''].filter(Boolean).join(' · '),
    filters:[scopeName(),state.severity || '全部級別',state.change || '全部變更'],
    detailDate:state.detail ? detailLabel(state.detail) : '', detailCount:displayCount(view.matching.length,complete),
    allCount:displayCount(view.allCount,complete), uniqueCves:uniqueCves(view.matching), query:state.query.trim(), total:displayCount(selected.length,complete)+' 則公告', rows:view.matching, trend,
    trendUnit:byId('trend-unit').textContent, products:view.products,
    impact:view.reportImpact.map(entry => ({...entry,color:ink(entry.name)})),
    source:sourceName()
  });
}

let workflowRuns = [], workflowCheckedAt = 0, checkingWorkflow = false;
async function checkWorkflowStatus() {
  if (checkingWorkflow || Date.now()-workflowCheckedAt < 5*60000) return;
  checkingWorkflow = true;
  workflowCheckedAt = Date.now();
  try {
    const response = await fetch('https://api.github.com/repos/lexusux9060/cisco-psirt-dashboard/actions/workflows/deploy.yml/runs?per_page=10',{
      credentials:'omit', cache:'no-store', signal:AbortSignal.timeout(5000)
    });
    if (!response.ok) throw new Error('Workflow status unavailable');
    const result = await response.json();
    workflowRuns = Array.isArray(result.workflow_runs) ? result.workflow_runs : [];
  } catch {
    workflowRuns = [];
  } finally {
    checkingWorkflow = false;
    renderSharedStatus();
  }
}

function renderSharedStatus() {
  const status = sharedUpdateState(shared,Date.now(),workflowRuns);
  const reconciliation=shared?.sourceChecks?.reconciliation;
  const sourceReview=Boolean(reconciliation?.missing?.length||reconciliation?.different?.length||shared?.sourceChecks?.secondary?.state==='difference');
  const label = {unavailable:'資料讀取失敗',healthy:'正常',delayed:'延遲',running:'更新中',failed:'更新失敗'}[status];
  const messages = {
    unavailable:'暫時無法讀取共用資料，可在此瀏覽器重試。',
    delayed:'共用週報待更新。備援排程將再次查核，可先在此瀏覽器查詢。',
    running:'GitHub 正在執行共用週報更新，完成後可套用最新資料。',
    failed:'最近一次 GitHub 更新失敗。備援排程將重試，可先在此瀏覽器查詢。'
  };
  const badge = byId('shared-health');
  byId('schedule-state').hidden=status==='healthy'&&!sourceReview;
  badge.textContent = status==='healthy'&&sourceReview?'來源待核對':label;
  badge.dataset.state = status==='healthy'&&sourceReview?'delayed':status;
  byId('schedule-warning').hidden = status==='healthy'&&!sourceReview;
  byId('schedule-message').textContent = status==='healthy'&&sourceReview?'來源資料存在差異，已保留公告，請查看更新紀錄。':messages[status] ?? '';
}

function showFreshness() {
  byId('shared-at').textContent = shared ? stampFmt.format(Date.parse(shared.checkedAt)) : '暫時無法讀取';
  byId('local-status').hidden = !local;
  if (local) byId('local-at').textContent = stampFmt.format(Date.parse(local.checkedAt));
  renderSharedStatus();
  checkLatestVerification();
  if (updatePending(shared,Date.now())) checkWorkflowStatus();
}

let verificationRequest=0,verificationEdition='',verificationAt=0;
async function checkLatestVerification(){
  const node=byId('verified-check'),editionId=shared?.edition;
  if(!editionId){node.hidden=true;return;}
  if(verificationEdition===editionId&&Date.now()-verificationAt<15*60000)return;
  verificationEdition=editionId;verificationAt=Date.now();node.hidden=true;
  const generation=++verificationRequest;
  try{
    const response=await fetch(CHECK_HISTORY_URL+'?check='+Date.now(),{credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(8000)});
    if(!response.ok)return;
    const [latest]=verifiedCheckHistory(await response.json(),editionId);
    if(generation!==verificationRequest||shared?.edition!==editionId||!latest||latest.checkedAt<=shared.checkedAt)return;
    node.textContent=' · 查核 '+stampFmt.format(Date.parse(latest.checkedAt))+'（無變更）';
    node.hidden=false;
  }catch{}
}

function displayReport(report) {
  const first = !data;
  data = report;
  const available = new Set(report.rows.map(row => row.id.toLowerCase()));
  const latestSelection = selections.get('');
  for (const key of latestSelection.keys()) if (!available.has(key)) latestSelection.delete(key);
  setArchives();
  if (first) init();
  else setWeeks();
  showFreshness();
  byId('filters').inert = false;
  byId('dashboard').hidden = false;
  byId('skeleton').hidden = true;
  byId('export-dashboard').disabled = false;
  byId('report-tools').disabled = false;
  render(true);
}

function readRefreshCache() {
  try {
    const saved = readSnapshot(JSON.parse(localStorage.getItem(refreshCacheKey)));
    // A fast client clock must not pin a stale cache above future shared data.
    if (Date.parse(saved.checkedAt) <= Date.now() + 5 * 60000) return saved;
  } catch {}
  return null;
}
async function loadSnapshot() {
  const response=await fetch('./data/advisories.json',{cache:'no-cache',signal:AbortSignal.timeout(15000)});
  if (!response.ok) throw new Error('Report snapshot unavailable');
  const report=await response.json();
  return {...readSnapshot(report),stale:Date.now()-Date.parse(report.checkedAt)>8*dayMs};
}
function refreshMessage(state, message, canShowWeek = false) {
  const result=byId('refresh-result');
  byId('show-changes').hidden=true;
  result.hidden=false;
  result.dataset.state=state;
  byId('show-current').hidden=!canShowWeek;
  byId('refresh-message').textContent=message;
}
function renderChanges() {
  const rows = changes.map(({row,prior,moved})=>{
    const latest = Date.parse(row.modified);
    const item = createRecord({...row,change:prior?'修訂':'新增收錄'},weekStart(latest));
    const context = el('p','caption',prior
      ? '最後更新 ' + localKey(Date.parse(prior.modified)) + ' → ' + localKey(latest) + (moved?' · 已移出原統計期間':'')
      : '首次發布 ' + localKey(Date.parse(row.published)));
    item.querySelector('h3').after(context);
    return item;
  });
  byId('changes-list').replaceChildren(...rows);
  byId('changes-dialog').showModal();
}

function showChanges(previous, period) {
  changes = refreshChanges(previous,data.rows,period);
  byId('show-changes').hidden = !changes.length;
  if (!changes.length) return;
  const added = changes.filter(item => !item.prior).length;
  const moved = changes.filter(item => item.moved).length;
  byId('changes-note').textContent = (data===local ? '本機查核 ' : '共用查核 ') + stampFmt.format(Date.parse(data.checkedAt)) +
    ' · 新增收錄 ' + added + ' 則，修訂 ' + (changes.length-added) + ' 則。含全部週次及產品。' +
    (moved ? '其中 ' + moved + ' 則因再次修訂移出 ' + shortRange(period.from,period.until) + '。' : '');
}

let pendingUpdate, checking = false, lastCheck = 0;
function notice(message, next = null) {
  pendingUpdate = next;
  byId('resume-update').hidden = true;
  byId('update-text').textContent = message;
  byId('update-notice').hidden = !message;
  byId('apply-update').textContent = next ? '套用更新' : '重新檢查';
}

// Only poll the small public listing. Never contact Cisco or swap a working view in the background.
async function checkShared(force = false) {
  if (edition || document.hidden || refreshing || checking || (!force && Date.now()-lastCheck < 60000)) return;
  checking = true;
  lastCheck = Date.now();
  try {
    const next = await loadSnapshot();
    if (refreshing) return;
    if (!newerSnapshot(next,shared)) {
      showFreshness();
      if (!pendingUpdate) notice('');
      return;
    }
    if (data && !newerSnapshot(next,data)) {
      shared = next;
      showFreshness();
      setArchives();
      notice('');
      return;
    }
    if (!pendingUpdate || newerSnapshot(next,pendingUpdate)) {
      shared = next;
      showFreshness();
      setArchives();
      notice('共用資料已更新至 ' + stampFmt.format(Date.parse(next.checkedAt)) + '。套用後保留篩選與勾選。',next);
    }
  } catch {
    if (!pendingUpdate && !refreshing) notice('無法檢查共用資料。已保留目前畫面。');
  } finally {
    checking = false;
  }
}

function applyUpdate() {
  if (refreshing) return;
  if (!pendingUpdate) {
    notice('');
    checkShared(true);
    return;
  }
  const next = pendingUpdate;
  notice('');
  if (data && !newerSnapshot(next,data)) return;
  shared = next;
  local = null;
  const existing = archive;
  const previous = data;
  const prior = view;
  archiveRequest?.abort();
  byId('archive-message').hidden = true;
  extendDetail(next);
  displayReport(next);
  if (existing) showArchive(existing);
  else {
    refreshMessage('success','已套用最新共用資料。');
    if (previous) showChanges(new Map(previous.rows.map(row=>[row.id.toLowerCase(),row])),prior);
  }
}

function setArchives() {
  const select = byId('archive');
  const items = archiveOptions();
  select.replaceChildren(new Option(archive ? '返回最新資料' : '歷史週報',''));
  for (const item of items) {
    const from = isoStart(item.week);
    select.add(new Option(item.week.slice(0,4)+' · '+shortRange(from,from+7*dayMs), item.week));
  }
  select.value = archive?.week ?? '';
  select.disabled = refreshing || !items.length;
}

function extendDetail(report) {
  if (state.detail && view?.current && state.detail.end === view.until) {
    const limit = dailyTrend(state.days) ? state.detail.start + dayMs : weekStart(state.detail.start) + 7*dayMs;
    state.detail.end = Math.min(limit, Date.parse(report.coveredThrough));
  }
}

async function refreshNow() {
  const button=byId('refresh'), label=byId('refresh-label');
  if (refreshing || edition) return;
  leaveArchive();
  refreshing=true;
  byId('archive').disabled = true;
  byId('apply-update').disabled = true;
  button.setAttribute('aria-disabled','true');
  label.textContent='更新中…';
  byId('refresh-action').dataset.state='pending';
  refreshMessage('pending','正在向 Cisco 查詢公告。');
  try {
    if (!data) shared = await loadSnapshot();
    const baseline = data ?? shared;
    const priorRows = new Map(baseline.rows.map(row=>[row.id.toLowerCase(),row]));
    const listing=await fetchCiscoListing(baseline,fetch,{
      onRetry:({attempt,total,delay,error})=>{
        label.textContent='重試中…';
        refreshMessage('pending',listingErrorMessage(error)+'，'+Math.ceil(delay/1000)+' 秒後重試（第 '+attempt+' / '+total+' 次查詢）。');
      }
    });
    label.textContent='更新中…';
    const details=await fetchCiscoProductDetails(baseline,listing);
    const result=mergeCiscoListing(baseline,listing,details);
    const previousPeriod = view;
    const {enrichEvidence}=await import('./evidence.mjs');
    const enriched=await enrichEvidence(result.report,fetch,{limit:8,budgetMs:12000});
    local = readSnapshot(enriched);
    extendDetail(local);
    if (pendingUpdate && !newerSnapshot(pendingUpdate,local)) {
      shared = pendingUpdate;
      notice('');
    }
    displayReport(local);
    try { localStorage.setItem(refreshCacheKey,JSON.stringify(local)); } catch {}
    const now=Date.now(), week=weekStart(now);
    const newThisWeek=data.rows.some(row=>{
      const previous=priorRows.get(row.id.toLowerCase());
      const activity=advisoryActivityInRange(row,week,now+1);
      return activity!==null&&(!previous||activity>(advisoryActivityInRange(previous,week,now+1)??-Infinity));
    });
    const changeMessage=result.added||result.revised
      ? '新增收錄 '+result.added+' 則，修訂 '+result.revised+' 則。'
      : '沒有新增或修訂公告。';
    refreshMessage('success','已向 Cisco 查核並更新此瀏覽器。'+changeMessage,
      newThisWeek&&state.week!==byId('week').options[0].value);
    showChanges(priorRows, previousPeriod);
  } catch (error) {
    refreshMessage('error',listingErrorMessage(error)+'。'+(data?'已保留上次成功資料，請稍後再試。':'請再按一次「立即更新」。'));
  } finally {
    refreshing=false;
    byId('apply-update').disabled = false;
    if (data) setArchives();
    button.removeAttribute('aria-disabled');
    label.textContent='立即更新';
    byId('refresh-action').dataset.state='idle';
  }
}
async function start(){
  initAppearance();
  const toolsButton = byId('site-tools');
  toolsButton.addEventListener('click',()=>{
    const open = toolsButton.getAttribute('aria-expanded') === 'true';
    toolsButton.setAttribute('aria-expanded',String(!open));
    toolsButton.textContent = open ? '更多' : '收合';
  });
  byId('top-actions').addEventListener('keydown',event=>{
    if (event.key === 'Escape' && toolsButton.getAttribute('aria-expanded') === 'true') {
      toolsButton.click();
      toolsButton.focus();
    }
  });
  const button=byId('refresh');
  button.addEventListener('click',refreshNow);
  byId('report-tools').addEventListener('click',openTools);
  byId('leave-share').addEventListener('click',()=>{
    leaveArchive();
    render(true);
    byId('week').focus();
  });
  byId('export-dashboard').addEventListener('click', () => {byId('report-hub').close();withReports(dashboardReport);});
  byId('review-selection').addEventListener('click', showSelection);
  byId('export-selected').addEventListener('click', () => {
    if (selectionRows().some(item => !item.visible)) showSelection();
    else exportSelection(false);
  });
  byId('export-all').addEventListener('click', () => exportSelection(false));
  byId('export-visible').addEventListener('click', () => exportSelection(true));
  byId('clear-report-selection').addEventListener('click', () => {
    reportSelection.clear();
    byId('selection-dialog').close();
    renderRecords();
    byId('records-title').focus();
  });
  byId('show-current').addEventListener('click',()=>{
    state.days=7;
    setFilter('week',byId('week').options[0].value);
    byId('week').focus();
    byId('show-current').hidden=true;
  });
  local = readRefreshCache();
  try {
    shared = await loadSnapshot();
    lastCheck = Date.now();
    const newer = local && Date.parse(local.revisionCoveredThrough) > Date.parse(shared.revisionCoveredThrough);
    if (newer) {
      const official = new Map(shared.rows.map(row => [row.id.toLowerCase(),row]));
      local.rows = local.rows.map(row => {
        const published = official.get(row.id.toLowerCase());
        if (published?.productsVerifiedAt === row.modified) return published;
        return row;
      });
      local.stale = Date.now() - Date.parse(local.checkedAt) > 8 * dayMs;
    }
    if (!newer) local = null;
    displayReport(local ?? shared);
    if(!location.hash.startsWith('#view=')&&!state.rolling&&state.days===7&&archiveOptions().some(entry=>entry.week===state.week))await selectArchive(state.week);
  } catch {
    if (local) {
      local.stale = true;
      displayReport(local);
    } else {
      byId('skeleton').hidden = true;
      showFreshness();
      refreshMessage('error','暫時無法讀取公告。請選擇「立即更新」重試。');
    }
  } finally {
    button.disabled = false;
  }
  if (data && location.hash.startsWith('#view=')) {
    byId('main').inert = true;
    byId('dashboard').hidden = true;
    byId('skeleton').hidden = false;
    button.disabled = true;
    byId('report-tools').disabled = byId('export-dashboard').disabled = true;
    await openShare();
    byId('dashboard').hidden = false;
    byId('skeleton').hidden = true;
    byId('main').inert = false;
    button.disabled = Boolean(edition);
    byId('report-tools').disabled = byId('export-dashboard').disabled = false;
  }
  window.addEventListener('hashchange',()=>{
    if (location.hash.startsWith('#view=')) location.reload();
  });
  byId('apply-update').addEventListener('click',applyUpdate);
  byId('defer-update').addEventListener('click',()=>{
    byId('update-notice').hidden = true;
    byId('resume-update').hidden = !pendingUpdate;
    if (pendingUpdate) byId('resume-update').focus();
  });
  byId('resume-update').addEventListener('click',()=>{
    byId('resume-update').hidden = true;
    byId('update-notice').hidden = false;
    byId('apply-update').focus();
  });
  window.addEventListener('focus',()=>checkShared());
  window.addEventListener('online',()=>checkShared(true));
  setInterval(()=>checkShared(),15*60000);
  document.addEventListener('visibilitychange', () => {
    checkShared();
    if (document.hidden || !data || edition) return;
    const now = Date.now();
    showFreshness();
    if (byId('week').options[0].value !== localKey(weekStart(now))) {
      setWeeks();
      state.detail = null;
      pinnedStart = null;
      render(true);
    }
  });
}
start();
