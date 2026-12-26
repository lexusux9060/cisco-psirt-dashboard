import test from 'node:test';
import assert from 'node:assert/strict';
import PdfPrinter from 'pdfmake';
import {fileURLToPath} from 'node:url';
import {dashboardPdfDefinition} from '../dashboard-pdf.mjs';
import {isPdf} from '../email-draft.mjs';

const logo='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 20"><rect width="100" height="20" fill="#070f26"/></svg>';
const trend='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 90"><path d="M 10 70 L 100 20 L 190 70" stroke="#0072bc" fill="none"/></svg>';
const report={
  period:'2026-12-14 至 2026-12-20 · 台灣時間',filters:['全部產品','全部級別','全部變更'],
  source:'共用查核',checkedAt:'2026/12/21 14:00',allCount:'1',total:'1 則公告',detailCount:'1',
  impact:['Critical','High','Medium','Low','Informational'].map((name,i)=>({name,total:i===0?1:0,display:String(i===0?1:0),delta:'持平'})),
  products:[{name:'ASA',display:'1'},{name:'其他',display:'0'}],
  trendUnit:'每日公告數 · 全級別',
  rows:[{id:'cisco-sa-test-abcd1234',title:'Cisco ASA test advisory',published:'2026-12-16T16:00:00.000Z',
    modified:'2026-12-17T16:00:00.000Z',impact:'Critical',products:['ASA'],cves:['CVE-2026-131524'],productsVerifiedAt:'2026-12-17T16:00:00.000Z'}]
};
test('PDF definition keeps the same filter scope, product count, date and clickable Cisco advisory',()=>{
  const doc=dashboardPdfDefinition(report,logo,trend);
  const json=JSON.stringify(doc);
  for(const value of [report.period,'其他','CVE-2026-131524','首次發布','最後更新','Cisco ASA test advisory','https://sec.cloudapps.cisco.com/security/center/content/CiscoSecurityAdvisory/cisco-sa-test-abcd1234']) {
    if(value==='其他')assert.ok(!json.includes(value));else assert.ok(json.includes(value));
  }
  assert.ok(doc.content.some(item=>item.columns?.length===2));
  const empty=dashboardPdfDefinition({...report,rows:[],detailCount:'0'},logo,trend);
  assert.ok(!JSON.stringify(empty).includes('CVE-2026-131524'));
});
test('native customer PDF keeps coverage and scope without internal messages or raw keywords',()=>{
  const coverageThrough='資料涵蓋至 2026-12-20 23:59:59（台灣時間）';
  const products=[...report.products,{name:'Unconfirmed platform',display:'未確認',total:0}];
  const {content}=dashboardPdfDefinition({...report,products,coverageThrough,dataBasis:'發布時封存',coverageLimited:true,searchFiltered:true,query:'PRIVATE-SEARCH-PLACEHOLDER',warning:'共用週報待更新'},logo,trend);
  assert.ok(content.some(item=>item.text===coverageThrough));
  const json=JSON.stringify(content);
  assert.match(json,/資料版本：發布時封存/);
  assert.match(json,/僅統計已收錄公告/);
  assert.match(json,/明細已套用關鍵字篩選/);
  assert.doesNotMatch(json,/共用查核|共用週報待更新|PRIVATE-SEARCH-PLACEHOLDER|Unconfirmed platform/);
});
test('real PDF engine embeds the Traditional Chinese font and writes multiple pages without truncating links',async()=>{
  const font=fileURLToPath(new URL('../node_modules/@expo-google-fonts/noto-sans-tc/400Regular/NotoSansTC_400Regular.ttf',import.meta.url));
  const fonts={NotoTC:{normal:font,bold:font,italics:font,bolditalics:font}};
  const list=Array.from({length:55},(_,i)=>({...report.rows[0],id:'cisco-sa-test-'+String(i).padStart(8,'0'),title:'Cisco test advisory '+i}));
  const definition=dashboardPdfDefinition({...report,rows:list,total:'55 則公告',detailCount:'55'},logo,trend);
  const pdf=new PdfPrinter(fonts).createPdfKitDocument(definition);
  const chunks=[];
  pdf.on('data',chunk=>chunks.push(chunk));
  await new Promise((resolve,reject)=>{pdf.on('end',resolve);pdf.on('error',reject);pdf.end();});
  const bytes=Buffer.concat(chunks);
  assert.ok(isPdf(bytes));
  assert.ok(bytes.toString('latin1').includes('/Subtype /Link'));
  assert.ok(bytes.toString('latin1').includes('/Count '));
  const urls = new Set([...bytes.toString('latin1').matchAll(/https:\/\/sec\.cloudapps\.cisco\.com\/security\/center\/content\/CiscoSecurityAdvisory\/cisco-sa-test-\d{8}/g)].map(match=>match[0]));
  assert.equal(urls.size,55);
});
