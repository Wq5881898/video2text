import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {focusedEvidencePlan,propagateSameVideoSpelling,runFocusedSourceEvidence,focusedProposals,validateFocusedDecisions} from '../focused-source-evidence.mjs';
import {scanTerminology} from '../terminology-review.mjs';
import {runProcess} from '../pipeline.mjs';
import {digestFile} from '../model-client.mjs';
import {pendingSourceWarnings} from '../source-uncertainty.mjs';
const lexicon=JSON.parse(await fs.readFile(new URL('../financial-error-lexicon.json',import.meta.url),'utf8'));
const row=(id,yue,start)=>({id,yue,start,end:start+4,sourceUnits:[[0,start]],sourceIssues:[]});

test('focused evidence prioritizes required rules and unit conflicts without reference locations',()=>{
 const rows=[row('a','consumer stable派息股票。',80),row('b','S M P系跌咗。',20),
  {...row('c','指數升咗三十二點五個percent。',140),sourceIssues:[{text:'percent',reason:'點數及百分比單位衝突。',action:'requires-review'}]},row('d','普通一句。',200)];
 const plan=focusedEvidencePlan(rows,lexicon,{maxRows:2});
 assert.deepEqual(plan.targets.map(r=>r.rowId),['b','a']);assert.deepEqual(plan.deferred.map(r=>r.rowId),['c']);
 assert.equal(focusedEvidencePlan([row('causal','之前嘅地產板塊因為息口向下跌開始表現好。',0)],lexicon).targets.length,0);
});

test('same-video propagation is spelling-only, traceable, pending and explicitly enabled per rule',()=>{
 const rows=[row('earlier','consumer stable派息股票升2%。',10),row('later','Consumer Staples股票。',100)];
 const proof={rowId:'later',ruleId:'consumer-staples',change:{frameIds:['f1'],evidenceDecision:{accept:true,evidence:{valueRole:'identity',frameSha256:'hash',frameTime:100,frameId:'f1'}}}};
 const result=propagateSameVideoSpelling(rows,lexicon,[proof]);
 assert.equal(result[0].yue,'Consumer Staples派息股票升2%。');assert.equal(result[0].focusedEvidenceChanges[0].basis,'same-video-entity');
 assert.equal(result[0].focusedEvidenceChanges[0].evidenceFromRowId,'later');assert.equal(result[0].sourceIssues[0].action,'requires-review');
 assert.deepEqual([result[0].start,result[0].end,result[0].sourceUnits],[rows[0].start,rows[0].end,rows[0].sourceUnits]);
 assert.equal(propagateSameVideoSpelling(rows,{...lexicon,rules:lexicon.rules.map(r=>({...r,allowSameVideoSpelling:false}))},[proof])[0].yue,rows[0].yue);
 assert.equal(propagateSameVideoSpelling(rows,lexicon,[])[0].yue,rows[0].yue);
});

test('context-qualified terms keep their nominated correction even when stock wording is in the next cue',()=>{
 const rows=[row('term','consumer stable',10),row('context','股票同healthcare。',14)];
 const findings=scanTerminology(rows,lexicon);
 assert.equal(focusedProposals(rows[0],lexicon).length,0);
 assert.equal(focusedProposals(rows[0],lexicon,{findings}).length,1);
 const proof={rowId:'elsewhere',ruleId:'consumer-staples',change:{frameIds:['f1'],evidenceDecision:{accept:true,evidence:{valueRole:'identity',frameSha256:'hash',frameTime:100,frameId:'f1'}}}};
 assert.equal(propagateSameVideoSpelling(rows,lexicon,[proof])[0].yue,'Consumer Staples');
});

test('empty focused work produces a reusable checkpoint without media or model requests',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'focused-empty-'));
 try{
  const rows=[row('a','普通一句。',0)],media={sourceVideoSha256:'empty-source'};
  const first=await runFocusedSourceEvidence(dir,{},rows,lexicon,media,async()=>{});
  const second=await runFocusedSourceEvidence(dir,{},rows,lexicon,media,async()=>{});
  assert.deepEqual(first,second);assert.equal(first.proposals.length,0);assert.equal(first.humanConfirmed,false);
  await assert.rejects(()=>runFocusedSourceEvidence(dir,{},rows,lexicon,{sourceVideoSha256:'changed-source'},async()=>{}),/differs/);
 }finally{if(path.dirname(path.resolve(dir))!==path.resolve(os.tmpdir()))throw Error('Unexpected cleanup path');await fs.rm(dir,{recursive:true,force:true});}
});

test('real crop extraction with a simulated model yields traceable pending corrections and cached resume',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'focused-crops-'));
 try{
  const config={ffmpeg:process.env.FFMPEG_PATH||'ffmpeg',translation:{apiKey:'fake',baseUrl:'https://unit.invalid/v1',model:'MiniMax-M3'}};
  const source=path.join(dir,'source.mp4');await runProcess(config.ffmpeg,['-v','error','-y','-f','lavfi','-i','color=c=blue:s=320x180:d=4','-c:v','libx264',source]);
  const rows=[row('a','S M P系跌咗。',1)],media={sourcePath:source,sourceVideoSha256:await digestFile(source),duration:4};let calls=0;
  const fetchImpl=async(url,options)=>{
   calls++;const body=JSON.parse(options.body),input=JSON.parse(body.messages[0].content[0].text),frame=input.views.find(v=>v.kind==='full');
   assert.equal(body.tools[0].name,'submit_focused_evidence');assert.equal(input.referenceIncluded,false);assert.equal(input.priorEnglishIncluded,false);
   assert.equal(body.messages[0].content.filter(c=>c.type==='image').length,5);
   return Response.json({content:[{type:'tool_use',name:'submit_focused_evidence',input:{decisions:[{proposalId:input.proposals[0].proposalId,verdict:'supported',frameId:frame.id,observedText:'SPX',sourceObject:'S&P 500',frameObject:'SPX',valueRole:'identity',legibility:'clear',reason:'Synthetic chart identity for adapter test.'}]}}]});
  };
  const output=await runFocusedSourceEvidence(dir,config,rows,lexicon,media,async()=>{},{fetchImpl});
  assert.equal(output.rows[0].yue,'S&P 500系跌咗。');assert.equal(rows[0].yue,'S M P系跌咗。');
  assert.ok(pendingSourceWarnings({rows:output.rows}).length);assert.equal(output.humanConfirmed,false);
  for(const f of output.proposals[0].frames)assert.equal(await digestFile(path.join(dir,'frames',f.id+'.jpg')),f.sha256);
  await runFocusedSourceEvidence(dir,config,rows,lexicon,media,async()=>{},{fetchImpl});assert.equal(calls,1);
  await fs.appendFile(source,'changed');await assert.rejects(()=>runFocusedSourceEvidence(dir,config,rows,lexicon,media,async()=>{},{fetchImpl}),/bytes changed/);
 }finally{if(path.dirname(path.resolve(dir))!==path.resolve(os.tmpdir()))throw Error('Unexpected cleanup path');await fs.rm(dir,{recursive:true,force:true});}
});

test('model decisions cannot rewrite adjacent amounts even when extra replacement fields are returned',()=>{
 const source=row('a','S M P系跌咗九廿三點。',1),proposals=focusedProposals(source,lexicon),frames=[{id:'f1',time:2,sha256:'full'}],views=[{id:'f1-left',parentId:'f1',sha256:'crop'}];
 assert.equal(proposals.length,1);
 const decision={proposalId:proposals[0].proposalId,verdict:'supported',frameId:'f1-left',observedText:'SPX',sourceObject:'S&P 500',frameObject:'SPX',valueRole:'identity',legibility:'clear',reason:'Known identity',from:source.yue,to:'S&P 500跌咗7600點。'};
 const result=validateFocusedDecisions({decisions:[decision]},source,proposals,frames,views,scanTerminology([source],lexicon),lexicon);
 assert.equal(result.rows[0].yue,'S&P 500系跌咗九廿三點。');assert.equal(result.rows[0].changes[0].observedViewSha256,'crop');
 assert.throws(()=>validateFocusedDecisions({decisions:[{...decision,frameId:'other'}]},source,proposals,frames,views,[],lexicon),/Unknown focused evidence view/);
});
