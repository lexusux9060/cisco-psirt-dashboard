import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import * as summary from '../summary.mjs';

const now=Date.parse('2026-12-24T04:30:00Z');
const snapshot={coverageStart:'2026-09-07',revisionCoverageStart:'2026-09-07',coveredThrough:'2026-12-24T04:00:00Z',revisionCoveredThrough:'2026-12-24T03:00:00Z',rows:[]};
const range={start:'2026-11-29',end:'2026-12-02'};

test('calendar ranges include both Taipei dates and reject normalized or reversed dates',()=>{
  assert.deepEqual(summary.calendarPeriod(range),{from:Date.parse('2026-11-28T16:00:00Z'),until:Date.parse('2026-12-02T16:00:00Z'),days:4});
  for(const invalid of [{...range,start:'2026-11-31'},{...range,end:'2026-11-28'},{...range,end:'2026-1-2'}])assert.equal(summary.calendarPeriod(invalid),null);
});

test('the year lookback includes the anniversary across a leap day in Taipei',()=>{
  assert.equal(summary.yearHistoryStart(Date.parse('2024-03-01T00:05:00+08:00')),'2023-03-01');
  assert.equal(summary.yearHistoryStart(Date.parse('2025-03-01T00:05:00+08:00')),'2024-02-29');
});

test('custom range keeps its start, clamps the current day, and compares an equal elapsed period',()=>{
  const state={week:'2026-12-21',days:4,rolling:false,query:'',range};
  const result=summary.summarize(snapshot,state,now);
  assert.equal(result.from,summary.isoStart(range.start));
  assert.equal(result.until,summary.isoStart('2026-12-03'));
  assert.equal(result.complete,true);
  const today=summary.summarize(snapshot,{...state,range:{start:'2026-12-24',end:'2026-12-24'}},now);
  assert.equal(today.from,summary.isoStart('2026-12-24'));
  assert.equal(today.until,now);
  assert.equal(today.complete,false);
});

test('an exact historical Monday–Sunday maps to a weekly archive key, not partial weeks',()=>{
  assert.equal(summary.calendarWeek({start:'2026-12-14',end:'2026-12-20'}),'2026-12-14');
  assert.equal(summary.calendarWeek({start:'2026-12-14',end:'2026-12-19'}),null);
  assert.equal(summary.calendarWeek({start:'2026-12-15',end:'2026-12-21'}),null);
});

test('calendar replaces history dropdowns and search controls share one toolbar',async()=>{
  const html=await readFile(new URL('../ui/index.html',import.meta.url),'utf8');
  assert.doesNotMatch(html,/<select[^>]+id="(?:week|archive)"/);
  assert.match(html,/id="period-open"[^>]+aria-controls="period-dialog"/);
  assert.match(html,/<dialog id="period-dialog"/);
  assert.match(html,/id="records-tools"[\s\S]*id="search"[\s\S]*id="sort"[\s\S]*id="record-count"[\s\S]*id="detail-limits"/);
});
