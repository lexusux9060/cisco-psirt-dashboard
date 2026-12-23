import {listingCutoff,readListingRow} from './cisco-listing.mjs';

const iso = value=>typeof value==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?$/.test(value)?value+'Z':value;
export async function openVulnListing(previous,credentials,fetcher=fetch,{full=false}={}) {
  const started=Date.now(), {cutoff}=full?{cutoff:Date.parse(previous.coverageStart+'T00:00:00+08:00')}:listingCutoff(previous,started);
  const tokenResponse=await fetcher('https://id.cisco.com/oauth2/default/v1/token',{
    method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded','Accept':'application/json'},
    body:new URLSearchParams({grant_type:'client_credentials',client_id:credentials.id,client_secret:credentials.secret}),
    signal:AbortSignal.timeout(12000)
  });
  if (!tokenResponse.ok) throw Error('OpenVuln authentication failed');
  const {access_token:token}=await tokenResponse.json();
  if (typeof token!=='string'||!token) throw Error('OpenVuln token absent');
  const rows=new Map();
  // The endpoint uses calendar dates; apply the exact checkpoint after pagination.
  for(let page=1;page<=30;page++){
    const url=new URL('https://apix.cisco.com/security/advisories/v2/all/lastpublished');
    url.search=new URLSearchParams({startDate:new Date(cutoff).toISOString().slice(0,10),endDate:new Date(started).toISOString().slice(0,10),pageIndex:String(page),pageSize:'100'});
    const response=await fetcher(url.href,{headers:{Accept:'application/json',Authorization:'Bearer '+token},signal:AbortSignal.timeout(12000)});
    if(response.status===404){
      const body=await response.json();
      if(body.errorCode==='NO_DATA_FOUND')return {rows:[...rows.values()],cutoff,checkedAt:new Date(started).toISOString(),source:'openvuln'};
      throw Error('OpenVuln page unavailable');
    }
    if(!response.ok)throw Error('OpenVuln HTTP '+response.status);
    const body=await response.json();
    const pageRows=Array.isArray(body)?body:body.advisories;
    if(!Array.isArray(pageRows)||pageRows.length>100)throw Error('OpenVuln page invalid');
    for(const item of pageRows){
      const row=readListingRow({identifier:item.advisoryId,title:item.advisoryTitle,severity:item.sir,firstPublished:iso(item.firstPublished),lastPublished:iso(item.lastUpdated),cve:item.cves});
      if(Date.parse(row.modified)<cutoff||Date.parse(row.modified)>started)continue;
      const key=row.id.toLowerCase();
      if(rows.has(key))throw Error('OpenVuln pagination duplicated an advisory');
      rows.set(key,row);
    }
    if(pageRows.length<100)return {rows:[...rows.values()],cutoff,checkedAt:new Date(started).toISOString(),source:'openvuln'};
  }
  throw Error('OpenVuln coverage could not be established');
}
export function compareListingSources(primary,secondary) {
  const cutoff=Math.max(primary.cutoff,secondary.cutoff);
  const until=Math.min(Date.parse(primary.checkedAt),Date.parse(secondary.checkedAt));
  const entries=listing=>new Map(listing.rows.filter(r=>Date.parse(r.modified)>=cutoff&&Date.parse(r.modified)<=until).map(r=>[r.id.toLowerCase(),r]));
  const a=entries(primary),b=entries(secondary);
  const different=[];
  for(const id of new Set([...a.keys(),...b.keys()])){
    const x=a.get(id),y=b.get(id);
    if(!x||!y||x.impact!==y.impact||Math.floor(Date.parse(x.published)/60000)!==Math.floor(Date.parse(y.published)/60000)||Math.floor(Date.parse(x.modified)/60000)!==Math.floor(Date.parse(y.modified)/60000)||[...x.cves].sort().join()!==[...y.cves].sort().join())different.push(id);
  }
  return {state:different.length?'difference':'verified',differences:different.slice(0,100),count:different.length};
}
