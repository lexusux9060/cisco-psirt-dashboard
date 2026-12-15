import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { languageCounts, lookupEntry, sourceEntries, translateEntry } from '../ui/report-translation.mjs';

const load = async name => JSON.parse(await readFile(new URL('../ui/' + name, import.meta.url), 'utf8'));
const manual = await load('zh-Hant.json');
const assisted = await load('zh-Hant-auto.json');
const signal = new AbortController().signal;

test('supplied zh-Hant templates have unique keys, no raw links or leftover translation tokens', () => {
  const dictionary = {...manual, ...assisted};
  assert.equal(Object.keys(dictionary).length, Object.keys(manual).length + Object.keys(assisted).length);
  for (const [hash, text] of Object.entries(dictionary)) {
    assert.match(hash, /^[a-f0-9]{64}$/);
    assert.match(text, /\p{Script=Han}/u);
    assert.doesNotMatch(text, /https?:\/\/|ZXQ|QXZ|\uFFFD/i);
    const indices = [...text.matchAll(/\{(\d+)\}/g)].map(m => Number(m[1])).sort((a,b) => a-b);
    assert.deepEqual(indices, indices.map((_,i) => i));
  }
});

test('workaround negation is preserved and a revision cannot inherit an older translation', async () => {
  const [negative, positive] = sourceEntries(['There are no workarounds that address this vulnerability.\r\n\r\nThere are workarounds that address this vulnerability.']);
  assert.deepEqual(await lookupEntry(negative, manual), {lang:'zh-Hant',text:'目前沒有可解決此漏洞的暫時因應措施。'});
  assert.equal(await lookupEntry(positive, manual), positive);
  assert.equal(await lookupEntry(negative, null), negative);
  assert.deepEqual(sourceEntries(undefined), []);
});

test('only the links in the current source paragraph are restored', async () => {
  const [entry] = sourceEntries(['See the fixed releases ["#fs"] and products ["#vp"].']);
  const key = createHash('sha256').update(entry.text).digest('hex');
  const expected = await lookupEntry(entry,{[key]:'產品 {1}、修正版本 {0}'});
  assert.equal(expected.text,'產品 ["#vp"]、修正版本 ["#fs"]');
  for (const text of ['修正版本 {0}', '修正版本 {0} {0}', '版本 {2} {1}']) {
    assert.equal(await lookupEntry(entry,{[key]:text}), entry);
  }
});

test('native translation protects products, CVE, releases and links, excludes commands', async () => {
  const [entry,cli,block] = sourceEntries(['Cisco ASA fixes CVE-2026-12345 in 9.16.4.70 ["#fs"].',
    'device# show version', 'ipv4 access-list EXAMPLE\n ! keep the sample unchanged']);
  const tr = {translate:async s => s.replace('fixes', '修正').replace(' in ', ' 版本 ')};
  const zh = await translateEntry(entry, tr, signal);
  assert.equal(zh.text,'Cisco ASA 修正 CVE-2026-12345 版本 9.16.4.70 ["#fs"].');
  assert.equal(zh.machine,true);
  assert.deepEqual(languageCounts([{summary:[zh], workarounds:[cli,block], fixedSoftware:[entry]}]),
    {translated:1, code:2, pending:1});
  assert.equal(await translateEntry(cli, tr, signal), cli);
  assert.equal(await translateEntry(block, tr, signal), block);
});

test('incomplete or unverifiable translation retains the whole source paragraph', async () => {
  const [entry] = sourceEntries(['Update to 3.13.3-118.']);
  for (const output of ['已更新。','版本 2.0','版本 ZXQ1QXZ','版本 zxqxz','版本 ZXQ0QXZ ZXQ0QXZ',
    '已发布 ZXQ0QXZ','Untranslated ZXQ0QXZ','請參閱 https://invalid.example/ ZXQ0QXZ']) {
    assert.equal(await translateEntry(entry,{translate:async()=>output},signal),entry);
  }
  assert.equal(await translateEntry(entry,{translate:async()=>{throw Error('unavailable');}},signal),entry);
  await assert.rejects(translateEntry(entry,{},AbortSignal.abort()),{name:'AbortError'});
});
