import {test} from 'node:test';
import assert from 'node:assert/strict';
import {dayMs, isoStart, refreshChanges, selectionCounts, summarize, trendBins, withDetails, updateTrendHits} from '../summary.mjs';

const week = '2026-12-07';
const start = isoStart(week);
const now = start + 8*dayMs;
const date = days => new Date(start + days*dayMs).toISOString();
const row = (id, first, last=first, impact='High') => ({
  id, title:'Cisco ' + id, products:['IOS-XE'], impact, cves:[],
  published:date(first), modified:date(last)
});
const data = {
  coverageStart:'2026-08-01', revisionCoverageStart:'2026-08-01',
  coveredThrough:date(8), revisionCoveredThrough:date(8),
  rows:[row('a',1,3,'Critical'), row('b',-3,3), row('c',4), row('d',-10,4), row('e',-19,-18)]
};
const filters = {days:7,week,query:'',sort:'risk'};
const get = fields => summarize(data,{...filters,...fields},now);

test('search reuses sorted period data and updates hits outside the pinned detail bucket',()=>{
  const base=get({});
  const bins=trendBins(data,base,7);
  const detail=bins[3];
  const searched=withDetails(base,{...filters,query:'cisco c',detail});
  for (const key of ['impact','products','selected','ordered']) assert.equal(searched[key],base[key]);
  assert.deepEqual(searched.matching,[]);
  assert.equal(searched.detailBase,2);
  updateTrendHits(bins,searched);
  assert.deepEqual(bins.map(b=>b.hits),[0,0,0,0,1,0,0]);
  assert.deepEqual(bins.map(b=>b.n),[0,0,0,2,2,0,0]);
  updateTrendHits(bins,base);
  assert.deepEqual(bins.map(b=>b.hits),bins.map(b=>b.n));
});

test('drill uses chart attribution without recounting a first release twice',()=>{
  const weekView = get({});
  const bins = trendBins(data,weekView,7);
  assert.deepEqual(bins.map(b=>b.n),[0,0,0,2,2,0,0]);
  const detail = bins[3];
  assert.equal(detail.first,1);
  assert.equal(detail.revised,1);
  const results = get({detail});
  assert.deepEqual(results.matching.map(x=>x.id),['a','b']);
  assert.equal(results.matching[0].change,'首次發布');
  assert.deepEqual(results.impact,weekView.impact);
  assert.deepEqual(results.products,weekView.products);
  const clear = get({detail,severity:'Critical',product:'IOS-XE',query:'other'});
  assert.deepEqual([clear.allCount,clear.selected.length,clear.matching.length],[4,1,0]);
  assert.equal(get({detail,query:'IOS XE'}).matching.length,2);
});

test('30 and 90 day trends clip partial weeks and points match their lists',()=>{
  for (const days of [30,90]) {
    const view = get({days});
    const bins = trendBins(data,view,days);
    assert.equal(bins[0].start,view.from);
    assert.equal(bins.at(-1).end,view.until);
    assert.equal(bins.reduce((total,b)=>total+b.n,0),view.selected.length);
    bins.forEach((detail,i)=>{
      assert.equal(get({days,detail}).matching.length,detail.n);
      if (i) assert.equal(bins[i-1].end,detail.start);
    });
  }
});

test('quick 7, 14, 30 and 90 day ranges use the latest verified Taipei calendar days',()=>{
  const check = start+8*dayMs+10*3600000;
  const snapshot = {...data,coveredThrough:new Date(check).toISOString(),revisionCoveredThrough:new Date(check).toISOString()};
  for (const days of [7,14,30,90]) {
    const state = {...filters,week:'2026-11-30',days,rolling:true};
    const result = summarize(snapshot,state,check+20*3600000);
    assert.equal(result.until,check);
    assert.equal(result.from,start+(9-days)*dayMs);
    const bins = trendBins(snapshot,result,days);
    assert.equal(bins[0].start,result.from);
    assert.equal(bins.at(-1).end,result.until);
    assert.equal(bins.reduce((total,b)=>total+b.n,0),result.selected.length);
    if(days<=14)assert.equal(bins.length,days);
  }
  assert.equal(get({}).from,start,'historical weekly view stays Monday to Sunday');
  const stale = summarize({...snapshot,revisionCoveredThrough:date(6)}, {...filters,days:7,rolling:true},check);
  assert.equal(stale.until,start+6*dayMs,'do not imply coverage past the last verified revision check');
});

test('rolling partial-day comparison uses the same local time in the previous calendar interval',()=>{
  const check=start+8*dayMs+10*3600000, cutoff=new Date(check).toISOString();
  const snapshot={...data,coveredThrough:cutoff,revisionCoveredThrough:cutoff,rows:[
    row('old-before',-6),row('prior-match',-5),row('prior-last',1),row('current',3)
  ]};
  const result=summarize(snapshot,{...filters,days:7,rolling:true},check);
  assert.equal(result.from,start+2*dayMs);
  assert.equal(result.impact.find(item=>item.name==='High').delta,'較前期 -1');
});

test('change list distinguishes revisions moved out of the period and ignores ID case',()=>{
  const previous = new Map(data.rows.map(r=>[r.id,r]));
  const changes = refreshChanges(previous,[row('B',-3,7),row('a',1,7),row('new',6),row('c',4)],get({}));
  assert.deepEqual(changes.map(c=>[c.row.id,Boolean(c.prior),c.moved]),[
    ['B',true,true],['a',true,false],['new',false,false]
  ]);
  assert.deepEqual(refreshChanges(previous,data.rows,null),[]);
});

test('page, other matching pages and hidden selections are disjoint',()=>{
  const selected = new Map([['a',{}],['d',{}],['e',{}]]);
  const view = get({});
  assert.deepEqual(selectionCounts(selected,view.matching.slice(0,1),view.matching),{page:1,other:1,outside:1});
  assert.deepEqual(selectionCounts(selected,[],[]),{page:0,other:0,outside:3});
});

test('trend preview applies the same search as the list without pinning every date to the current detail',()=>{
  for (const days of [7,30,90]) {
    for (const query of ['Cisco a','IOS XE','no-match','d','']) {
      const base = get({days,query});
      const bins = trendBins(data,base,days);
      assert.equal(bins.reduce((sum,b)=>sum+b.hits,0),base.matching.length);
      for (const detail of bins) {
        const drilled = get({days,query,detail});
        assert.equal(drilled.matching.length,detail.hits);
        assert.equal(get({days,detail}).matching.length,detail.n);
        assert.deepEqual(trendBins(data,drilled,days),bins);
      }
    }
  }
});

test('risk, product and empty searches keep different counts and an incomplete baseline stays unknown',()=>{
  const scoped = get({severity:'Critical',product:'IOS-XE',query:'Nexus'});
  assert.deepEqual([scoped.allCount,scoped.selected.length,scoped.matching.length],[4,1,0]);
  const narrow = summarize({...data,revisionCoverageStart:week},filters,now);
  assert.equal(narrow.complete,true);
  assert.equal(narrow.priorComplete,false);
  assert.ok(narrow.impact.every(row=>row.delta==='前期資料待核對'));
});
