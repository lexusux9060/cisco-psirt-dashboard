import {isWeek, makeArchive, readArchive} from './archives.mjs';
import {createHash} from 'node:crypto';
import {copyFile, mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {readSnapshot, fetchCiscoListing, fetchCiscoProductDetails, mergeCiscoListing, listingErrorMessage} from './cisco-listing.mjs';

const file = path=>new URL(path,import.meta.url);
const read = path=>readFile(file(path),'utf8');
const snapshotPath = 'data/advisories.json';
const modules = ['archives.mjs','catalog.mjs','cisco-listing.mjs','advisory-report.mjs','summary.mjs','report-data.mjs','workbook.mjs','share.mjs','email-draft.mjs','dashboard-pdf.mjs','outlook-client.mjs'];
const assets = ['styles.css','reports.css','dashboard.js','reports.js','tools.js','report-translation.mjs','zh-Hant.json','zh-Hant-auto.json','ntt-data-logo.svg','ntt-innovation-curve.png'];

async function publishArchives(report, out) {
  const dir = 'data/archives/';
  await mkdir(file(dir),{recursive:true});
  await mkdir(file(out+dir),{recursive:true});
  const candidate = makeArchive(report, (await read('VERSION')).trim());
  if (candidate) {
    readArchive(candidate,candidate.week);
    try {
      await writeFile(file(dir+candidate.week+'.json'), JSON.stringify(candidate)+'\n', {flag:'wx'});
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  const index = [];
  for (const name of (await readdir(file(dir))).sort().reverse()) {
    const week = name.slice(0,-5);
    if (!name.endsWith('.json') || !isWeek(week)) continue;
    const bytes = await readFile(file(dir+name));
    const archive = readArchive(JSON.parse(bytes),week);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    index.push({week,checkedAt:archive.snapshot.checkedAt,sha256});
    await writeFile(file(out+dir+name),bytes);
  }
  // Never silently drop or replace a previously published week.
  for (const previous of report.archives ?? []) {
    if (!index.some(entry=>entry.week === previous.week && entry.sha256 === previous.sha256)) {
      throw new Error('Missing or changed archive ' + previous.week);
    }
  }
  return index;
}

// Public editions live alongside the weekly archive. No browser cache or user
// input enters a build. Keep old bytes available to links created before an update.
async function publishEdition(report, out) {
  const dir = 'data/archives/editions/';
  await mkdir(file(dir),{recursive:true});
  await mkdir(file(out+dir),{recursive:true});
  const {archives, edition, ...snapshot} = readSnapshot(report);
  const bytes = JSON.stringify(snapshot)+'\n';
  const hash = value => createHash('sha256').update(value).digest('hex');
  const id = hash(bytes);
  try {
    await writeFile(file(dir+id+'.json'),bytes,{flag:'wx'});
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  for (const name of await readdir(file(dir))) {
    if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
    const content = await readFile(file(dir+name));
    if (hash(content)+'.json' !== name) throw new Error('Edition checksum mismatch');
    await writeFile(file(out+dir+name),content);
  }
  return id;
}

// Self-host the lazy PDF engine and a Traditional Chinese font from pinned npm packages.
const pdfAssets = {
  'pdfmake.min.js':'pdfmake/build/pdfmake.min.js',
  'pdfmake-LICENSE.txt':'pdfmake/LICENSE',
  'NotoSansTC-Regular.ttf':'@expo-google-fonts/noto-sans-tc/400Regular/NotoSansTC_400Regular.ttf',
  'NotoSansTC-LICENSE.txt':'@expo-google-fonts/noto-sans-tc/LICENSE_FONT'
};

export async function buildPages(fetcher = fetch, retryOptions = {}, dependencyRoot = file('node_modules/')) {
  const [page, bootstrap] = await Promise.all([read('ui/index.html'), read('ui/theme-bootstrap.js')]);
  const script = bootstrap.replace(/\r\n?/g, '\n');
  const hash = createHash('sha256').update(script).digest('base64');
  const html = page.replace('BOOTSTRAP_HASH', hash).replace('<!-- theme-bootstrap -->', '<script>'+script+'</script>');
  const previous = JSON.parse(await read(snapshotPath).catch(error=>{
    if (error.code !== 'ENOENT') throw error;
    return read('seed.json');
  }));
  const listing = await fetchCiscoListing(previous,fetcher,{
    onRetry:({attempt,total,delay,error})=>console.warn(listingErrorMessage(error)+'; retry '+attempt+'/'+total+' in '+delay+'ms'),
    ...retryOptions
  });
  const products = await fetchCiscoProductDetails(previous, listing, fetcher, {budgetMs: 150000});
  const {report,added,revised} = mergeCiscoListing(previous,listing,products);
  readSnapshot(report);

  const out = 'dist/pages/';
  await Promise.all([
    mkdir(file(out+'data/'),{recursive:true}),
    mkdir(file('data/'),{recursive:true})
  ]);
  report.archives = await publishArchives(report,out);
  report.edition = await publishEdition(report,out);
  const snapshot = JSON.stringify(report) + '\n';
  await Promise.all([
    writeFile(file(out+'index.html'), html),
    ...modules.map(name => copyFile(file(name), file(out+name))),
    writeFile(file(out+'.nojekyll'),''),
    copyFile(file('outlook-bridge.pyw'), file(out+'outlook-bridge.pyw')),
    writeFile(file(out+snapshotPath),snapshot),
    ...assets.map(name=>copyFile(file('ui/'+name),file(out+name))),
    ...Object.entries(pdfAssets).map(([name,source])=>copyFile(new URL(source,dependencyRoot),file(out+name)))
  ]);
  // The checked-in snapshot keeps the weekly history across independent runs.
  await writeFile(file(snapshotPath),snapshot);
  console.log('Cisco data verified, '+report.rows.length+' advisories · '+added+' added · '+revised+' revised');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await buildPages();
