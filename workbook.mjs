// Minimal OOXML writer for the fixed reports. ZIP entries use the "store"
// method, so the browser can package the workbook without third-party code.
const encoder = new TextEncoder();
const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const types = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
const escape = value=>String(value).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g,'')
  .replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const crcTable = Uint32Array.from({length:256},(_,n)=>{
  for (let i=0;i<8;i++) n = n&1 ? (n>>>1)^0xedb88320 : n>>>1;
  return n;
});

function zip(parts) {
  const entries = [], directory = [];
  let offset = 0, size = 0;
  for (const [path,content] of parts) {
    const name = encoder.encode(path), bytes = encoder.encode(xml+content);
    let crc = 0xffffffff;
    for (const byte of bytes) crc = (crc>>>8)^crcTable[(crc^byte)&255];
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0,0x04034b50,true);
    local.setUint16(4,20,true);
    local.setUint16(12,33,true); // 1980-01-01
    local.setUint32(14,~crc,true);
    local.setUint32(18,bytes.length,true);
    local.setUint32(22,bytes.length,true);
    local.setUint16(26,name.length,true);
    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0,0x02014b50,true);
    central.setUint16(4,20,true);
    new Uint8Array(central.buffer).set(new Uint8Array(local.buffer,4),6);
    central.setUint32(42,offset,true);
    entries.push(local,name,bytes);
    directory.push(central,name);
    offset += local.byteLength+name.length+bytes.length;
    size += central.byteLength+name.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0,0x06054b50,true);
  end.setUint16(8,parts.length,true);
  end.setUint16(10,parts.length,true);
  end.setUint32(12,size,true);
  end.setUint32(16,offset,true);
  return new Blob([...entries,...directory,end],{type:types+'sheet'});
}

function styles() {
  const fonts = ['07172E','FFFFFF','0069AA','FFFFFF','07172E'].map((color,i)=>
    '<font>'+(i===1?'<b/>':i>1?'<u/>':'')+'<sz val="11"/><color rgb="FF'+color+'"/><name val="Microsoft JhengHei"/></font>');
  const fills = ['070F26','B42332','FFF19B'].map(color=>
    '<fill><patternFill patternType="solid"><fgColor rgb="FF'+color+'"/><bgColor indexed="64"/></patternFill></fill>');
  const formats = [[0,0],[1,2],[2,0],[1,3],[0,4],[3,3],[4,4]].map(([font,fill])=>
    '<xf numFmtId="0" fontId="'+font+'" fillId="'+fill+'" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1">'+
    '<alignment vertical="center" wrapText="1"/></xf>');
  return '<styleSheet xmlns="'+main+'"><fonts count="5">'+fonts.join('')+'</fonts>'+
    '<fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'+fills.join('')+'</fills>'+
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'+
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'+
    '<cellXfs count="7">'+formats.join('')+'</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
}

function relationships(items) {
  return '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+items.map(([type,target],i)=>
    '<Relationship Id="rId'+(i+1)+'" Type="'+rel+'/'+type+'" Target="'+escape(target)+'"'+
    (type==='hyperlink'?' TargetMode="External"':'')+'/>').join('')+'</Relationships>';
}

function worksheet(parts,path,{header,rows,widths,tones}) {
  const links = [], targets = [];
  const col = i=>String.fromCharCode(65+i);
  const columns = widths.map((w,i)=>'<col min="'+(i+1)+'" max="'+(i+1)+'" width="'+w+'" customWidth="1"/>');
  const content = [header,...rows].map((row,n)=>{
    const tone = tones?.[n-1];
    const style = n===0 ? 1 : tone==='updated' ? 3 : tone==='new' ? 4 : 0;
    const cells = row.map((value,i)=>{
      const address = col(i)+(n+1);
      let format = style;
      if (n && header[i]==='公告連結' && /^https:\/\/sec\.cloudapps\.cisco\.com\/security\/center\/content\/CiscoSecurityAdvisory\/cisco-sa-[a-z0-9.-]+$/i.test(value)) {
        targets.push(['hyperlink',value]);
        links.push('<hyperlink ref="'+address+'" r:id="rId'+targets.length+'"/>');
        format = style ? style+2 : 2;
        value = 'Cisco 公告';
      }
      const cell = '<c r="'+address+'" s="'+format+'"';
      if (typeof value==='number') return cell+'><v>'+value+'</v></c>';
      // Inline text never becomes a formula. Protect literal Excel escape sequences.
      const text = escape(value).replace(/_x([a-f0-9]{4})_/gi,'_x005F_x$1_');
      return cell+' t="inlineStr"><is><t xml:space="preserve">'+text+'</t></is></c>';
    });
    return '<row r="'+(n+1)+'"'+(n?'':' ht="30" customHeight="1"')+'>'+cells.join('')+'</row>';
  });
  const ref = 'A1:'+col(header.length-1)+(rows.length+1);
  parts.push(['xl/worksheets/'+path,'<worksheet xmlns="'+main+'" xmlns:r="'+rel+'">'+
    '<dimension ref="'+ref+'"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'+
    '<cols>'+columns.join('')+'</cols><sheetData>'+content.join('')+'</sheetData>'+
    (rows.length?'<autoFilter ref="'+ref+'"/>':'')+(links.length?'<hyperlinks>'+links.join('')+'</hyperlinks>':'')+'</worksheet>']);
  if (targets.length) parts.push(['xl/worksheets/_rels/'+path+'.rels',relationships(targets)]);
}

export function workbook(tables) {
  const parts = [['_rels/.rels',relationships([['officeDocument','xl/workbook.xml']])],['xl/styles.xml',styles()]];
  const refs = [], sheets = [];
  const override = (path,type)=>'<Override PartName="/xl/'+path+'" ContentType="'+types+type+'+xml"/>';
  const overrides = [override('workbook.xml','sheet.main'),override('styles.xml','styles')];
  tables.forEach((table,i)=>{
    const num = i+1, path = 'sheet'+num+'.xml';
    refs.push(['worksheet','worksheets/'+path]);
    sheets.push('<sheet name="'+escape(table.name)+'" sheetId="'+num+'" r:id="rId'+num+'"/>');
    overrides.push(override('worksheets/'+path,'worksheet'));
    worksheet(parts,path,table);
  });
  parts.push(['xl/workbook.xml','<workbook xmlns="'+main+'" xmlns:r="'+rel+'"><sheets>'+sheets.join('')+'</sheets></workbook>'],
    ['xl/_rels/workbook.xml.rels',relationships([...refs,['styles','styles.xml']])],
    ['[Content_Types].xml','<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'+
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'+
      '<Default Extension="xml" ContentType="application/xml"/>'+overrides.join('')+'</Types>']);
  return zip(parts);
}
