import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export function requestPhase(name) {
  if (name.startsWith('audio-source-candidates-')) return 'audioCandidates';
  if (name.startsWith('audio-review-')) return 'sourceAudio';
  if (name.startsWith('asr-')) return 'asr';
  if (name.startsWith('frame-inventory-')) return 'inventory';
  if (name.startsWith('source-review-')) return 'sourceReview';
  if (name.startsWith('focused-')) return 'focusedEvidence';
  if (name.startsWith('cantones-english-audit-')) return 'englishAudit';
  if (name.startsWith('cantones-english-review-')) return 'englishReview';
  if (name.startsWith('cantones-english-')) return 'english';
  return 'other';
}
const stamp = value => typeof value === 'string' ? Date.parse(value) : NaN;
function union(intervals) {
  const events = intervals.filter(([a,b])=>b>a).flatMap(([a,b]) => [[a,1],[b,-1]]).sort((a,b) => a[0]-b[0] || a[1]-b[1]);
  let active=0,peak=0,total=0,last=null;
  for (const [time,delta] of events) { if (active && last!==null) total+=time-last; active+=delta; peak=Math.max(peak,active); last=time; }
  return {ms:total,peak};
}
function subtract(intervals,removed) {
  let result=intervals;
  for (const [a,b] of removed) result=result.flatMap(([x,y]) => b<=x||a>=y ? [[x,y]] : [[x,Math.min(y,a)],[Math.max(x,b),y]].filter(([l,r])=>r>l));
  return result;
}
const round = value => Math.round(value*1000)/1000;
const quantile=(values,q)=>values.length?values.toSorted((a,b)=>a-b)[Math.ceil(values.length*q)-1]:null;

// Reads timing metadata only. Never export request bodies, URLs, credentials,
// media contents or provider output text as part of a performance report.
export async function collectRequestTimings(jobDir) {
  const folder=path.join(jobDir,'requests'),files=await fs.readdir(folder);
  const read=async file=>JSON.parse(await fs.readFile(path.join(folder,file),'utf8'));
  const exists=file=>files.includes(file),records=[];
  async function record(name,intent,stem,archived=false) {
    const response=!archived&&exists(stem+'-response.json')?await read(stem+'-response.json'):null;
    const interrupted=exists(stem+'-interrupted.json')?await read(stem+'-interrupted.json'):null;
    const interruptionCurrent=interrupted&&stamp(interrupted.at)>=stamp(intent.at);
    records.push({name,start:intent.at,end:response?.at??(interruptionCurrent?interrupted.at:null),
      status:response?.status??null,kind:response?'response':interruptionCurrent?'unknown-interrupted':'pending',
      schemaRepair:/-schema[1-9]\d*-/u.test(name),explicitUnknownRetry:intent.explicitUnknownRetry===true});
  }
  for (const file of files.filter(f=>/^[a-zA-Z0-9_-]+-intent\.json$/u.test(f))) {
    const stem=file.slice(0,-'-intent.json'.length);await record(stem,await read(file),stem);
  }
  for (const file of files.filter(f=>/^[a-zA-Z0-9_-]+-unknown-\d+\.json$/u.test(f))) {
    const stem=file.slice(0,-5);await record(stem,await read(file),stem,true);
  }
  return records;
}

export function summarizeRequestTiming(records,{startedAt,completedAt,waits=[]}) {
  const start=stamp(startedAt),end=stamp(completedAt);
  if (!Number.isFinite(start)||!Number.isFinite(end)||end<=start) throw Error('Explicit valid measurement bounds required');
  const waitIntervals=waits.map(w=>{
    const a=stamp(w.start),b=stamp(w.end);
    if(!Number.isFinite(a)||!Number.isFinite(b)||b<a)throw Error('Invalid excluded waiting interval');
    return [Math.max(start,a),Math.min(end,b)];
  }).filter(([a,b])=>b>a);
  const ids=new Set(),valid=[],excluded=[],pending=[];
  for (const r of records) {
    if (!/^[a-zA-Z0-9_-]+(?:-intent\.json)?$/u.test(r.name??'')) throw Error('Unsafe request record identifier');
    if (ids.has(r.name)) throw Error('Duplicate request record identifier');ids.add(r.name);
    const a=stamp(r.start),b=stamp(r.end);
    if (r.kind==='pending' && r.end==null && Number.isFinite(a)) { pending.push({name:r.name,start:r.start,phase:requestPhase(r.name)});continue; }
    if (!['response','unknown-interrupted'].includes(r.kind)||!Number.isFinite(a)||!Number.isFinite(b)||b<a ||
        r.kind==='response'&&(!Number.isInteger(r.status)||r.status<100||r.status>599)) { excluded.push({name:r.name,reason:'invalid timing or outcome metadata'});continue; }
    if (b<=start||a>=end) { excluded.push({name:r.name,reason:'outside measurement window'});continue; }
    valid.push({name:r.name,phase:requestPhase(r.name),start:new Date(Math.max(a,start)).toISOString(),end:new Date(Math.min(b,end)).toISOString(),
      status:r.status??null,kind:r.kind,schemaRepair:r.schemaRepair===true,explicitUnknownRetry:r.explicitUnknownRetry===true,
      clipped:a<start||b>end,interval:[Math.max(a,start),Math.min(b,end)]});
  }
  const intervals=valid.map(r=>r.interval),requestUnion=union(intervals),waiting=union(waitIntervals);
  const machineUnion=union(subtract(intervals,waitIntervals)),machineMs=end-start-waiting.ms;
  const groups={};
  for (const phase of [...new Set(valid.map(r=>r.phase))]) {
    const rows=valid.filter(r=>r.phase===phase),durations=rows.map(r=>(r.interval[1]-r.interval[0])/1000),u=union(rows.map(r=>r.interval));
    groups[phase]={requests:rows.length,successes:rows.filter(r=>r.kind==='response'&&r.status>=200&&r.status<300).length,
      httpFailures:rows.filter(r=>r.kind==='response'&&r.status>=400).length,unknownInterrupted:rows.filter(r=>r.kind==='unknown-interrupted').length,
      schemaRepairRequests:rows.filter(r=>r.schemaRepair).length,requestSumSeconds:round(durations.reduce((a,b)=>a+b,0)),requestUnionSeconds:round(u.ms/1000),
      p50Seconds:quantile(durations,.5),p95Seconds:quantile(durations,.95)};
  }
  return {measurement:{startedAt,completedAt,waitingIntervals:waits},wallSeconds:round((end-start)/1000),excludedWaitingSeconds:round(waiting.ms/1000),
    machineWallSeconds:round(machineMs/1000),completedOrInterruptedRequests:valid.length,pendingRequests:pending.length,
    requestSumSeconds:round(intervals.reduce((n,[a,b])=>n+b-a,0)/1000),requestUnionSeconds:round(requestUnion.ms/1000),
    peakConcurrentRequests:requestUnion.peak,machineRequestUnionSeconds:round(machineUnion.ms/1000),
    unassignedMachineSeconds:round((machineMs-machineUnion.ms)/1000),groups,pending,excluded,
    requests:valid.map(({interval,...r})=>({...r,seconds:round((interval[1]-interval[0])/1000)})),
    limitations:['Request time includes network transfer, provider queue and generation; these are not separated.',
      'Unassigned time is not measured CPU time; it can include local processing, unlogged work or pauses.',
      'Pending requests have no invented finish time. Archived interrupted attempts are separate from their explicit resubmissions.',
      'Sum of per-phase unions can double-count interleaved concurrent stages. Use the global union for wall-time reconciliation.',
      'Timing and structural checks do not establish subtitle accuracy or a causal local-versus-server comparison.']};
}

if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const args=process.argv.slice(2),get=key=>args[args.indexOf(key)+1];
  if(!args.includes('--job')||!args.includes('--start')||!args.includes('--end'))throw Error('Usage: node request-timing.mjs --job JOB_DIR --start ISO --end ISO [--wait START_ISO,END_ISO] [--out FILE]');
  const waits=args.flatMap((a,i)=>a==='--wait'?[args[i+1]]:[]).map(value=>{
    const pair=String(value??'').split(',');if(pair.length!==2)throw Error('Wait requires START_ISO,END_ISO');return {start:pair[0],end:pair[1]};
  });
  const result=summarizeRequestTiming(await collectRequestTimings(path.resolve(get('--job'))),{startedAt:get('--start'),completedAt:get('--end'),waits});
  if(args.includes('--out'))await fs.writeFile(path.resolve(get('--out')),JSON.stringify(result,null,2)+'\n');
  else console.log(JSON.stringify(result,null,2));
}
