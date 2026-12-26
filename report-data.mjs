export const timestamp = time => new Date(Date.parse(time)+8*60*60*1000).toISOString().slice(0,19).replace('T',' ');

export function csvText({header,rows}) {
  function cell(value) {
    const text = String(value);
    const safe = /^[\s\u0000-\u001f\u200b-\u200f]*[=+\-@＝＋－＠]/u.test(text) ? "'"+text : text;
    return '"'+safe.replaceAll('"','""')+'"';
  }
  return '\ufeff'+[header,...rows].map(row=>row.map(cell).join(',')).join('\r\n')+'\r\n';
}
