import {isWeek, verifyArchive} from './archives.mjs';
import {PRODUCTS, SIR} from './catalog.mjs';
import {readSnapshot} from './cisco-listing.mjs';
import {isoStart, summarize, trendBins, weekStart} from './summary.mjs';

const validHash = id => /^[a-f0-9]{64}$/.test(id);
const fields = ['view','edition','archive','week','days','range','from','until','at','product','severity','change','sort','date','q','group','activity'];
const invalid = () => { throw new Error('Invalid shared view'); };

export function shareLink(base, state, snapshot, entry, now, includeQuery = false) {
  const id = entry?.sha256 ?? snapshot.edition;
  if (!validHash(id) || state.product === 'watched') invalid();
  const {from,until} = summarize(snapshot,state,now);
  const params = new URLSearchParams({view:'1', [entry ? 'archive' : 'edition']:id,
    week:state.week, days:state.days, from, until, at:now});
  if (state.rolling) params.set('range','rolling');
  for (const key of ['product','severity','change','sort']) if (state[key]) params.set(key,state[key]);
  if (state.product==='group') params.set('group',state.group.join('|'));
  if (state.trendMode==='first') params.set('activity','first');
  if (state.detail) params.set('date',state.detail.start);
  if (includeQuery && state.query.trim()) params.set('q',state.query.trim());
  const url = new URL(base);
  url.search = '';
  url.hash = params.toString();
  parseLink(url.hash);
  return url.href;
}

export function parseLink(hash) {
  if (hash.length > 4096) invalid();
  const params = new URLSearchParams(hash.slice(1));
  for (const key of params.keys()) if (!fields.includes(key) || params.getAll(key).length !== 1) invalid();
  const p = Object.fromEntries(params);
  const now = Number(p.at);
  const group = p.group?.split('|') ?? [];
  if ((p.product==='group') !== Boolean(group.length) || new Set(group).size!==group.length ||
      group.some(product=>!PRODUCTS.includes(product))) invalid();
  if (p.view !== '1' || !!p.edition === !!p.archive || !validHash(p.archive ?? p.edition) ||
      !isWeek(p.week) || !Number.isSafeInteger(now) || now < isoStart(p.week) || now > 8640000000000000 ||
      !['7','14','30','90'].includes(p.days) || (p.range && p.range !== 'rolling') || (p.days==='14' && p.range!=='rolling') ||
      (p.archive && (p.range || p.days !== '7' || isoStart(p.week) >= weekStart(now))) ||
      (p.product && p.product!=='group' && !PRODUCTS.includes(p.product)) || (p.severity && !SIR.includes(p.severity)) ||
      (p.activity && !['first','latest'].includes(p.activity)) || (p.change && !['首次發布','修訂'].includes(p.change)) || !['updated','risk','priority'].includes(p.sort) ||
      (p.q && (p.q.length > 250 || /[\u0000-\u001f\u007f]/.test(p.q)))) invalid();
  return {params:p,now,filters:{group,week:p.week,days:Number(p.days),rolling:p.range==='rolling',product:p.product || '',
    severity:p.severity || '',change:p.change || '',query:p.q || '',sort:p.sort,trendMode:p.activity || 'latest',detail:null}};
}

async function bytesAt(path) {
  const response = await fetch('./data/archives/'+path+'.json',{signal:AbortSignal.timeout(15000)});
  if (!response.ok) throw new Error('Missing snapshot');
  return response.arrayBuffer();
}

export async function archivedWeek(entries, week) {
  const entry = entries.find(item=>item.week === week);
  if (!entry || !isWeek(week)) invalid();
  return verifyArchive(await bytesAt(week),entry);
}

export async function publishedEdition(id) {
  if (!validHash(id)) invalid();
  const bytes = await bytesAt('editions/'+id);
  const digest = await crypto.subtle.digest('SHA-256',bytes);
  const actual = Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
  if (actual !== id) invalid();
  return {...readSnapshot(JSON.parse(new TextDecoder().decode(bytes)),{archive:true}),edition:id};
}

export async function restoreLink(hash, entries) {
  const {params:p,now,filters} = parseLink(hash);
  let archive = null, edition = null;
  if (p.archive) {
    // The old URL pins both the exact bytes and the week, independent of the current index.
    archive = entries === undefined
      ? await verifyArchive(await bytesAt(p.week),{week:p.week,sha256:p.archive},{checkDate:false})
      : await archivedWeek(entries.filter(item=>item.sha256 === p.archive),p.week);
  } else {
    edition = {snapshot:await publishedEdition(p.edition),now};
  }
  const snapshot = (archive ?? edition).snapshot;
  const view = summarize(snapshot,filters,now);
  if (String(view.from) !== p.from || String(view.until) !== p.until) invalid();
  if (p.date != null) {
    const bin = trendBins(snapshot,view,filters.days).find(b=>String(b.start) === p.date);
    if (!bin) invalid();
    filters.detail = {start:bin.start,end:bin.end};
  }
  return {archive,edition,filters,...(archive?{archiveHash:p.archive}:{})};
}
