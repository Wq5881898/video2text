import {digest} from './model-client.mjs';

export const QUALITY_STEP_POLICY='champion-candidate-quality-v1';
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const units=project=>project.rows.flatMap(r=>r.sourceUnits??[]).map(JSON.stringify);
const normalized=(text,variants)=>{
 let value=String(text).normalize('NFKC');
 for(const item of variants){
  if(typeof item.from!=='string'||!item.from||typeof item.to!=='string'||!item.evidence)throw Error('Presentation variants need explicit evidence');
  value=value.replaceAll(item.from,item.to);
 }
 return value.replace(/\s/gu,'');
};

// Evaluation only. Never use a champion transcript as generation input.
// This gate consumes review findings; it does not pretend to detect every
// semantic error from a number, text distance or passing software tests.
export function evaluateQualityStep({champion,candidate,track='yue',cases=[],presentationVariants=[],testsPassed,
 reviewedDifferences=[],confirmedNewErrors=[],performance=null,scope,notes=[]}){
 if(!scope||!['yue','en','zh'].includes(track)||!Array.isArray(champion?.rows)||!Array.isArray(candidate?.rows))throw Error('Explicit evaluation scope and tracks are required');
 const problems=[],pending=[];
 if(testsPassed!==true)problems.push('Required program checks have not passed.');
 if(champion.sourceHash!==candidate.sourceHash||!champion.sourceHash)problems.push('Source media fingerprints differ or are missing.');
 const before=units(champion),after=units(candidate);
 if(!before.length||!same(before,after)||new Set(after).size!==after.length)problems.push('Source-unit ownership is missing, duplicated or incomplete.');
 const timed=p=>p.rows.every(r=>Number.isFinite(r.start)&&Number.isFinite(r.end)&&r.start>=0&&r.end>r.start&&r.end<=p.duration+.1);
 if(!timed(champion)||!timed(candidate))problems.push('Invalid subtitle timing.');
 if(Math.abs(champion.duration-candidate.duration)>.01)problems.push('Media duration differs.');
 // Compare outer times at every shared source-unit boundary, allowing P0
 // regrouping without inventing new speech boundaries or using row counts.
 if(same(before,after)&&before.length){
  const indexed=p=>{let n=0;return p.rows.map(r=>({start:n,end:n+=(r.sourceUnits??[]).length,row:r}));};
  const a=indexed(champion),b=indexed(candidate),ends=new Set(a.map(r=>r.end));let start=0;
  for(const end of b.map(r=>r.end).filter(n=>ends.has(n))){
   const old=a.filter(r=>r.start>=start&&r.end<=end),next=b.filter(r=>r.start>=start&&r.end<=end);
   if(Math.abs(old[0].row.start-next[0].row.start)>.001||Math.abs(old.at(-1).row.end-next.at(-1).row.end)>.001)problems.push('Shared source interval timing changed.');
   start=end;
  }
 }
 const regressed=cases.filter(c=>c.before==='pass'&&c.after==='fail');
 const fixed=cases.filter(c=>c.before==='fail'&&c.after==='pass');
 const missing=cases.filter(c=>!['pass','fail'].includes(c.before)||!['pass','fail'].includes(c.after));
 if(regressed.length)problems.push('Previously accepted quality cases regressed.');
 if(confirmedNewErrors.length)problems.push('New confirmed content errors were introduced.');
 if(missing.length||!cases.length)pending.push('Known-case evaluation is incomplete.');
 const sourceText=p=>p.rows.map(r=>r[track]??'').join(' ');
 const equivalent=normalized(sourceText(champion),presentationVariants)===normalized(sourceText(candidate),presentationVariants);
 if(!equivalent){
  if(!reviewedDifferences.length||reviewedDifferences.some(d=>d.reviewed!==true||!d.evidence||!['improvement','equivalent'].includes(d.outcome)))pending.push('Changed meaning is not fully explained and reviewed.');
  if(!scope.changedDifferencesFullyCovered)pending.push('Review coverage of all changed content is unconfirmed.');
 }
 const comparable=performance?.matchedScope===true&&performance?.qualityRechecked===true&&Number.isFinite(performance.beforeMs)&&Number.isFinite(performance.afterMs)&&performance.beforeMs>0&&performance.afterMs>0;
 const faster=comparable&&performance.afterMs<performance.beforeMs;
 if(scope.requireNonRegressionLatency&&comparable&&performance.afterMs>performance.beforeMs)problems.push('Measured latency regressed in a step explicitly requiring non-regression.');
 let verdict,decision;
 if(problems.length){verdict='regression';decision='reject-candidate';}
 else if(pending.length){verdict='unresolved';decision='hold-candidate';}
 else if(fixed.length||reviewedDifferences.some(d=>d.reviewed&&d.outcome==='improvement')||faster){verdict='improvement';decision='eligible-for-baseline-review';}
 else{verdict='neutral';decision='retain-champion';}
 return {policy:QUALITY_STEP_POLICY,track,scope,verdict,decision,baselinePromotionEligible:verdict==='improvement',
  baselineAutomaticallyReplaced:false,contentEquivalent:equivalent,knownCases:{evaluated:cases.length,regressed:regressed.map(c=>c.id),fixed:fixed.map(c=>c.id),missing:missing.map(c=>c.id)},
  requiredChecksPassed:testsPassed===true,problems:[...new Set(problems)],pending,performance:{comparable:Boolean(comparable),verifiedFaster:Boolean(faster)},
  championFingerprint:digest({source:champion.sourceHash,rows:champion.rows.map(r=>[r.id,r.start,r.end,r.sourceUnits,r[track]])}),
  candidateFingerprint:digest({source:candidate.sourceHash,rows:candidate.rows.map(r=>[r.id,r.start,r.end,r.sourceUnits,r[track]])}),notes,
  limitation:'Applies only to the declared comparison scope and supplied evidence; software tests and equivalence to a working draft do not establish absolute subtitle accuracy.'};
}
