import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {summarizeRequestTiming,collectRequestTimings,requestPhase} from '../request-timing.mjs';
const at=n=>new Date(Date.UTC(2026,0,1)+n*1000).toISOString();
const row=(name,start,end,extra={})=>({name,start:at(start),end:at(end),kind:'response',status:200,...extra});
const summary=rows=>summarizeRequestTiming(rows,{startedAt:at(0),completedAt:at(20)});

test('serial timing reconciles machine work and confirmation wait without calling residual time CPU',()=>{
 const r=summarizeRequestTiming([row('asr-0-0',0,5),row('cantones-english-a-schema0-0',10,15)],
  {startedAt:at(0),completedAt:at(20),waits:[{start:at(5),end:at(10)}]});
 assert.equal(r.wallSeconds,20);assert.equal(r.machineWallSeconds,15);assert.equal(r.requestSumSeconds,10);
 assert.equal(r.machineRequestUnionSeconds,10);assert.equal(r.unassignedMachineSeconds,5);assert.equal(r.peakConcurrentRequests,1);
});
test('concurrent interleaved stages use global union rather than sums of request or stage spans',()=>{
 const r=summary([row('source-review-a-schema0-0',0,10),row('cantones-english-a-schema0-0',5,15),row('asr-0-0',15,18)]);
 assert.equal(r.requestSumSeconds,23);assert.equal(r.requestUnionSeconds,18);assert.equal(r.peakConcurrentRequests,2);
 assert.equal(r.unassignedMachineSeconds,2);
 assert.equal(requestPhase('cantones-english-review-a-schema0-0'),'englishReview');
 assert.equal(requestPhase('audio-review-x-normal-0'),'sourceAudio');
});
test('unknown and invalid records remain distinct, and duplicate timing entries cannot inflate totals',()=>{
 const input=[row('source-review-a-unknown-1',0,3,{kind:'unknown-interrupted',status:null}),
  {name:'asr-pending',start:at(4),end:null,kind:'pending'},row('asr-bad',6,5),
  row('source-review-a-schema1-0',7,9,{schemaRepair:true,explicitUnknownRetry:true}),row('asr-http-1',10,11,{status:429})];
 const r=summary(input);
 assert.equal(r.completedOrInterruptedRequests,3);assert.equal(r.pendingRequests,1);assert.equal(r.excluded.length,1);
 assert.equal(r.groups.sourceReview.unknownInterrupted,1);assert.equal(r.groups.sourceReview.schemaRepairRequests,1);
 assert.equal(r.groups.asr.httpFailures,1);assert.equal(r.requestSumSeconds,6);
 assert.throws(()=>summary([input[0],input[0]]),/Duplicate/);
});
test('overlapping waits are unioned, requests clipped, invalid bounds rejected',()=>{
 const r=summarizeRequestTiming([row('asr-0-0',-5,10)],{startedAt:at(0),completedAt:at(20),waits:[{start:at(3),end:at(7)},{start:at(5),end:at(9)}]});
 assert.equal(r.excludedWaitingSeconds,6);assert.equal(r.requestSumSeconds,10);
 assert.equal(r.machineRequestUnionSeconds,4);assert.equal(r.machineWallSeconds,14);assert.equal(r.requests[0].clipped,true);
 assert.throws(()=>summarizeRequestTiming([],{startedAt:'bad',completedAt:at(3)}),/bounds/);
});
test('durable unknown archive and explicit retry are both counted, stale interrupted files and secrets are excluded',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'request-timing-'));
 try{
  const folder=path.join(dir,'requests');await fs.mkdir(folder);
  const write=(name,value)=>fs.writeFile(path.join(folder,name),JSON.stringify(value));
  await write('source-review-0-schema0-0-unknown-1.json',{at:at(0),url:'SECRET URL',apiKey:'SECRET KEY'});
  await write('source-review-0-schema0-0-unknown-1-interrupted.json',{at:at(3),elapsedMs:3000});
  await write('source-review-0-schema0-0-intent.json',{at:at(10),explicitUnknownRetry:true,url:'SECRET URL'});
  await write('source-review-0-schema0-0-response.json',{at:at(15),status:200,payload:{text:'PRIVATE TRANSCRIPT'}});
  await write('source-review-0-schema0-0-interrupted.json',{at:at(3)});
  const rows=await collectRequestTimings(dir),r=summary(rows);
  assert.equal(rows.length,2);assert.equal(r.requestSumSeconds,8);assert.equal(r.groups.sourceReview.unknownInterrupted,1);
  assert.ok(!JSON.stringify(r).includes('SECRET'));assert.ok(!JSON.stringify(r).includes('PRIVATE'));
 }finally{
  if(path.dirname(path.resolve(dir))!==path.resolve(os.tmpdir()))throw Error('Unsafe temporary cleanup');
  await fs.rm(dir,{recursive:true,force:true});
 }
});
