// Shared display and scheduling logic; detailed Cisco parsing is loaded on demand.
export const evidenceSchema = 3;
export function currentEvidence(row) {
  return row.evidence?.revision === row.modified ? row.evidence : null;
}
export function needsEvidence(row) {
  const e=currentEvidence(row);
  return row.impact!=='Informational' && (!e?.csaf || !e?.article || !e?.articleMode || e.schema!==evidenceSchema);
}
export function evidenceDue(row,now=Date.now()) {
  return needsEvidence(row) && !(Date.parse(currentEvidence(row)?.retryAt)>now);
}
export function evidenceCounts(rows,now=Date.now()) {
  const eligible=rows.filter(r=>r.impact!=='Informational');
  const pending=eligible.filter(needsEvidence);
  return {eligible:eligible.length,verified:eligible.length-pending.length,pending:pending.length,due:pending.filter(r=>evidenceDue(r,now)).length};
}
export function riskInfo(row) {
  const e=currentEvidence(row);
  return {
    known:['known','contains-known'].includes(e?.exploitation),
    exploitation:e?.exploitation==='contains-known'?'含已知利用個案':e?.exploitation==='known'?'已知利用':e?.exploitation==='not-reported'?'Cisco 未通報利用':'利用狀態待確認',
    score:Number.isFinite(e?.maxCvss) ? e.maxCvss : null,
    fix:e?.fixStatus==='available' ? '有修正資訊' : e?.fixStatus==='details' ? '請核對 Cisco 修正說明' : '修正狀態待確認',
    conflict:Array.isArray(e?.conflicts)?e.conflicts:[],
    evidence:e
  };
}
export function uniqueCves(rows) {
  return new Set(rows.flatMap(r=>r.cves.map(cve=>cve.toUpperCase()))).size;
}
export function riskChanges(before,after) {
  const a=riskInfo(before), b=riskInfo(after);
  const list=value=>[...new Set(value??[])].sort().join('|');
  const changes=[];
  if (a.exploitation!==b.exploitation) changes.push('利用狀態變更');
  const perCve=e=>JSON.stringify((e?.cvssByCve??[]).map(v=>[v.cve,(v.scores??[]).map(s=>[s.version,s.score]).sort()]).sort());
  if (a.score!==b.score || perCve(a.evidence)!==perCve(b.evidence)) changes.push('CVSS 變更');
  if (a.fix!==b.fix || list(a.evidence?.fixedVersions)!==list(b.evidence?.fixedVersions)||JSON.stringify(a.evidence?.fixPlan??[])!==JSON.stringify(b.evidence?.fixPlan??[])) changes.push('修正資訊變更');
  if (list(a.conflict)!==list(b.conflict) || list(a.evidence?.sourceAdditions)!==list(b.evidence?.sourceAdditions) || list(a.evidence?.unmappedNames)!==list(b.evidence?.unmappedNames)) changes.push('來源分類變更');
  if (needsEvidence(before)!==needsEvidence(after)) changes.push('查核狀態變更');
  return changes;
}
