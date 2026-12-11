import {copyFile, mkdir, readFile, writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const file = path=>new URL(path,import.meta.url);
const read = path=>readFile(file(path),'utf8');
const snapshotPath = 'data/advisories.json';
const articles = ['catalog.mjs','cisco-listing.mjs','advisory-report.mjs'];
const assets = ['styles.css','reports.css','dashboard.js','reports.js','ntt-data-logo.svg','ntt-innovation-curve.png'];

export async function buildPages(fetcher = fetch) {
  const [page, bootstrap, ...parts] = await Promise.all([
    read('ui/index.html'), read('ui/theme-bootstrap.js'), ...articles.map(read)
  ]);
  const bundle = parts.join('\n');
  const {fetchCiscoListing, fetchCiscoProductDetails, mergeCiscoListing} =
    await import('data:text/javascript;base64,' + Buffer.from(bundle).toString('base64'));
  const previous = JSON.parse(await read(snapshotPath).catch(error=>{
    if (error.code !== 'ENOENT') throw error;
    return read('seed.json');
  }));
  const listing = await fetchCiscoListing(previous,fetcher);
  const products = await fetchCiscoProductDetails(previous,listing,fetcher);
  const {report,added,revised} = mergeCiscoListing(previous,listing,products);
  if (!Array.isArray(report.rows) || !report.rows.length || !report.revisionCoverageStart) {
    throw new Error('Cisco data did not cover the reporting period');
  }

  const out = 'dist/pages/';
  await Promise.all([
    mkdir(file(out+'data/'),{recursive:true}),
    mkdir(file('data/'),{recursive:true})
  ]);
  const snapshot = JSON.stringify(report) + '\n';
  await Promise.all([
    writeFile(file(out+'index.html'), page.replace('<!-- theme-bootstrap -->','<script>'+bootstrap+'</script>')),
    writeFile(file(out+'cisco.js'),bundle),
    writeFile(file(out+'.nojekyll'),''),
    writeFile(file(out+snapshotPath),snapshot),
    ...assets.map(name=>copyFile(file('ui/'+name),file(out+name)))
  ]);
  // The checked-in snapshot keeps the weekly history across independent runs.
  await writeFile(file(snapshotPath),snapshot);
  console.log('Cisco data verified, '+report.rows.length+' advisories · '+added+' added · '+revised+' revised');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await buildPages();
