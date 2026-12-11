import { advisoryActivityInRange, fetchCiscoListing, fetchCiscoProductDetails, mergeCiscoListing } from './cisco.js';
import { openDashboardReport, openSelectedReport } from './reports.js';

const byId = (id) => document.getElementById(id);
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const dayMs = 86400000;
const taipeiOffset = 8 * 3600000;
const severities = ['Critical','High','Medium','Low','Informational'];
const products = ['Nexus','ACI','IOS XE','Duo','Cisco SASE','ASA','FTD','Firepower','ISE','WLC','IOS','IOS XR','NX-OS','FMC','SD-WAN','UCS','Expressway','URWB','其他'];
const state = { days: 7, week: '', product: '', severity: '', query: '', page: 0 };
const reportSelection = new Set();
const refreshCacheKey = 'cisco-psirt-pages-report-v1';
const nodes = { metrics: new Map(), products: new Map(), ring: new Map() };
const dateFmt = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric' });
const stampFmt = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', dateStyle: 'short', timeStyle: 'short' });
const timeFmt = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', hour:'2-digit', minute:'2-digit', hourCycle:'h23' });
const dateKey = (time) => new Date(time).toISOString().slice(0,10);
const dayStart = (time) => Math.floor((time + taipeiOffset) / dayMs) * dayMs - taipeiOffset;
const weekStart = (time) => {
  const start = dayStart(time);
  return start - ((new Date(start + taipeiOffset).getUTCDay() + 6) % 7) * dayMs;
};
const localKey = (time) => dateKey(time + taipeiOffset);
const isoStart = (key) => Date.parse(key + 'T00:00:00+08:00');
const shortRange = (from, until) => dateFmt.format(from) + '–' + dateFmt.format(until - 1);
const ink = (severity) => 'var(--' + (severities.includes(severity) ? severity.toLowerCase() : 'unrated') + ')';
const timers = new WeakMap();
let data, trendFrame, trendValues, trendMax, trendWidth;
let plotGeneration = 0, dashboardGeneration = 0, hasRendered = false, refreshing = false;

function initAppearance() {
  const control = byId('appearance');
  const meta = document.querySelector('meta[name="color-scheme"]');
  const appearanceKey = 'psirt-appearance';
  const apply = value => {
    const theme = value === 'light' || value === 'dark' ? value : 'system';
    control.value = theme;
    meta.content = theme === 'system' ? 'light dark' : theme;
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
  const frame = timers.get(node);
  if (frame) cancelAnimationFrame(frame);
  const start = initial ? 0 : Number(node.textContent) || 0;
  if (end === null || reducedMotion.matches || start === end) {
    node.textContent = end ?? '—';
    return;
  }
  let begin;
  const tick = (now) => {
    begin ??= now;
    const t = Math.min(1,(now-begin)/(initial ? 800 : 420));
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
function setFilter(key, value) {
  state[key] = value;
  state.page = 0;
  render();
}
function toggle(key, value) { setFilter(key, state[key] === value ? '' : value); }
function setWeeks() {
  const current = weekStart(Date.now());
  const knownWeeks = Math.min(52,Math.max(1,Math.ceil((current-isoStart(data.coverageStart))/dayMs/7)));
  const select = byId('week');
  select.replaceChildren(new Option('本週至今',localKey(current)));
  for (let i=1;i<=knownWeeks;i++) {
    const start = current-i*7*dayMs;
    select.add(new Option(i===1?'最近完整週':shortRange(start,start+7*dayMs),localKey(start)));
  }
  if (![...select.options].some(option=>option.value===state.week)) state.week=select.options[1].value;
  select.value=state.week;
  select.disabled=false;
}
function init() {
  setWeeks();
  byId('week').addEventListener('change',e=>setFilter('week',e.target.value));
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
    const label=el('span','metric-label');label.append(swatch(name),document.createTextNode(name));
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
  byId('search').addEventListener('input',e=>{state.query=e.target.value;state.page=0;renderRecords(windowRows().selected);});
  byId('previous').addEventListener('click',()=>{state.page--;renderRecords(windowRows().selected);});
  byId('next').addEventListener('click',()=>{state.page++;renderRecords(windowRows().selected);});
  document.querySelectorAll('[data-range]').forEach(button=>button.addEventListener('click',()=>setFilter('days',Number(button.dataset.range))));
  byId('reset').addEventListener('click',()=>{Object.assign(state,{days:7,week:byId('week').options[1].value,product:'',severity:'',query:'',page:0});byId('search').value='';render();});
  new ResizeObserver(([entry]) => {
    if (!hasRendered || Math.abs(entry.contentRect.width - trendWidth) < 2) return;
    const { from, until, selected } = windowRows();
    plotTrend(from,until,selected,true);
  }).observe(byId('plot'));
}
const hasProduct = (row, tag) => !tag || row.products.includes(tag);
function windowRows() {
  const anchor = isoStart(state.week);
  const current = anchor === weekStart(Date.now());
  const endOfWeek = anchor+7*dayMs;
  const until = current
    ? Math.max(anchor+1,Math.min(Date.now(),endOfWeek,Date.parse(data.coveredThrough)))
    : endOfWeek;
  const from = current
    ? state.days===7 ? anchor : dayStart(until-1)-(state.days-1)*dayMs
    : until-state.days*dayMs;
  const duration=until-from;
  const previous=current&&state.days===7?from-7*dayMs:from-duration;
  const priorUntil=previous+duration;
  const rows = data.rows.flatMap(row => {
    const activity = advisoryActivityInRange(row, from, until);
    return activity === null ? [] : [{ ...row, activity }];
  });
  const relevant = rows.filter(row=>hasProduct(row,state.product));
  const selected = relevant.filter(row=>!state.severity||row.impact===state.severity);
  const prior = data.rows.filter(row => hasProduct(row, state.product) &&
    advisoryActivityInRange(row, previous, priorUntil) !== null);
  return {until,from,previous,priorUntil,rows,relevant,selected,prior,current};
}
function covered(from,until) {
  return from>=isoStart(data.coverageStart) && from>=isoStart(data.revisionCoverageStart) &&
    until<=Date.parse(data.coveredThrough) && until<=Date.parse(data.revisionCoveredThrough) && !data.incomplete;
}
function render(quiet = false) {
  const generation = ++dashboardGeneration;
  const {until,from,previous,priorUntil,rows,relevant,selected,prior,current}=windowRows();
  const complete=covered(from,until), prevComplete=covered(previous,priorUntil);
  byId('week').value=state.week;byId('product').value=state.product;byId('severity').value=state.severity;
  document.querySelectorAll('[data-range]').forEach(button=>button.setAttribute('aria-pressed',state.days===Number(button.dataset.range)));
  byId('period').textContent=localKey(from)+' 至 '+localKey(until-1)+(current&&complete?' '+timeFmt.format(until):'')+' · 台灣時間';
  const unknown=selected.filter(r=>!severities.includes(r.impact)).length;
  byId('total').textContent=(complete?'':'已核對 ')+selected.length+' 則公告'+(unknown?' · '+unknown+' 則待確認評級':'');
  const message = !data.revisionCoverageStart ? 'Last Updated 的歷史資料待核對。點選「立即更新」可向 Cisco 補抓。'
    : !complete ? '這段期間尚未完整核對。已確認的公告會列出，未能確認的數量以「—」表示。'
    : data.stale ? '目前顯示上次查核的資料。選擇「立即更新」可再向 Cisco 查詢。' : '';
  byId('warning').textContent=message;byId('warning').hidden=!message;
  const severityCounts=severities.map(s=>relevant.filter(r=>r.impact===s).length);
  const classified=severityCounts.reduce((sum,n)=>sum+n,0);
  let rotation = 0;
  severities.forEach((name,i)=>{
    const n=severityCounts[i], m=nodes.metrics.get(name), r=nodes.ring.get(name);
    const displayed=n||complete?n:null;
    const previousCount=prior.filter(x=>x.impact===name).length, delta=n-previousCount;
    m.button.setAttribute('aria-pressed',state.severity===name);
    m.button.setAttribute('aria-label',name+' '+(displayed===null?'未確認':displayed+' 則')+'，篩選公告');
    m.delta.textContent=complete&&prevComplete ? (delta===0?'與前期持平':'較前期 '+(delta>0?'+':'')+delta) : '前期資料待核對';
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
  nodes.center.textContent=classified||complete?classified:'—';
  const pool=rows.filter(r=>!state.severity||r.impact===state.severity);
  const productCounts=products.map(p=>pool.filter(r=>r.products.includes(p)).length);
  const max=Math.max(1,...productCounts);
  products.forEach((name,i)=>{
    const p=nodes.products.get(name), count=productCounts[i];
    p.button.setAttribute('aria-pressed',state.product===name);
    p.amount.textContent=count||complete?count:'—';p.bar.style.transitionDelay=hasRendered?'0ms':String(i%6*23)+'ms';
    const setBar=()=>{if(generation===dashboardGeneration)p.bar.style.transform='scaleX('+count/max+')';};
    if(!hasRendered&&!reducedMotion.matches)requestAnimationFrame(()=>requestAnimationFrame(setBar));
    else setBar();
  });
  plotTrend(from,until,selected);renderRecords(selected);
  if (!quiet) byId('announce').textContent=selected.length+' 則'+(complete?'公告':'已核對公告');
  hasRendered=true;
}
function plotTrend(from,until,rows,resizing = false) {
  const step=state.days===7?1:7;
  byId('trend-unit').textContent=step===1?'所選週次每日公告數':'所選期間每週公告數';
  const bins=[];
  for(let start=from;start<until;){
    const end=Math.min(until,step===1?start+dayMs:weekStart(start)+7*dayMs);
    const n=rows.filter(row=>row.activity>=start&&row.activity<end).length;
    bins.push({start,end,n,known:covered(start,end)});start=end;
  }
  const generation=++plotGeneration;
  cancelAnimationFrame(trendFrame);
  const plot=byId('plot');
  trendWidth=Math.max(260,plot.clientWidth || 600);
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
  const hide=()=>{guides.setAttribute('visibility','hidden');tip.hidden=true;};
  function show(i,event,hit){
    const b=bins[i], xx=x(i), yy=y(trendValues?.[i] ?? b.n), bounds=hit.getBoundingClientRect();
    for(const [node,attrs] of [[vx,{x1:xx,x2:xx,y1:T,y2:B}],[hy,{x1:L,x2:R,y1:yy,y2:yy}],[marker,{cx:xx,cy:yy}]])Object.entries(attrs).forEach(([k,v])=>node.setAttribute(k,v));
    guides.setAttribute('visibility','visible');marker.setAttribute('visibility',b.known||b.n?'visible':'hidden');
    tip.textContent=(step===1?dateFmt.format(b.start):shortRange(b.start,b.end))+' · '+(b.known?b.n+' 則':b.n?b.n+' 則已核對':'資料待核對');
    tip.hidden=false;
    const left=event?.clientX??(bounds.left+bounds.width/2), top=event?.clientY??bounds.top+20;
    tip.style.left=Math.max(8,Math.min(innerWidth-tip.offsetWidth-8,left+13))+'px';
    tip.style.top=Math.max(8,Math.min(innerHeight-tip.offsetHeight-8,top+12))+'px';
  }
  const previousFocus=plot.contains(document.activeElement)?Number(document.activeElement.getAttribute('data-point')):null;
  const hits=[];
  const stride=Math.max(1,Math.ceil(bins.length/(compact?7:10)));
  const activate=i=>{
    for(const [index,hit] of hits.entries())hit.setAttribute('tabindex',index===i?0:-1);
    hits[i]?.focus({preventScroll:true});
  };
  bins.forEach((b,i)=>{
    if(i===bins.length-1||i%stride===0&&(stride===1||i<bins.length-2)){
      const label=svg('text',{x:x(i),y:B+18,'text-anchor':'middle',class:'axes'});
      label.textContent=dateFmt.format(b.start);frame.append(label);
    }
    const spacing=(R-L)/Math.max(bins.length-1,1);
    const left=Math.max(1,x(i)-spacing/2), right=Math.min(trendWidth-1,x(i)+spacing/2);
    const description=(step===1?dateFmt.format(b.start):shortRange(b.start,b.end))+' '+(b.known?b.n+' 則':b.n?b.n+' 則已核對':'資料待核對');
    const hit=svg('rect',{x:left,y:T,width:right-left,height:B-T+2,class:'hit','data-point':i,tabindex:i===0?0:-1,role:'button','aria-label':description});
    hit.addEventListener('pointermove',event=>show(i,event,hit));
    hit.addEventListener('pointerleave',()=>{if(document.activeElement!==hit)hide();});
    hit.addEventListener('focus',()=>show(i,null,hit));
    hit.addEventListener('blur',hide);
    hit.addEventListener('click',event=>show(i,event,hit));
    hit.addEventListener('keydown',event=>{
      let next=i;
      if(event.key==='ArrowLeft')next=Math.max(0,i-1);
      else if(event.key==='ArrowRight')next=Math.min(bins.length-1,i+1);
      else if(event.key==='Home')next=0;
      else if(event.key==='End')next=bins.length-1;
      else if(event.key==='Escape'){hide();return;}
      else if(event.key==='Enter'||event.key===' '){event.preventDefault();show(i,null,hit);return;}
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
  }
  const target=bins.map(b=>b.n);
  const hadTrend=Boolean(trendValues?.length);
  const old=hadTrend ? target.map((_,i)=>{
    const pos=i*(trendValues.length-1)/Math.max(1,target.length-1), a=Math.floor(pos), b=Math.ceil(pos);
    return (trendValues[a]+(trendValues[b]-trendValues[a])*(pos-a))*high/trendMax;
  }) : target;
  trendMax=high;
  plot.replaceChildren(frame);
  trendValues=target;
  if(previousFocus!==null)activate(Math.min(hits.length-1,Math.max(0,previousFocus)));
  if(!resizing&&!reducedMotion.matches&&(!hadTrend||old.some((n,i)=>n!==target[i]))){
    if(!hadTrend)rect.setAttribute('width',0);
    draw(old);trendValues=old;
    let begin;
    function animate(now){
      if(generation!==plotGeneration)return;
      begin??=now;const t=Math.min(1,(now-begin)/(hadTrend?440:680)), eased=1-(1-t)**3;
      if(!hadTrend)rect.setAttribute('width',(R-L+12)*eased);
      trendValues=target.map((n,i)=>old[i]+(n-old[i])*eased);draw(trendValues);
      if(t<1)trendFrame=requestAnimationFrame(animate);
    }
    trendFrame=requestAnimationFrame(animate);
  } else draw(target);
}
function recordDate(label, value) {
  const time = el('time', null, label + ' ' + stampFmt.format(Date.parse(value)));
  time.dateTime = value;
  return time;
}
function matchingRecords(rows) {
  const query=state.query.trim().toLowerCase();
  return rows.filter(row=>!query||[row.title,row.id,row.impact,...row.products,...row.cves].join(' ').toLowerCase().includes(query))
    .sort((a,b)=>b.activity-a.activity||a.id.localeCompare(b.id));
}
function renderReportSelection() {
  const count = reportSelection.size;
  byId('report-selection').textContent = '已勾選 ' + count + ' 則';
  byId('export-selected').disabled = count === 0;
  byId('clear-report-selection').disabled = count === 0;
}
function renderRecords(rows) {
  const sorted=matchingRecords(rows);
  const pageSize=8, pages=Math.max(1,Math.ceil(sorted.length/pageSize));
  state.page=Math.max(0,Math.min(pages-1,state.page));
  const list=byId('records');list.replaceChildren();
  for(const row of sorted.slice(state.page*pageSize,(state.page+1)*pageSize)){
    const card=el('article','advisory'), text=el('div'), meta=el('div','record-meta'), tag=el('span','tag');
    tag.append(swatch(row.impact),document.createTextNode(row.impact||'評級待核對'));
    meta.append(tag,recordDate('首次發布',row.published));
    if (Date.parse(row.modified)>Date.parse(row.published)) meta.append(recordDate('最後更新',row.modified));
    meta.append(el('span',null,row.id));
    const info=[row.products.join('、'),row.cves.slice(0,4).join('、')+(row.cves.length>4?' 等 '+row.cves.length+' 項':''),row.productEvidence==='Cisco 公告標題'?'依公告標題分類':''].filter(Boolean);
    text.append(meta,el('h3',null,row.title),el('p','record-products',info.join(' · ')));
    const link=el('a','button','查看 Cisco 公告');link.href=row.url;link.target='_blank';link.rel='noopener noreferrer';link.setAttribute('aria-label','查看 Cisco 公告：'+row.title+'（新分頁）');
    const choice = el('label','record-check');
    const checkbox = el('input');
    const key = row.id.toLowerCase();
    checkbox.type = 'checkbox';
    checkbox.checked = reportSelection.has(key);
    checkbox.setAttribute('aria-label','勾選 ' + row.title);
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) reportSelection.add(key);
      else reportSelection.delete(key);
      renderReportSelection();
    });
    choice.append(checkbox);
    const body = el('div','record-body');
    body.append(choice,text);
    card.append(body,link);list.append(card);
  }
  const {from,until}=windowRows();
  if(!sorted.length)list.append(el('p','empty',state.query?'找不到符合搜尋條件的公告。':covered(from,until)?'所選條件沒有發布或更新的公告。':'這段期間的資料仍待核對。'));
  byId('record-count').textContent=sorted.length+' 則'+(state.query.trim()?'符合搜尋':'');
  byId('pager').hidden=pages<=1;byId('page').textContent=(state.page+1)+' / '+pages;
  byId('previous').disabled=state.page===0;byId('next').disabled=state.page===pages-1;
}
function dashboardReport() {
  const { from, until, rows, relevant, selected } = windowRows();
  plotTrend(from,until,selected,true);
  const trend = byId('plot').querySelector('svg').cloneNode(true);
  trend.querySelectorAll('defs,.hit,g[aria-hidden],g[clip-path] > path[fill]').forEach(node => node.remove());
  trend.querySelector('g[clip-path]')?.removeAttribute('clip-path');
  trend.setAttribute('role','img');
  trend.setAttribute('aria-label','公告發布與更新趨勢');
  const complete = covered(from,until);
  const count = n => n || complete ? String(n) : '—';
  const impact = severities.map(name => {
    const total = relevant.filter(row=>row.impact===name).length;
    return { name, total, display:count(total), color:ink(name), delta:nodes.metrics.get(name).delta.textContent };
  });
  const productPool = rows.filter(row=>!state.severity||row.impact===state.severity);
  openDashboardReport({
    period:byId('period').textContent, checkedAt:byId('checked-at').textContent,
    warning:byId('warning').hidden?'':byId('warning').textContent,
    filters:[state.product||'全部產品',state.severity||'全部級別'],
    query:state.query.trim(), total:byId('total').textContent, rows:matchingRecords(selected), trend,
    trendUnit:byId('trend-unit').textContent, impact,
    products:products.map(name=>({name,display:count(productPool.filter(row=>row.products.includes(name)).length)}))
  });
}
function displayReport(report, viewOnly = false) {
  if(!Array.isArray(report.rows)||!Number.isFinite(Date.parse(report.coveredThrough))||
    !Number.isFinite(isoStart(report.coverageStart))||!Number.isFinite(Date.parse(report.checkedAt)))throw new Error('Invalid data');
  const first=!data;
  data=report;
  const available = new Set(report.rows.map(row=>row.id.toLowerCase()));
  for (const id of reportSelection) if (!available.has(id)) reportSelection.delete(id);
  renderReportSelection();
  if(first)init();else setWeeks();
  const stamp=byId('checked-at');
  stamp.dateTime=report.checkedAt;
  stamp.textContent=stampFmt.format(Date.parse(report.checkedAt));
  byId('freshness-label').textContent=viewOnly?'本頁查核':'最後查核';
  byId('filters').inert=false;
  byId('dashboard').hidden=false;
  byId('skeleton').hidden=true;
  byId('export-dashboard').disabled=false;
  render(true);
}
function readRefreshCache() {
  try {
    const report=JSON.parse(localStorage.getItem(refreshCacheKey));
    if (Array.isArray(report?.rows) && Number.isFinite(Date.parse(report.revisionCoveredThrough)) &&
        Number.isFinite(isoStart(report.coverageStart))) return report;
  } catch {}
  return null;
}
async function loadSnapshot() {
  const response=await fetch('./data/advisories.json',{cache:'no-cache',signal:AbortSignal.timeout(15000)});
  if (!response.ok) throw new Error('Report snapshot unavailable');
  const report=await response.json();
  return {...report,stale:Date.now()-Date.parse(report.checkedAt)>8*dayMs};
}
function refreshMessage(state, message, canShowWeek = false) {
  const result=byId('refresh-result');
  result.hidden=false;
  result.dataset.state=state;
  byId('show-current').hidden=!canShowWeek;
  byId('refresh-message').textContent=message;
}
async function refreshNow() {
  const button=byId('refresh'), label=byId('refresh-label');
  if(refreshing)return;
  refreshing=true;
  button.setAttribute('aria-disabled','true');
  label.textContent='更新中…';
  byId('refresh-action').dataset.state='pending';
  refreshMessage('pending','正在向 Cisco 查詢公告。');
  try {
    const priorRows=new Map(data?.rows.map(row=>[row.id.toLowerCase(),row]) ?? []);
    const baseline=data??await loadSnapshot();
    const listing=await fetchCiscoListing(baseline);
    const details=await fetchCiscoProductDetails(baseline,listing);
    const result=mergeCiscoListing(baseline,listing,details);
    displayReport(result.report,true);
    try { localStorage.setItem(refreshCacheKey,JSON.stringify(result.report)); } catch {}
    const now=Date.now(), week=weekStart(now);
    const newThisWeek=data.rows.some(row=>{
      const previous=priorRows.get(row.id.toLowerCase());
      const activity=advisoryActivityInRange(row,week,now+1);
      return activity!==null&&(!previous||activity>(advisoryActivityInRange(previous,week,now+1)??-Infinity));
    });
    const changes=result.added||result.revised
      ? '新增收錄 '+result.added+' 則，修訂 '+result.revised+' 則。'
      : '沒有新增或修訂公告。';
    refreshMessage('success','已向 Cisco 查核並更新此瀏覽器。'+changes,
      newThisWeek&&state.week!==byId('week').options[0].value);
  } catch {
    refreshMessage('error',data?'目前無法向 Cisco 查詢，已保留上次資料。請稍後再試。':'暫時無法讀取公告。請再按一次「立即更新」。');
  } finally {
    refreshing=false;
    button.removeAttribute('aria-disabled');
    label.textContent='立即更新';
    byId('refresh-action').dataset.state='idle';
  }
}
async function start(){
  initAppearance();
  const button=byId('refresh');
  button.addEventListener('click',refreshNow);
  byId('export-dashboard').addEventListener('click',dashboardReport);
  byId('export-selected').addEventListener('click',()=>{
    const selected = data.rows.filter(row=>reportSelection.has(row.id.toLowerCase()));
    if (selected.length) openSelectedReport(selected);
  });
  byId('clear-report-selection').addEventListener('click',()=>{
    reportSelection.clear();
    renderReportSelection();
    renderRecords(windowRows().selected);
  });
  byId('show-current').addEventListener('click',()=>{
    state.days=7;
    setFilter('week',byId('week').options[0].value);
    byId('week').focus();
    byId('show-current').hidden=true;
  });
  try {
    const snapshot=await loadSnapshot();
    const local=readRefreshCache();
    const useLocal=Date.parse(local?.revisionCoveredThrough)>Date.parse(snapshot.revisionCoveredThrough);
    displayReport(useLocal?{...local,stale:Date.now()-Date.parse(local.checkedAt)>8*dayMs}:snapshot,useLocal);
  } catch {
    const local=readRefreshCache();
    if (local) displayReport({...local,stale:true},true);
    else {
      byId('skeleton').hidden=true;
      byId('freshness-label').textContent='尚未讀取資料';
      refreshMessage('error','暫時無法讀取公告。請選擇「立即更新」重試。');
    }
  } finally {
    button.disabled=false;
  }
}
start();
