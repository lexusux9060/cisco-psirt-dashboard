import test from 'node:test';
import assert from 'node:assert/strict';
import {devicePlatforms, parseInventory} from '../devices.mjs';

const header='platform,version,model';

test('CSV 支援 UTF-8 BOM、空白列、CRLF、引號與多行欄位',()=>{
  const csv='\ufeff\r\n'+header+'\r\n\r\nasa,9.20.3.4,\r\nIOS-XE,17.12.4,"Catalyst, ""9300""\r\n備註"\r\n';
  assert.deepEqual(parseInventory(csv),[
    {platform:'ASA',version:'9.20.3.4',model:''},
    {platform:'IOS-XE',version:'17.12.4',model:'Catalyst, "9300"\r\n備註'},
  ]);
});

for(const [name,row,reason] of [
  ['不支援的平台','Other,17.12.4,',/不支援.*平台/],
  ['缺少平台',',17.12.4,',/未填寫.*平台/],
  ['無效版本','ASA,wrong,',/版本.*無效/],
  ['型號過長','ASA,9.20.3.4,'+'a'.repeat(121),/型號.*120/],
])test(`CSV 以實體列號回報${name}`,()=>{
  const csv=[header,'','IOS-XE,17.12.4,"Catalyst', '', '9300"',' ',row,''].join('\r\n');
  assert.throws(()=>parseInventory(csv),error=>/第 7 列/.test(error.message)&&reason.test(error.message));
});

test('CSV 回報多行欄位所屬列與未閉合引號的起始列',()=>{
  assert.throws(()=>parseInventory('\n'+header+'\nASA,wrong,"型號\n第二行"'),/第 3 列.*版本.*無效/);
  assert.throws(()=>parseInventory(header+'\n\nASA,9.20.3.4,"未結束\n'),/第 3 列.*引號不完整/);
});

test('CSV 維持可選 model 欄位、設備數量及大小限制',()=>{
  const list=Array.from({length:100},(_,i)=>`${devicePlatforms[0]},17.12.${i+1}`);
  const csv=['platform,version',...list].join('\n');
  assert.equal(parseInventory(csv).length,100);
  assert.equal(parseInventory(csv)[0].model,'');
  assert.throws(()=>parseInventory(csv+'\nASA,9.20.3.4'),/最多匯入 100/);
  assert.throws(()=>parseInventory(' '.repeat(128001)),/CSV 檔案太大/);
});
