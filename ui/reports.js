import { languageCounts, lookupEntry, sourceEntries, translateEntry } from './report-translation.mjs';
import { checkReport, detailFields, loadReportBatch } from './advisory-report.mjs';
import {riskInfo} from './risk.mjs';
import { isPdf, makeEmailDraft, reportMail } from './email-draft.mjs';

const reportDialog = document.getElementById('report-preview');
const reportContent = document.getElementById('report-content');
const printSurface = document.getElementById('report-print');
const saveButton = document.getElementById('save-report');
const translateButton = document.getElementById('translate-report');
const completeButton = document.getElementById('complete-translation');
const progress = document.getElementById('report-progress');
const previewTitle = document.getElementById('report-preview-title');
const saveHint = '在瀏覽器列印視窗選擇「另存為 PDF」。';
const translationOptions = {sourceLanguage:'en',targetLanguage:'zh-Hant'};
const translationUnavailable = '本機翻譯無法使用，未譯段落保留原文。';
const retryButton = document.getElementById('retry-report');
const taipei = new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',dateStyle:'short',timeStyle:'short'});
const formatDate = value => value && Number.isFinite(Date.parse(value)) ? taipei.format(Date.parse(value)) : '未提供';
const statusBox = document.getElementById('report-status');
let reportTitle;
let selectedReport;
const emailButton = document.getElementById('email-report');
const emailPanel = document.getElementById('report-email-panel');
const attachmentStatus = document.getElementById('email-attachment-status');
const emailStatus = document.getElementById('email-action-status');
const emailSetup = document.getElementById('email-setup');
const emailSave = document.getElementById('email-save-pdf');
let emailMail = null, emailReport = null, attachmentBytes = null;
let emailGeneration = 0, generatingEmail = false, requestId = null;

function setEmailPanel(open) {
  emailPanel.hidden = !open;
  emailButton.setAttribute('aria-expanded',String(open));
}

function resetEmail() {
  emailGeneration++;
  generatingEmail = false;
  emailMail = emailReport = attachmentBytes = requestId = null;
  emailButton.disabled = true;
  emailButton.hidden = true;
  emailButton.textContent = '以郵件分享';
  emailSetup.hidden = true;
  setEmailPanel(false);
  attachmentStatus.textContent = '';
  delete attachmentStatus.dataset.state;
  emailStatus.textContent = '';
}

async function prepareEmail() {
  if (!emailMail || !emailReport || generatingEmail) return;
  setEmailPanel(true);
  const generation = ++emailGeneration;
  generatingEmail = true;
  emailButton.disabled = true;
  emailSave.disabled = false;
  emailButton.textContent = '處理中…';
  emailSetup.hidden = true;
  emailStatus.textContent = '';
  delete attachmentStatus.dataset.state;
  attachmentStatus.textContent = '正在連線本機 Outlook…';
  try {
    const {connectOutlook, openOutlook} = await import('./outlook-client.mjs');
    const token = await connectOutlook();
    if (generation!==emailGeneration || !reportDialog.open || emailPanel.hidden) return;
    if (!attachmentBytes) {
      attachmentStatus.textContent = '正在準備 PDF 附件。首次需下載字型與 PDF 元件，請稍候。';
      const {generateDashboardPdf} = await import('./dashboard-pdf.mjs');
      const bytes = await generateDashboardPdf(emailReport);
      if (generation!==emailGeneration || !reportDialog.open || emailPanel.hidden) return;
      if (!isPdf(bytes)) throw new Error('Invalid PDF');
      attachmentBytes = bytes;
    }
    if (!requestId) requestId = crypto.randomUUID();
    emailSave.disabled = true;
    attachmentStatus.textContent = '正在開啟 Outlook 新郵件並附加 PDF…';
    await openOutlook(token,makeEmailDraft(emailMail,attachmentBytes),requestId);
    if (generation!==emailGeneration || !reportDialog.open) return;
    requestId = null;
    attachmentStatus.textContent = '已交由 Outlook 開啟郵件，附件 '+emailMail.filename+'（'+Math.ceil(attachmentBytes.length/1024)+' KB）。';
    emailStatus.textContent = '請在 Outlook 編輯收件者及郵件內容。';
  } catch (error) {
    if (generation!==emailGeneration) return;
    attachmentStatus.dataset.state = 'error';
    if (error?.code==='bridge_unavailable') {
      attachmentStatus.textContent = '無法連線本機 Outlook 連接程式。';
      emailSetup.hidden = false;
    } else if (error?.code==='outlook_missing') {
      attachmentStatus.textContent = '此電腦找不到 Outlook Classic，請確認已安裝。';
    } else if (error?.code==='bridge_response' || error?.code==='outlook_launch') {
      attachmentStatus.textContent = '未能確認 Outlook 已開啟。請檢查 Outlook 或重新點選以郵件分享。';
    } else if (error?.code==='size' || error?.code==='invalid_draft') {
      attachmentStatus.textContent = '郵件附件驗證未通過，請調整報告範圍再試。';
    } else {
      attachmentStatus.textContent = '暫時無法產生附件 PDF，請再試一次。';
    }
  } finally {
    if (generation===emailGeneration) {
      generatingEmail = false;
      emailButton.disabled = false;
      emailSave.disabled = false;
      emailButton.textContent = '以郵件分享';
    }
  }
}
emailButton.addEventListener('click',prepareEmail);
function closeEmailPanel() {
  setEmailPanel(false);
  if (generatingEmail) {
    emailGeneration++;
    generatingEmail = false;
    emailButton.disabled = false;
    emailButton.textContent = '以郵件分享';
  }
}
document.getElementById('email-close').addEventListener('click',()=>{
  closeEmailPanel();
  emailButton.focus();
});
emailSave.addEventListener('click',()=>{
  closeEmailPanel();
  saveButton.click();
});

reportDialog.addEventListener('close',()=>{
  if (generatingEmail) {
    emailGeneration++;
    generatingEmail = false;
    emailButton.disabled = false;
    emailButton.textContent = '以郵件分享';
  }
});

function node(tag, text, className) {
  const item = document.createElement(tag);
  if (text !== undefined) item.textContent = text;
  if (className) item.className = className;
  return item;
}
function reportLink(label, url) {
  const link = node('a',label);
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}
function table(headers, rows, className = 'report-table') {
  const result = node('table',undefined,className);
  const head = result.createTHead().insertRow();
  for (const label of headers) {
    const cell = node('th');
    cell.append(label);
    cell.scope = 'col';
    head.append(cell);
  }
  const body = result.createTBody();
  for (const values of rows) {
    const row = body.insertRow();
    for (const value of values) row.insertCell().append(value);
  }
  return result;
}
function reportSection(title, content, className = 'report-section') {
  const section = node('section',undefined,className);
  section.append(node('h3',title),content);
  return section;
}
function beginReport(title, line) {
  reportTitle = title;
  resetEmail();
  statusBox.hidden = true;
  statusBox.replaceChildren();
  reportContent.classList.remove('compact-overview');
  selectedReport = null;
  retryButton.hidden = true;
  previewTitle.textContent = title;
  saveButton.disabled = true;
  translateButton.hidden = true;
  translateButton.disabled = true;
  completeButton.hidden = true;
  completeButton.disabled = true;
  translateButton.textContent = '翻譯成繁中';
  progress.textContent = '';
  const header = node('header',undefined,'report-heading');
  const brand = node('img');
  brand.src = './ntt-data-logo.svg';
  brand.alt = 'NTT DATA';
  brand.width = 118;
  brand.height = 24;
  header.append(brand,node('h2',title),node('p',line));
  reportContent.replaceChildren(header);
  reportDialog.showModal();
  reportDialog.scrollTop = 0;
}
saveButton.addEventListener('click',()=>{
  const priorTitle = document.title;
  printSurface.classList.toggle('compact-overview', reportContent.classList.contains('compact-overview'));
  printSurface.replaceChildren(...Array.from(reportContent.children, child=>child.cloneNode(true)));
  document.title = reportTitle;
  document.body.classList.add('printing-report');
  reportDialog.close();
  const cleanup = () => {
    document.body.classList.remove('printing-report');
    printSurface.replaceChildren();
    document.title = priorTitle;
    if (!reportDialog.open) reportDialog.showModal();
    // Printing temporarily closes the preview; resume at the action used to print.
    saveButton.focus({preventScroll:true});
  };
  window.addEventListener('afterprint',cleanup,{once:true});
  try {
    window.print();
  } catch {
    window.removeEventListener('afterprint',cleanup);
    cleanup();
    progress.textContent = '無法開啟列印視窗。請用支援 PDF 列印的瀏覽器開啟網站。';
  }
});

function impactChart(impact) {
  const chart = document.createElementNS('http://www.w3.org/2000/svg','svg');
  chart.setAttribute('viewBox','0 0 100 100');
  chart.setAttribute('class','report-ring');
  chart.setAttribute('role','img');
  chart.setAttribute('aria-label','Impact 分布');
  function arc(color,length,offset) {
    const circle = document.createElementNS(chart.namespaceURI,'circle');
    for (const [key,value] of Object.entries({cx:50,cy:50,r:37,fill:'none',stroke:color,'stroke-width':12,
      pathLength:100,'stroke-dasharray':length+' 100','stroke-dashoffset':-offset,transform:'rotate(-90 50 50)'})) {
      circle.setAttribute(key,value);
    }
    chart.append(circle);
  }
  arc('#dbe5ee',100,0);
  const sum = impact.reduce((total,entry)=>total+entry.total,0);
  let offset = 0;
  for (const entry of impact) {
    if (entry.total === 0) continue;
    const length = entry.total / sum * 100;
    arc(entry.color,length,offset);
    offset += length;
  }
  const label = document.createElementNS(chart.namespaceURI,'text');
  label.setAttribute('x',50);
  label.setAttribute('y',56);
  label.setAttribute('text-anchor','middle');
  label.textContent = sum ? String(sum) : impact.some(entry=>entry.display==='未確認') ? '—' : '0';
  chart.append(label);
  return chart;
}

export function openDashboardReport(report) {
  beginReport('Cisco PSIRT 儀表板報告', report.period);
  previewTitle.textContent = 'PDF 預覽';
  reportContent.querySelector('.report-heading').classList.add('report-dashboard-heading');
  if (report.rows.length <= 5) reportContent.classList.add('compact-overview');
  const settings = '篩選 ' + report.filters.join(' · ');
  const scope = node('div',undefined,'report-scope');
  scope.append(node('p',settings,'report-muted'));
  if (report.coverageThrough) scope.append(node('p',report.coverageThrough,'report-muted report-cutoff'));
  if (report.dataBasis) scope.append(node('p','資料版本：'+report.dataBasis,'report-muted report-basis'));
  if (report.coverageLimited) scope.append(node('p','僅統計已收錄公告，未確認不代表 0 則。','report-muted'));
  const counts = node('p',undefined,'report-muted report-scope-counts');
  for (const label of ['全級別 '+report.allCount+' 則','符合篩選 '+report.total,'明細顯示 '+report.detailCount+' 則']) {
    if (counts.firstChild) counts.append(node('span','　','report-count-gap'));
    counts.append(node('span',label));
  }
  reportContent.append(scope,counts);
  const metrics = node('div',undefined,'report-kpis');
  for (const entry of report.impact) {
    const card = node('div');
    card.append(node('span',entry.name),node('strong',entry.display));
    if(entry.delta)card.append(node('small',entry.delta));
    metrics.append(card);
  }
  const trend = node('div',undefined,'plot report-trend');
  trend.append(node('p',report.trendUnit,'report-muted'),report.trend);
  const composition = node('div',undefined,'report-mix');
  composition.append(impactChart(report.impact),table(['Impact','公告數'],report.impact.map(entry=>[entry.name,entry.display])));
  const charts = node('div',undefined,'report-charts');
  charts.append(reportSection('公告發布與更新趨勢',trend),reportSection('篩選後的級別分布',composition));
  const products = node('ul',undefined,'report-products');
  const listed = report.products.filter(entry=>Number(entry.display)>0);
  if (!listed.length) products.append(node('li','已收錄公告無符合條件的產品'));
  for (const entry of listed) {
    const item = node('li');
    item.append(node('span',entry.name),node('strong',entry.display));
    products.append(item);
  }
  const advisoryList = node('div');
  const limits = [report.detailDate ? '明細日期：'+report.detailDate : '', report.searchFiltered ? '明細已套用關鍵字篩選' : ''].filter(Boolean);
  advisoryList.append(node('p',report.detailCount + ' 則明細' + (Number.isFinite(report.uniqueCves)?' · '+report.uniqueCves+' 個不重複 CVE':'') +
    (limits.length ? ' · ' + limits.join(' · ') : ''),'report-muted'));
  if (report.rows.length) {
    const rows = report.rows.map(row => {
      const title = node('div');
      title.append(reportLink(row.title,row.url),node('small',row.cves.join('、') || row.id,'report-record-id'));
      const dates = node('div');
      dates.append(node('div','首次發布 '+formatDate(row.published)));
      if (Date.parse(row.modified)>Date.parse(row.published)) dates.append(node('div','最後更新 '+formatDate(row.modified)));
      const products = node('div', row.products.join('、') || '未提供');
      if (!row.productsVerifiedAt && row.impact !== 'Informational') products.append(node('small','分類待複核','report-record-id'));
      const risk=riskInfo(row);
      const grade=node('div',row.impact??'待確認');
      if(risk.score!==null)grade.append(node('small','CVSS '+risk.score.toFixed(1),'report-record-id'));
      if(risk.known)grade.append(node('small',risk.exploitation,'report-record-id'));
      if(risk.conflict.length)products.append(node('small','來源差異','report-record-id'));
      return [title,dates,grade,products];
    });
    advisoryList.append(table(['Cisco 公告','日期（台灣時間）','Impact','產品平台'],rows,'report-table report-overview-table'));
  }
  reportContent.append(reportSection('影響等級 · '+report.total,metrics),charts,
    reportSection('有收錄公告的產品平台',products),reportSection('公告明細',advisoryList));
  reportContent.append(node('p','首次發布或 Last Updated 落在期間即納入。每則公告只計一次。','report-muted'));
  progress.textContent = saveHint;
  saveButton.disabled = false;
  emailReport = report;
  emailMail = reportMail(report);
  emailButton.hidden = emailButton.disabled = false;
}

function ciscoText(text, base) {
  const paragraph = node('p',undefined,'report-source-text');
  let from = 0;
  for (const match of text.matchAll(/\["([^"\r\n]+)"\]/g)) {
    paragraph.append(text.slice(from,match.index));
    let link;
    try {
      const target = new URL(match[1],base);
      if (target.protocol==='https:'&&(target.hostname==='cisco.com'||target.hostname.endsWith('.cisco.com'))) link = target;
    } catch {}
    paragraph.append(link ? reportLink('Cisco 連結',link.href) : match[0]);
    from = match.index + match[0].length;
  }
  paragraph.append(text.slice(from));
  return paragraph;
}
function officialSection(label, entries, row, unavailable) {
  const section = node('section', undefined, 'report-detail');
  const {translated, pending} = languageCounts([{entries}]);
  const language = !entries.length ? (unavailable ? '待查核' : '未提供') :
    translated ? (pending ? '繁中與原文' : '繁中') : pending ? 'Cisco 原文' : '技術原文';
  const heading = node('h4', label);
  heading.append(node('small', language, 'report-locale'));
  const body = node('div', undefined, 'report-detail-body');
  for (const entry of entries) {
    const paragraph = ciscoText(entry.text, row.url);
    paragraph.lang = entry.lang;
    if (entry.lang === 'en' && translated) {
      paragraph.prepend(node('small','保留 Cisco 原文','report-language'));
    }
    body.append(paragraph);
  }
  if (!entries.length) body.append(node('p', unavailable ? '暫時無法讀取 Cisco 資料。' :
    'Cisco CSAF 未提供此欄，請參閱公告原文。', 'report-muted'));
  section.append(heading, body);
  return section;
}
function selectedAdvisory(row, details, sections, issue) {
  const article = node('article',undefined,'report-advisory');
  const heading = node('div',undefined,'report-advisory-lead');
  heading.append(node('h3',row.title),reportLink('查看 Cisco 公告原文',row.url),node('p',row.id,'report-muted'));
  heading.append(node('p','選入期間與原因　' + row.selection, 'report-muted'));
  if (issue) heading.append(node('p',issue,'report-notice'));
  if (!row.productsVerifiedAt && row.impact !== 'Informational') {
    heading.append(node('p','產品分類待複核，請以 Cisco 公告為準。','report-notice'));
  }
  const equipment = (details?.products ?? row.products).join('、') || '未提供';
  const platform = equipment === '其他' && details?.affectedName ? '其他（' + details.affectedName + '）' : equipment;
  const fields = [
    ['發布日期（台灣時間）',formatDate(details?.published ?? row.published)],
    ['最後更新（台灣時間）',formatDate(row.modified)],
    ['風險等級（Cisco SIR）',details?.impact ?? row.impact ?? '待確認'],
    ['漏洞影響範圍（影響設備）',platform]
  ];
  const metadata = table(fields.map(([label])=>label),[fields.map(([,value])=>value)],'report-table report-metadata-table');
  const scores = (details?.scores ?? row.cves.map(cve=>({cve,values:[]})))
    .map(entry=>[entry.cve,entry.values.join('、') || (details?'Cisco CSAF 未提供':'未能查核')]);
  if (!scores.length) scores.push(['未提供','未提供']);
  article.append(heading,metadata,table(['編號（CVE）','CVSS 基本分數'],scores,'report-table report-score-table'));
  for (const [key,label] of detailFields) article.append(officialSection(label,sections[key],row,!details));
  return article;
}

function sourceSections(details) {
  return Object.fromEntries(detailFields.map(([key]) => [key, sourceEntries(details?.[key])]));
}

async function loadDictionary(path) {
  try {
    const response = await fetch(path, {signal:AbortSignal.timeout(8000)});
    if (response.ok) return await response.json();
  } catch { /* The native translator and the original report remain available. */ }
  return null;
}

async function localize(groups, dictionary, machine = false) {
  return Promise.all(groups.map(async group => {
    const sections = {};
    for (const [key] of detailFields) {
      sections[key] = await Promise.all(group[key].map(async entry => {
        const result = await lookupEntry(entry, dictionary);
        return machine && result !== entry ? {...result, machine:true} : result;
      }));
    }
    return sections;
  }));
}

// This navigation lives outside the print surface. A notice may have both machine
// translation and English text, so count notices once per applicable category.
function renderReportStatus(view, sections) {
  const categories = new Map(['繁中','含機器翻譯','保留原文','缺欄','待查核'].map(label=>[label,[]]));
  sections.forEach((group,index)=>{
    const entries = Object.values(group).flat();
    if (!view.details[index]) {
      categories.get('待查核').push(index);
      return;
    }
    if (view.check.issues[index]) categories.get('缺欄').push(index);
    if (!entries.length) return;
    const machine = entries.some(entry=>entry.machine);
    const original = entries.some(entry=>entry.lang==='en');
    if (machine) categories.get('含機器翻譯').push(index);
    if (original || entries.every(entry=>entry.lang==='zxx')) categories.get('保留原文').push(index);
    if (!machine && !original && entries.some(entry=>entry.lang==='zh-Hant')) categories.get('繁中').push(index);
  });
  const summary = node('div',undefined,'status-buttons');
  const links = node('div',undefined,'status-links');
  const articles = reportContent.querySelectorAll('article');
  const jump = index => {
    const heading = articles[index].querySelector('h3');
    heading.tabIndex = -1;
    heading.focus({preventScroll:true});
    const toolbar = reportDialog.querySelector('.report-toolbar');
    const top = getComputedStyle(toolbar).position === 'sticky' ? toolbar.getBoundingClientRect().bottom : reportDialog.getBoundingClientRect().top;
    reportDialog.scrollTop += heading.getBoundingClientRect().top - top - 12;
  };
  summary.append(node('strong',view.rows.length+' 則公告 · 已取得 '+view.check.present+' / '+view.check.total+' 欄'));
  for (const [label,indices] of categories) {
    if (!indices.length) continue;
    const button = node('button',label+' '+indices.length,'button');
    button.type = 'button';
    if (indices.length > 1) button.setAttribute('aria-expanded','false');
    button.addEventListener('click',()=>{
      if (indices.length === 1) return jump(indices[0]);
      const expand = button.getAttribute('aria-expanded') !== 'true';
      for (const item of summary.querySelectorAll('[aria-expanded]')) item.setAttribute('aria-expanded','false');
      links.replaceChildren();
      if (!expand) return;
      button.setAttribute('aria-expanded','true');
      for (const index of indices) {
        const entry = node('button', (index+1)+'　'+view.rows[index].title,'button link-button');
        entry.type = 'button';
        entry.addEventListener('click',()=>jump(index));
        links.append(entry);
      }
    });
    summary.append(button);
  }
  statusBox.replaceChildren(summary,links);
  if ([...categories.values()].flat().length > view.rows.length) {
    statusBox.append(node('p','欄位完整度與翻譯狀態分開計算，同一則公告可出現在多個分類。','caption'));
  }
  statusBox.hidden = false;
}

function renderSelectedReport(view, message = '') {
  const sections = view.showTranslation ? view.translated : view.original;
  const content = [reportContent.firstElementChild];
  const {translated, pending, code} = languageCounts(view.translated);
  const mixed = view.showTranslation && pending;
  if (view.showTranslation) {
    const machine = sections.some(group => Object.values(group).some(list => list.some(entry => entry.machine)));
    const note = '繁中 '+translated+' / '+(translated+pending)+' 段。'+(machine ? '本報告含機器翻譯，請以 Cisco 原文為準。' : '繁中譯文僅供參考，請以 Cisco 原文為準。') +
      (mixed ? '尚有 ' + pending + ' 段保留英文。' : '') +
      (code ? '指令與技術資料保留原文。' : '');
    content.push(node('p', note, 'report-language'));
  }
  const {present,total,issues} = view.check;
  const missing = issues.filter(Boolean).length - view.unavailable;
  const notice = '說明、Workarounds、Fixed Software 已取得 '+present+' / '+total+' 欄。' +
    (missing ? '有 '+missing+' 則缺欄。' : '') +
    (view.unavailable ? view.unavailable+' 則官方資料待查核，已保留公告連結。' : '');
  content.push(node('p',notice,present===total ? 'report-muted' : 'report-notice'));
  content.push(...view.rows.map((row,index)=>selectedAdvisory(row,view.details[index],sections[index],issues[index])));
  reportContent.replaceChildren(...content);
  renderReportStatus(view, sections);
  retryButton.hidden = !view.unavailable;
  retryButton.disabled = false;
  retryButton.textContent = '只重試失敗的 '+view.unavailable+' 則';
  translateButton.hidden = !translated;
  translateButton.disabled = false;
  translateButton.textContent = view.showTranslation ? '切回 Cisco 原文' : '顯示繁中';
  completeButton.hidden = !pending || (translated > 0 && !view.showTranslation) || !view.native;
  completeButton.disabled = false;
  completeButton.textContent = translated ? '翻譯剩餘英文' : '翻譯成繁中';
  const status = view.showTranslation ? '繁中 ' + translated + ' / ' + (translated + pending) + ' 段。' : '';
  const info = pending && !view.native && (!translated || mixed) ? translationUnavailable : '';
  progress.textContent = (view.unavailable ? view.unavailable+' 則官方資料待查。' : '') +
    status + (message || info || saveHint);
  saveButton.disabled = false;
}

translateButton.addEventListener('click', () => {
  if (!selectedReport) return;
  selectedReport.showTranslation = !selectedReport.showTranslation;
  renderSelectedReport(selectedReport);
});

completeButton.addEventListener('click', async () => {
  const view = selectedReport;
  if (!view || completeButton.disabled) return;
  const request = new AbortController();
  const abort = () => request.abort();
  reportDialog.addEventListener('close', abort, {once:true});
  retryButton.disabled = completeButton.disabled = translateButton.disabled = saveButton.disabled = true;
  progress.textContent = '正在準備繁中翻譯…';
  let translator;
  const current = () => !request.signal.aborted && selectedReport === view && reportDialog.open;
  try {
    // Start the browser download from the user's click while activation is valid.
    translator = await globalThis.Translator.create({
      ...translationOptions, signal:request.signal,
      monitor(target) {
        target.addEventListener('downloadprogress', event => {
          if (current()) progress.textContent = '正在下載繁中語言套件 ' + Math.round(event.loaded * 100) + '%';
        });
      }
    });
    const translated = [];
    const cache = new Map();
    for (const [index, source] of view.translated.entries()) {
      if (!current()) return;
      progress.textContent = '正在翻譯第 ' + (index+1) + ' / ' + view.rows.length + ' 則公告…';
      const sections = {};
      for (const [key] of detailFields) {
        sections[key] = [];
        for (const entry of source[key]) {
          if (!cache.has(entry.text)) cache.set(entry.text, await translateEntry(entry, translator, request.signal));
          sections[key].push(cache.get(entry.text));
        }
      }
      translated.push(sections);
    }
    if (!current()) return;
    view.translated = translated;
    const counts = languageCounts(translated);
    view.showTranslation = counts.translated > 0;
    renderSelectedReport(view, counts.pending ? counts.pending + ' 段未能可靠翻譯，已保留原文。' : '');
  } catch {
    if (current()) renderSelectedReport(view, '本機翻譯未完成，可重試。尚未翻譯的段落保留原文。');
  } finally {
    translator?.destroy?.();
    reportDialog.removeEventListener('close', abort);
  }
});

async function loadSelected(view,indices,retry = false) {
  const request = new AbortController();
  const abort = () => request.abort();
  reportDialog.addEventListener('close',abort,{once:true});
  const current = () => !request.signal.aborted && selectedReport === view && reportDialog.open;
  retryButton.disabled = translateButton.disabled = completeButton.disabled = saveButton.disabled = true;
  const update = count => {
    if (current()) progress.textContent = (retry ? '正在重試失敗公告 ' : '正在查核 Cisco 公告 ') + count + ' / ' + indices.length;
  };
  update(0);
  try {
    const dictionary = view.dictionary ?? loadDictionary('./zh-Hant.json');
    const results = await loadReportBatch(view.rows,indices,request.signal,update);
    const original = results.map(item=>sourceSections(item.detail));
    view.dictionary = await dictionary;
    if (!current()) return;
    let translated = await localize(original,view.dictionary);
    if (current() && languageCounts(translated).pending) {
      view.auto ??= await loadDictionary('./zh-Hant-auto.json');
      translated = await localize(translated,view.auto,true);
    }
    if (!current()) return;
    const wasTranslated = languageCounts(view.translated).translated;
    for (const [offset,index] of indices.entries()) {
      view.details[index] = results[offset].detail;
      view.errors[index] = results[offset].error;
      view.original[index] = original[offset];
      view.translated[index] = translated[offset];
    }
    view.check = checkReport(view.details,view.errors);
    view.unavailable = view.check.retry.length;
    const counts = languageCounts(view.translated);
    if (counts.pending && !view.native) {
      try {
        const available = await globalThis.Translator?.availability(translationOptions);
        view.native = ['available','downloadable','downloading'].includes(available);
      } catch { /* The dictionaries and original text still work. */ }
    }
    if (!current()) return;
    if (!wasTranslated) view.showTranslation = counts.translated > 0;
    renderSelectedReport(view,retry ? '已重試 '+indices.length+' 則，成功 '+(indices.length-view.unavailable)+' 則。' : '');
    if (retry && retryButton.hidden) saveButton.focus({preventScroll:true});
  } catch {
    if (!current()) return;
    if (retry && view.check) renderSelectedReport(view,'重試中斷，已保留原報告。');
    else progress.textContent = '報告載入中斷，請關閉後再試。';
  } finally {
    reportDialog.removeEventListener('close',abort);
  }
}

retryButton.addEventListener('click',()=>{
  if (!selectedReport || retryButton.disabled || !selectedReport.check.retry.length) return;
  loadSelected(selectedReport,selectedReport.check.retry,true);
});

export function openSelectedReport(rows,source = '') {
  const line = [rows.length+' 則公告',source,'匯出 '+taipei.format(Date.now()),'台灣時間'].filter(Boolean).join(' · ');
  beginReport('Cisco PSIRT 勾選公告報告',line);
  selectedReport = {
    rows,details:[],errors:[],original:[],translated:[],native:false,showTranslation:false
  };
  return loadSelected(selectedReport,rows.map((_,index)=>index));
}
