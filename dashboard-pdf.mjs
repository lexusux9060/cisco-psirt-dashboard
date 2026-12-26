import {advisoryUrl} from './catalog.mjs';
import {riskInfo} from './risk.mjs';

const navy = '#070f26', muted = '#42576c', blue = '#0072bc';
const grades = {Critical:'#B4232C',High:'#B85B04',Medium:'#0072BC',Low:'#65768E',Informational:'#8995A3'};
const taipei = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const stamp = value=>Number.isFinite(Date.parse(value)) ? taipei.format(Date.parse(value)) : '未提供';
const fontName = 'NotoSansTC-Regular.ttf';
let assetsPromise;

const section = title=>({text:title,fontSize:12,color:navy,bold:true,margin:[0,10,0,5]});
const note = text=>({text,fontSize:9,color:muted,margin:[0,1,0,3]});
const head = text=>({text,bold:true,fillColor:'#eef5fb',color:navy});
const layout = {
  hLineWidth:()=>0.45,vLineWidth:()=>0,
  hLineColor:()=>'#d6e0e9',paddingLeft:()=>5,paddingRight:()=>5,
  paddingTop:()=>4,paddingBottom:()=>4
};

function severityChart(impact) {
  const total = impact.reduce((sum,item)=>sum+item.total,0);
  const parts = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="37" fill="none" stroke="#dbe5ee" stroke-width="12"/>'];
  let start = -Math.PI/2;
  for (const entry of impact) {
    if (!entry.total || !total) continue;
    const sweep = 2*Math.PI*entry.total/total, end = start+sweep;
    const color = grades[entry.name] ?? '#8391a0';
    if (sweep>=2*Math.PI-1e-8) {
      parts.push('<circle cx="50" cy="50" r="37" fill="none" stroke="'+color+'" stroke-width="12"/>');
    } else {
      const point = angle=>[50+37*Math.cos(angle),50+37*Math.sin(angle)].map(n=>n.toFixed(3)).join(' ');
      parts.push('<path d="M '+point(start)+' A 37 37 0 '+(sweep>Math.PI?1:0)+' 1 '+point(end)+'" fill="none" stroke="'+color+'" stroke-width="12"/>');
    }
    start = end;
  }
  parts.push('</svg>');
  return parts.join('');
}

// The on-screen report already removes hover marks and animation-only elements.
export function printTrend(svg) {
  const trend = svg.cloneNode(true);
  for (const [className,attrs] of [
    ['grid',{stroke:'#d6e0e9','stroke-width':'1'}],
    ['axes',{fill:muted,'font-size':'12','font-family':'NotoTC'}],
    ['trend-line',{stroke:blue,'stroke-width':'2.5',fill:'none','stroke-linecap':'round','stroke-linejoin':'round'}]
  ]) {
    for (const item of trend.querySelectorAll('.'+className)) {
      for (const [name,value] of Object.entries(attrs)) item.setAttribute(name,value);
    }
  }
  trend.setAttribute('xmlns','http://www.w3.org/2000/svg');
  const [, ,w,h] = trend.getAttribute('viewBox').split(/\s+/);
  trend.setAttribute('width',w);
  trend.setAttribute('height',h);
  return new XMLSerializer().serializeToString(trend);
}

export function dashboardPdfDefinition(report, logo, trendSvg) {
  const compact=report.rows.length<=5;
  const heading = title=>({...section(title),fontSize:compact?10.5:12,margin:compact?[0,4,0,2]:[0,10,0,5]});
  const tableLayout = compact?{...layout,paddingTop:()=>1.5,paddingBottom:()=>1.5}:layout;
  const metrics = report.impact.map(item=>({
    stack:[{text:item.name,fontSize:8,color:muted},{text:item.display,fontSize:16,color:grades[item.name]??navy},
      ...(item.delta?[{text:item.delta,fontSize:7.5,color:muted}]:[])],fillColor:'#f1f5f9'
  }));
  const productRows = report.products.filter(item=>Number(item.display)>0);
  const productColumns = compact?4:3;
  const products = [];
  for (let i=0;i<productRows.length;i+=productColumns) {
    const row = productRows.slice(i,i+productColumns).map(item=>({text:item.name+'  '+item.display,color:navy}));
    while(row.length<productColumns) row.push('');
    products.push(row);
  }
  const rows = report.rows.map(row=>[
    {stack:[{text:row.title,link:advisoryUrl(row.id),color:'#005b98',decoration:'underline'},
      {text:row.cves.join('、')||row.id,fontSize:8,color:muted,margin:[0,2,0,0]}]},
    {stack:[{text:'首次發布 '+stamp(row.published)},...(Date.parse(row.modified)>Date.parse(row.published)?[{text:'最後更新 '+stamp(row.modified)}]:[])]},
    {stack:[{text:row.impact??'待確認',color:grades[row.impact]??navy},...(riskInfo(row).score!==null?[note('CVSS '+riskInfo(row).score.toFixed(1))]:[]),...(riskInfo(row).known?[note(riskInfo(row).exploitation)]:[])]},
    {stack:[{text:row.products.join('、')||'未提供'},...(!row.productsVerifiedAt&&row.impact!=='Informational'?[note('分類待複核')]:[])]}
  ]);
  const impactTable = {table:{widths:['*',31],body:[[head('Impact'),head('公告數')],...report.impact.map(item=>[item.name,{text:item.display,alignment:'right'}])]},layout:tableLayout,fontSize:compact?8:9};
  const limits = [report.detailDate?'明細日期：'+report.detailDate:'',report.searchFiltered?'明細已套用關鍵字篩選':''].filter(Boolean);
  const content=[
    {svg:logo,width:compact?82:94,margin:[0,0,0,3]},
    {text:'Cisco PSIRT 儀表板報告',fontSize:compact?16:19,color:navy},
    note(report.period),
    {canvas:[{type:'line',x1:0,y1:0,x2:compact?539:519,y2:0,lineWidth:1.5,lineColor:blue}],margin:[0,4,0,5]},
    note('篩選 '+report.filters.join(' · ')),
    ...(report.coverageThrough?[note(report.coverageThrough)]:[]),
    ...(report.dataBasis?[note('資料版本：'+report.dataBasis)]:[]),
    note('全級別 '+report.allCount+' 則　符合篩選 '+report.total+'　明細顯示 '+report.detailCount+' 則'),
    ...(report.coverageLimited?[note('僅統計已收錄公告，未確認不代表 0 則。')]:[]),
    heading('影響等級 · '+report.total),
    {table:{widths:['*','*','*','*','*'],body:[metrics]},layout:{...tableLayout,vLineWidth:()=>0.6,vLineColor:()=>'#d6e0e9'}},
    {columns:[
      {width:'55%',stack:[heading('公告發布與更新趨勢'),note(report.trendUnit),{svg:trendSvg,fit:[265,compact?85:155]}]},
      {width:'*',stack:[heading('篩選後的級別分布'),{columns:[{svg:severityChart(report.impact),width:60,margin:[0,16,4,0]},
        {...impactTable,width:'*'}],columnGap:5}]}
    ],columnGap:12},
    heading('有收錄公告的產品平台'),
    ...(products.length?[{table:{widths:Array(productColumns).fill('*'),body:products},layout:tableLayout,fontSize:compact?8.2:10}]:[note('已收錄公告無符合條件的產品')]),
    heading('公告明細'),
    note(report.detailCount+' 則明細'+(Number.isFinite(report.uniqueCves)?' · '+report.uniqueCves+' 個不重複 CVE':'')+(limits.length?' · '+limits.join(' · '):'')),
    ...(rows.length?[{
      table:{headerRows:1,dontBreakRows:report.rows.every(row=>row.title.length+row.cves.join('').length+row.products.join('').length<1500),
        widths:['*',109,53,91],
        body:[[head('Cisco 公告'),head('日期（台灣時間）'),head('Impact'),head('產品平台')],...rows]},
      layout:tableLayout,fontSize:compact?8.2:9
    }]:[]),
    note('首次發布或 Last Updated 落在期間即納入。每則公告只計一次。')
  ];
  return {
    pageSize:'A4',pageMargins:compact?[28,24,28,28]:[38,32,38,37],defaultStyle:{font:'NotoTC',fontSize:compact?8.5:10,color:navy,lineHeight:compact?1:1.04},
    info:{title:'Cisco PSIRT 儀表板報告',subject:report.period,author:'Cisco PSIRT Dashboard'},
    footer:(page,count)=>({columns:[{text:'Cisco PSIRT',color:muted,fontSize:8},{text:page+' / '+count,alignment:'right',color:muted,fontSize:8}],margin:[38,10]}),
    content
  };
}

function loadScript() {
  if (globalThis.pdfMake?.createPdf) return Promise.resolve(globalThis.pdfMake);
  return new Promise((resolve,reject)=>{
    const script = document.createElement('script');
    script.src='./pdfmake.min.js';
    script.onload=()=>globalThis.pdfMake?.createPdf ? resolve(globalThis.pdfMake) : reject(new Error('PDF engine unavailable'));
    script.onerror=()=>{script.remove();reject(new Error('PDF engine unavailable'));};
    document.head.append(script);
  });
}

async function downloadAsset(path, asText = false) {
  const response=await fetch(path,{signal:AbortSignal.timeout(45000)});
  if (!response.ok) throw new Error('PDF asset unavailable');
  return asText ? response.text() : response.arrayBuffer();
}
function encodeFont(bytes) {
  const parts=[];
  for(let i=0;i<bytes.length;i+=24576) parts.push(btoa(String.fromCharCode(...bytes.subarray(i,i+24576))));
  return parts.join('');
}

function prepareAssets() {
  if (!assetsPromise) assetsPromise=Promise.all([loadScript(),downloadAsset('./'+fontName),downloadAsset('./ntt-data-logo.svg',true)])
    .then(([engine,font,logo])=>({
      engine,vfs:{[fontName]:encodeFont(new Uint8Array(font))},
      logo:logo.replaceAll('#FFFFFF',navy)
    })).catch(error=>{assetsPromise=null;throw error;});
  return assetsPromise;
}

export async function generateDashboardPdf(report) {
  const {engine,vfs,logo}=await prepareAssets();
  const definition=dashboardPdfDefinition(report,logo,printTrend(report.trend));
  const fonts={NotoTC:{normal:fontName,bold:fontName,italics:fontName,bolditalics:fontName}};
  // Use the documented readable stream so synchronous errors and PDF stream
  // errors propagate to the report's retry interface.
  const doc=engine.createPdf(definition,null,fonts,vfs).getStream();
  return new Promise((resolve,reject)=>{
    const chunks=[];
    doc.on('data',chunk=>chunks.push(new Uint8Array(chunk)));
    doc.on('error',reject);
    doc.on('end',()=>{
      const output=new Uint8Array(chunks.reduce((sum,chunk)=>sum+chunk.length,0));
      let offset=0;
      for(const chunk of chunks){output.set(chunk,offset);offset+=chunk.length;}
      resolve(output);
    });
    doc.end();
  });
}
