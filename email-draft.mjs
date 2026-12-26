// Build a local, unsigned MIME message. There is no recipient or automatic send.
const encoder = new TextEncoder();

function base64(bytes) {
  // Chunk in multiples of three so padding occurs only at the end.
  const encoded = [];
  for (let offset=0; offset<bytes.length; offset+=24576) {
    encoded.push(btoa(String.fromCharCode(...bytes.subarray(offset,offset+24576))));
  }
  return encoded.join('');
}

function transfer(bytes) {
  return base64(bytes).match(/.{1,76}/g)?.join('\r\n') ?? '';
}

function encodedSubject(value) {
  const words = [];
  let chunk = '';
  for (const char of value.replace(/[\r\n]/g,' ')) {
    if (encoder.encode(chunk+char).length>42) {
      words.push(chunk);
      chunk = '';
    }
    chunk += char;
  }
  if (chunk) words.push(chunk);
  return words.map(word=>'=?UTF-8?B?'+base64(encoder.encode(word))+'?=').join('\r\n ');
}

export function reportMail(report) {
  const dates = report.period.match(/\d{4}-\d{2}-\d{2}/g) ?? [];
  const suffix = dates.length>=2 ? dates.slice(0,2).join('_') : 'report';
  const subject = 'Cisco PSIRT 安全公告週報'+(dates.length>=2?' '+dates[0]+' 至 '+dates[1]:'');
  const body = [
    '您好，', '', '附件為 Cisco PSIRT 儀表板 PDF 報告，請參閱。',
    '統計期間：'+report.period,
    '篩選條件：'+report.filters.join(' · '),
    '符合篩選：'+report.total+'，明細 '+report.detailCount+' 則',
    'Impact：'+report.impact.map(entry=>entry.name+' '+entry.display).join(' / '),
    ...(report.coverageThrough?[report.coverageThrough]:[]),
    ...(report.dataBasis?['資料版本：'+report.dataBasis]:[]),
    ...(report.coverageLimited?['僅統計已收錄公告，未確認不代表 0 則。']:[]),
    '', 'Cisco PSIRT Dashboard：https://lexusux9060.github.io/cisco-psirt-dashboard/',
    '', '謝謝。'
  ].join('\r\n');
  return {subject,body,filename:'Cisco-PSIRT-'+suffix+'.pdf'};
}

export function isPdf(bytes) {
  if (!bytes || bytes.length<10) return false;
  const decode = part=>new TextDecoder('ascii').decode(part);
  return decode(bytes.subarray(0,5))==='%PDF-' &&
    decode(bytes.subarray(Math.max(0,bytes.length-4096))).includes('%%EOF');
}

export function makeEmailDraft(mail, bytes) {
  if (!isPdf(bytes)) throw new Error('Invalid PDF');
  if (!/^Cisco-PSIRT-[0-9a-z_-]+\.pdf$/i.test(mail.filename)) throw new Error('Invalid attachment filename');
  const boundary = 'psirt-'+crypto.randomUUID();
  const content = [
    'X-Unsent: 1',
    'Subject: '+encodedSubject(mail.subject),
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="'+boundary+'"',
    '',
    '--'+boundary,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    transfer(encoder.encode(mail.body)),
    '--'+boundary,
    'Content-Type: application/pdf; name="'+mail.filename+'"',
    'Content-Disposition: attachment; filename="'+mail.filename+'"',
    'Content-Transfer-Encoding: base64',
    '',
    transfer(bytes),
    '--'+boundary+'--',
    ''
  ];
  return new Blob([content.join('\r\n')],{type:'message/rfc822'});
}

export function mailtoUrl(mail) {
  return 'mailto:?subject='+encodeURIComponent(mail.subject)+'&body='+encodeURIComponent(mail.body);
}
