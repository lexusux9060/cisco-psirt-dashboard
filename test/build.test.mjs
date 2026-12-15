import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readSnapshot } from '../cisco-listing.mjs';

test('offline Pages build verifies the release without changing the input checkout', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'psirt-release-'));
  t.after(() => rm(temp, {recursive:true, force:true}));
  await mkdir(join(temp, 'data'));
  const files = ['ui', 'build-pages.mjs', 'summary.mjs', 'catalog.mjs',
    'advisory-report.mjs', 'cisco-listing.mjs', 'data/advisories.json'];
  await Promise.all(files.map(name => cp(new URL('../' + name, import.meta.url), join(temp, name), {recursive:true})));
  const { buildPages } = await import(pathToFileURL(join(temp, 'build-pages.mjs')));
  const saved = await readFile(join(temp, 'data/advisories.json'), 'utf8');
  const report = readSnapshot(JSON.parse(saved));
  const [first] = report.rows;
  const listing = [{identifier:first.id, title:first.title, severity:first.impact,
    firstPublished:first.published, lastPublished:first.modified, cve:first.cves.join(','), totalCount:1}];
  const respond = async url => url.includes('publicationService.x')
    ? Response.json(listing) : new Response(null, {status:503});
  await assert.rejects(buildPages(async () => Response.json([])));
  assert.equal(await readFile(join(temp, 'data/advisories.json'), 'utf8'), saved);
  await buildPages(respond);
  const output = name => readFile(join(temp, 'dist/pages', name), 'utf8');
  const html = await output('index.html');
  const script = html.match(/<script>([\s\S]+?)<\/script>/)[1];
  const hash = createHash('sha256').update(script).digest('base64');
  assert.ok(html.includes("script-src 'self' 'sha256-" + hash + "'"));
  for (const asset of ['dashboard.js', 'reports.js', 'advisory-report.mjs', 'styles.css', 'reports.css']) {
    assert.ok((await output(asset)).length > 0);
  }
  const outputReport = readSnapshot(JSON.parse(await output('data/advisories.json')));
  assert.equal(outputReport.rows.length, report.rows.length);
});
