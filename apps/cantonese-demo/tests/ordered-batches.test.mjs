import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {orderedBatches} from '../ordered-batches.mjs';
import {modelTool} from '../model-client.mjs';
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};

test('bounded scheduling preserves source order even when the second batch finishes first',async()=>{
 const a=deferred(),second=deferred(),events=[];let active=0,peak=0;
 const run=orderedBatches(['a','b','c'],2,async(value,index,{assertOpen})=>{
  assertOpen();active++;peak=Math.max(peak,active);
  if(value==='a')await a.promise;
  if(value==='b')second.resolve();
  active--;return value+index;
 },async(count,total,index)=>{events.push(index);});
 await second.promise;a.resolve();
 assert.deepEqual(await run,['a0','b1','c2']);assert.equal(peak,2);
 assert.deepEqual(events.toSorted(),[0,1,2]);assert.equal(new Set(events).size,3);
});
test('first failure stops new batches, drains active work and preserves its completed result',async()=>{
 const started=deferred(),release=deferred(),failure=Error('provider stopped'),seen=[],saved=[];
 const run=orderedBatches(['a','b','never'],2,async(value)=>{
  seen.push(value);if(value==='a'){await started.promise;throw failure;}
  started.resolve();await release.promise;return 'completed-in-flight';
 },async(count,total,index,result)=>saved.push({index,result}));
 // The first worker records its error before the other active worker completes.
 await new Promise(resolve=>setImmediate(resolve));release.resolve();
 await assert.rejects(run,e=>e===failure);
 assert.deepEqual(seen,['a','b']);assert.deepEqual(saved,[{index:1,result:'completed-in-flight'}]);
});
test('later stages see a closed gate and serial mode never overlaps batches',async()=>{
 const started=deferred(),release=deferred();let later=0;
 const run=orderedBatches(['a','b'],2,async(value,index,{assertOpen})=>{
  if(value==='a'){await started.promise;throw Error('stop');}
  started.resolve();await release.promise;assertOpen();later++;
 });
 await new Promise(resolve=>setImmediate(resolve));release.resolve();
 await assert.rejects(run,/stop/);assert.equal(later,0);
 let active=0,peak=0;
 assert.deepEqual(await orderedBatches([1,2,3],1,async value=>{active++;peak=Math.max(peak,active);await Promise.resolve();active--;return value;}),[1,2,3]);
 assert.equal(peak,1);await assert.rejects(orderedBatches([],3,async()=>{}),/concurrency/);
});
test('closed request gate prevents schema-repair intent creation and does not fabricate an unknown paid request',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'batch-gate-'));
 try{
  let checks=0,calls=0;
  await assert.rejects(modelTool(dir,'batch',{apiKey:'synthetic',model:'MiniMax-M3',baseUrl:'https://unit.invalid'},{
   prompt:'same',input:{},tool:{name:'submit',input_schema:{}},maxRepairs:1,
   beforeRequest:()=>{if(++checks===2)throw Error('scheduler stopped');},
   fetchImpl:async()=>{calls++;return Response.json({content:[{type:'tool_use',name:'submit',input:{}}]});},
   validate:()=>{throw Error('needs schema repair');},
   runtime:{healthDir:path.join(dir,'health')}
  }),/scheduler stopped/);
  assert.equal(calls,1);
  const files=await fs.readdir(path.join(dir,'requests'));assert.ok(files.some(f=>f.includes('schema0-0-response')));
  assert.ok(!files.some(f=>f.includes('schema1')||f.includes('interrupted')));
 }finally{
  if(path.dirname(path.resolve(dir))!==path.resolve(os.tmpdir()))throw Error('Unsafe cleanup');
  await fs.rm(dir,{recursive:true,force:true});
 }
});
