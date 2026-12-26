import {test} from 'node:test';
import assert from 'node:assert/strict';
import {isPdf, makeEmailDraft, mailtoUrl, reportMail} from '../email-draft.mjs';

const encoder = new TextEncoder();
const pdf = encoder.encode('%PDF-1.7\n'+ 'x'.repeat(25000)+'\n%%EOF\n');
const report = {
  period:'2026-12-14 至 2026-12-20 · 台灣時間',
  filters:['ASA','Critical','全部變更'], total:'1 則公告',detailCount:'1',
  impact:[{name:'Critical',display:'1'}],source:'本機查核',checkedAt:'2026/12/21 13:47',
  coverageThrough:'資料涵蓋至 2026-12-20 23:59:59（台灣時間）',dataBasis:'發布時封存',coverageLimited:true,warning:'共用週報待更新'
};
const mail=reportMail(report);
function decodedPart(raw,type) {
  const match=raw.match(new RegExp('Content-Type: '+type+'[^\\r\\n]*\\r\\n(?:[^\\r\\n]+\\r\\n)*\\r\\n([A-Za-z0-9+/=\\r\\n]+)\\r\\n--'));
  return Buffer.from(match[1].replace(/\s/g,''),'base64');
}
test('EML draft preserves the original PDF bytes and UTF-8 summary',async()=>{
  const raw=await makeEmailDraft(mail,pdf).text();
  assert.match(raw,/^X-Unsent: 1\r\nSubject: =\?UTF-8\?B\?/);
  assert.doesNotMatch(raw,/^(?:To|Cc|Bcc|From):/m);
  const subject=raw.match(/^Subject: ([\s\S]+?)\r\nMIME-Version:/m)[1];
  const title=[...subject.matchAll(/=\?UTF-8\?B\?([^?]+)\?=/g)].map(m=>Buffer.from(m[1],'base64').toString()).join('');
  assert.equal(title,mail.subject);
  assert.match(raw,/filename="Cisco-PSIRT-2026-12-14_2026-12-20.pdf"/);
  assert.deepEqual(decodedPart(raw,'application/pdf'),Buffer.from(pdf));
  assert.equal(decodedPart(raw,'text/plain').toString('utf8'),mail.body);
  assert.ok(mail.body.includes(report.coverageThrough));
  assert.match(mail.body,/資料版本：發布時封存/);
  assert.match(mail.body,/僅統計已收錄公告/);
  assert.doesNotMatch(mail.body,/本機查核|共用週報待更新/);
});
test('rejects incomplete, wrong-type PDF and unsafe attachment name',()=>{
  assert.ok(isPdf(pdf));
  assert.equal(isPdf(encoder.encode('not a pdf\n%%EOF')),false);
  assert.equal(isPdf(encoder.encode('%PDF-1.7\nmissing end')),false);
  assert.throws(()=>makeEmailDraft(mail,encoder.encode('not pdf')));
  assert.throws(()=>makeEmailDraft({...mail,filename:'bad"\r\nBcc:test@example.com'},pdf));
});
test('mail handler URL has no recipient, with encoded subject and body',()=>{
  const url=new URL(mailtoUrl(mail));
  assert.equal(url.protocol,'mailto:');
  assert.equal(url.pathname,'');
  assert.equal(url.searchParams.get('subject'),mail.subject);
  assert.equal(url.searchParams.get('body'),mail.body);
  assert.equal(url.searchParams.has('attachment'),false);
});
