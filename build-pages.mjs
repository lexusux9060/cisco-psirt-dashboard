import {copyFile, mkdir, readFile, writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {fetchCiscoListing, fetchCiscoProductDetails, mergeCiscoListing} from './cisco-listing.mjs';

const file = path=>new URL(path,import.meta.url);
const read = path=>readFile(file(path),'utf8');
const snapshotPath = 'data/advisories.json';
const modules = ['catalog.mjs','cisco-listing.mjs','advisory-report.mjs','summary.mjs'];
const assets = ['styles.css','reports.css','dashboard.js','reports.js','ntt-data-logo.svg','ntt-innovation-curve.png'];

export async function buildPages(fetcher = fetch) {
  const [page, bootstrap] = await Promise.all([read('ui/index.html'), read('ui/theme-bootstrap.js')]);
  const previous = JSON.parse(await read(snapshotPath).catch(error=>{
    if (error.code !== 'ENOENT') throw error;
    return read('seed.json');
  }));
  const listing = await fetchCiscoListing(previous,fetcher);
  const products = await fetchCiscoProductDetails(previous, listing, fetcher, {budgetMs: 150000});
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
    ...modules.map(name => copyFile(file(name), file(out+name))),
    writeFile(file(out+'.nojekyll'),''),
    writeFile(file(out+snapshotPath),snapshot),
    ...assets.map(name=>copyFile(file('ui/'+name),file(out+name)))
  ]);
  // The checked-in snapshot keeps the weekly history across independent runs.
  await writeFile(file(snapshotPath),snapshot);
  console.log('Cisco data verified, '+report.rows.length+' advisories · '+added+' added · '+revised+' revised');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await buildPages();
