import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {arrangeEnglishDisplay} from '../english-timing.mjs';
import {ENGLISH_DISPLAY,englishDisplayRows} from '../public/english-display.mjs';
import {cantonesDelivery} from '../cantones-workflow.mjs';
import {sourceHash} from '../workflow-checks.mjs';
import {SOURCE_WARNING_POLICY} from '../source-uncertainty.mjs';

test('corrected terminology reaches display-plan selection, SRT and cached resume without another model call',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cantones-display-'));
 try{
  const texts=['這個','SMP五八','下跌，','債券','上升。'];
  const sourceTimeline=texts.map((text,i)=>({text,start:i*1.5,end:(i+1)*1.5,sourceUnits:[[0,i]]}));
  const rows=[{id:'s1',start:0,end:7.5,yue:'這個S&P 500下跌，債券上升。',
   en:'The S&P 500 stock market index fell sharply, while the bond market moved higher over the same period.',
   sourceTimeline,sourceUnits:sourceTimeline.flatMap(u=>u.sourceUnits)}];
  const project={profile:'cantones-v1',filename:'Test.mp4',duration:7.5,rows,kind:'english-draft',englishDisplayPolicy:ENGLISH_DISPLAY,
   sourceWarningPolicy:SOURCE_WARNING_POLICY,
   sourceDecision:{sourceHash:sourceHash(rows)},translationSourceHash:sourceHash(rows)};
  rows[0].sourceIssues=[{text:'市場',reason:'Market identity still uncertain'}];
  let calls=0;
  const fetchImpl=async(url,options)=>{
   calls++;
   const request=JSON.parse(options.body),input=JSON.parse(request.messages[0].content[0].text);
   assert.equal(request.tools[0].name,'select_display_plan');assert.equal(input.referenceIncluded,false);
   assert.equal(input.sourceWarnings.length,1);assert.equal(input.sourceWarnings[0].id,'s1');
   assert.ok(input.rows[0].plans.length);
   assert.ok(input.rows[0].plans.every(p=>p.parts.map(q=>q.en).join('').replace(/\s/gu,'')===rows[0].en.replace(/\s/gu,'')));
   return Response.json({content:[{type:'tool_use',name:'select_display_plan',input:{rows:input.rows.map(r=>({id:r.id,planIndex:0,reason:'Synthetic phrase-mapping test.'}))}}]});
  };
  const config={translation:{model:'MiniMax-M3',apiKey:'synthetic-key',baseUrl:'https://unit.invalid/v1'}};
  const options={fetchImpl,runtime:{healthDir:path.join(dir,'provider-health')}};
  const result=await arrangeEnglishDisplay(dir,config,project,options);
  assert.equal(calls,1);assert.ok(result.rows[0].timedCorrection);
  assert.equal(result.rows[0].en,rows[0].en);assert.equal(result.rows[0].yue,rows[0].yue);
  assert.deepEqual(result.rows[0].sourceUnits,rows[0].sourceUnits);
  const display=englishDisplayRows(result);assert.ok(display.length>1);
  const delivery=cantonesDelivery(result);
  assert.equal((delivery.content.match(/ --> /gu)??[]).length,display.length);
  assert.equal(delivery.manifest.humanFinalApproval,false);
  const resumed=await arrangeEnglishDisplay(dir,config,project,options);assert.equal(calls,1);
  assert.deepEqual(englishDisplayRows(resumed).map(r=>[r.start,r.end,r.en]),display.map(r=>[r.start,r.end,r.en]));
  await arrangeEnglishDisplay(dir,config,result,options);assert.equal(calls,1);
  const resolved=await arrangeEnglishDisplay(dir,config,{...result,rows:result.rows.map(r=>({...r,englishTimingIssue:'An earlier rejected proposal'}))},options);
  assert.equal(resolved.rows[0].englishTimingIssue,undefined);assert.equal(calls,1);
 }finally{
  if(path.dirname(path.resolve(dir))!==path.resolve(os.tmpdir()))throw Error('Refusing cleanup outside task temporary folder');
  await fs.rm(dir,{recursive:true,force:true});
 }
});
