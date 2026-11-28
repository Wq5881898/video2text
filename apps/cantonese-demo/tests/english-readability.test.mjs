import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {validateReadableDraft,conciseEnglishForDisplay} from '../english-readability.mjs';
import {SOURCE_WARNING_POLICY} from '../source-uncertainty.mjs';
const row={id:'s1',start:0,end:4,yue:'可以跌20%，都唔出奇。',en:'It could fall by 20 percent, and that would not be surprising.'};
const candidate={id:'s1',en:'A 20 percent fall would not be surprising.',sourceQuote:row.yue,reason:'Same possible decline and lack of surprise.'};
test('readability changes preserve numerical facts and need exact source evidence',()=>{
 assert.equal(validateReadableDraft({rows:[candidate]},[row])[0].en,candidate.en);
 for(const change of [{en:'A 30 percent fall is normal.'},{sourceQuote:'Invented source'},{en:row.en}])assert.ok(validateReadableDraft({rows:[{...candidate,...change}]},[row])[0].held);
 assert.throws(()=>validateReadableDraft({rows:[]},[row]),/every ordered/);
 assert.throws(()=>validateReadableDraft({rows:[{...candidate,en:'A 20 percent fall would not be surprising at all, considering everything.'}]},[{...row,end:2,en:row.en.repeat(2)}]),/maxCharacters/);
});
test('readability requires an independent meaning audit, preserves evidence and never repeats an attempt',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cantones-readable-'));let calls=0;
 try{
  const config={translation:{model:'MiniMax-M3',apiKey:'synthetic',baseUrl:'https://unit.invalid/v1'}};
  const fetchImpl=async(url,options)=>{
   calls++;const body=JSON.parse(options.body),tool=body.tools[0].name,input=JSON.parse(body.messages[0].content[0].text);assert.equal(input.referenceIncluded,false);
   assert.equal(input.sourceWarnings[0].id,'s1');
   const result=tool==='submit_readable_english'?{rows:[candidate]}:{rows:[{id:'s1',verdict:'preserved',sourceQuote:row.yue,reason:'The possibility, numerical quantity and negation are preserved.'}]};
   return Response.json({content:[{type:'tool_use',name:tool,input:result}]});
  };
  const options={fetchImpl,runtime:{healthDir:path.join(dir,'provider-health')}};
  const project={sourceWarningPolicy:SOURCE_WARNING_POLICY,rows:[{...row,sourceIssues:[{text:'佢',reason:'Subject uncertain'}],semanticIssues:[{code:'old-audit'}]}],wholeFilmAccepted:true,qualitySummary:{criticalIssues:0,sourceGuardIssues:0}};
  const result=await conciseEnglishForDisplay(dir,config,project,project.rows,options);
  assert.equal(calls,2);assert.equal(result.rows[0].en,candidate.en);assert.equal(result.rows[0].yue,row.yue);
  assert.equal(result.rows[0].priorReadabilityEnglish,row.en);assert.equal(result.rows[0].englishAuditStale,true);
  assert.equal(result.rows[0].readabilityAttempt.humanApproved,false);assert.equal(result.wholeFilmAccepted,false);
  assert.equal(result.qualitySummary.englishAuditStale,true);assert.equal(result.qualitySummary.criticalIssues,null);
  assert.deepEqual(result.rows[0].previousEnglishSemanticIssues,[{code:'old-audit'}]);
  await conciseEnglishForDisplay(dir,config,result,result.rows,options);assert.equal(calls,2);
  const heldDir=path.join(dir,'held');
  const heldFetch=async(url,opts)=>{const body=JSON.parse(opts.body),tool=body.tools[0].name;return Response.json({content:[{type:'tool_use',name:tool,input:tool==='submit_readable_english'?{rows:[candidate]}:{rows:[{id:'s1',verdict:'uncertain',sourceQuote:row.yue,reason:'Uncertain equivalence'}]}}]});};
  const held=await conciseEnglishForDisplay(heldDir,config,project,project.rows,{fetchImpl:heldFetch,runtime:{healthDir:path.join(heldDir,'provider-health')}});
  assert.equal(held.rows[0].en,row.en);assert.equal(held.rows[0].readabilityAttempt.accepted,false);
 }finally{if(path.dirname(path.resolve(dir))!==path.resolve(os.tmpdir()))throw Error('Unexpected cleanup path');await fs.rm(dir,{recursive:true,force:true});}
});
test('exhausted formatting repairs hold the original, while unknown paid requests still pause',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cantones-readable-failure-'));
 try{
  const config={translation:{model:'MiniMax-M3',apiKey:'synthetic',baseUrl:'https://unit.invalid/v1'}},project={rows:[row]};
  const result=await conciseEnglishForDisplay(dir,config,project,[row],{maxRepairs:0,fetchImpl:async()=>Response.json({content:[{type:'text',text:'invalid JSON'}]}),runtime:{healthDir:path.join(dir,'health')}});
  assert.equal(result.rows[0].en,row.en);assert.equal(result.rows[0].readabilityAttempt.accepted,false);
  await assert.rejects(()=>conciseEnglishForDisplay(path.join(dir,'unknown'),config,project,[row],{fetchImpl:async()=>{throw Error('transport interrupted');},runtime:{healthDir:path.join(dir,'unknown-health')}}),/未知|unknown/);
 }finally{if(path.dirname(path.resolve(dir))!==path.resolve(os.tmpdir()))throw Error('Unexpected cleanup path');await fs.rm(dir,{recursive:true,force:true});}
});
