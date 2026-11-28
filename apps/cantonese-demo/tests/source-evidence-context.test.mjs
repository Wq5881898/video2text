import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {recordedSourceEvidence,SOURCE_EVIDENCE_CONTEXT_POLICY} from '../source-evidence-context.mjs';
import {buildCantonesParagraphInput,translateCantonesParagraph} from '../cantones-workflow.mjs';
import {pendingSourceWarnings,SOURCE_WARNING_POLICY,sourceWarningHash} from '../source-uncertainty.mjs';
const project=()=>({sourceHash:'a'.repeat(64),sourceWarningPolicy:SOURCE_WARNING_POLICY,rows:[{id:'a',start:10,end:15,yue:'Consumer Staples股',sourceUnits:[[0,1]],
 sourceIssues:[{text:'consumer stable',suggestion:'Consumer Staples',reason:'Historical uncertainty',action:'requires-review'}],
 focusedEvidenceChanges:[{from:'consumer stable',to:'Consumer Staples',basis:'visual',category:'term',frameIds:['f1'],evidenceDecision:{accept:true,requiresHumanReview:true,evidence:{frameId:'f1',frameTime:12,frameSha256:'b'.repeat(64),observedText:'XLP:SPY',objectMatch:'same-object',legibility:'clear',sourceObject:'Consumer Staples',frameObject:'Consumer Staples'}}}]}]});
test('current machine evidence accompanies warnings without resolving them or asserting audio/human verification',()=>{
 const p=project(),before=structuredClone(p),warnings=pendingSourceWarnings(p),hash=sourceWarningHash(p),e=recordedSourceEvidence(p);
 assert.equal(e.records.length,1);assert.equal(e.records[0].humanConfirmed,false);assert.equal(e.records[0].audioVerified,false);assert.equal(e.records[0].imageBytesRechecked,false);
 assert.deepEqual(p,before);assert.deepEqual(pendingSourceWarnings(p),warnings);assert.equal(sourceWarningHash(p),hash);
 const legacy=buildCantonesParagraphInput(p,p.rows,{}),candidate=buildCantonesParagraphInput(p,p.rows,{sourceEvidenceContextPolicy:SOURCE_EVIDENCE_CONTEXT_POLICY});
 const {recordedSourceEvidence:evidence,...rest}=candidate;assert.deepEqual(rest,legacy);assert.equal(evidence.records.length,1);
 assert.throws(()=>buildCantonesParagraphInput(p,p.rows,{sourceEvidenceContextPolicy:'unknown'}),/Unknown frozen/);
});
test('stale or incomplete machine evidence cannot become a supporting record',()=>{
 for(const change of [p=>p.rows[0].yue='consumer stable股',p=>p.sourceHash='',p=>p.rows[0].focusedEvidenceChanges[0].evidenceDecision.accept=false,
 p=>p.rows[0].focusedEvidenceChanges[0].evidenceDecision.evidence.frameSha256='',p=>p.rows[0].focusedEvidenceChanges[0].evidenceDecision.evidence.frameTime=30,
 p=>p.rows[0].focusedEvidenceChanges[0].evidenceDecision.evidence.legibility='unclear']){
  const p=project();change(p);const result=recordedSourceEvidence(p);assert.equal(result.records.length,0);assert.equal(result.unusable.length,1);
 }
});
test('same-video spelling requires a current direct origin, stays scoped and changes identity when evidence changes',()=>{
 const p=project(),origin=p.rows[0],r=structuredClone(origin);r.id='b';r.start=30;r.end=35;r.sourceUnits=[[0,2]];
 r.focusedEvidenceChanges[0].basis='same-video-entity';r.focusedEvidenceChanges[0].evidenceFromRowId='a';p.rows.push(r);
 const e=recordedSourceEvidence(p);assert.equal(e.records.length,2);assert.equal(e.records[1].scope,'same-video spelling only');
 origin.focusedEvidenceChanges[0].evidenceDecision.evidence.observedText='different';
 assert.notEqual(recordedSourceEvidence(p).fingerprint,e.fingerprint);assert.equal(recordedSourceEvidence(p).records.length,1);
 p.rows=p.rows.slice(1);assert.equal(recordedSourceEvidence(p).records.length,0);
});
test('all three model stages receive evidence plus unchanged warnings; changed evidence cannot reuse an old model result',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'source-context-'));
 try{
  const p=project(),calls=[],config={translation:{model:'test',baseUrl:'https://unit.invalid',apiKey:'synthetic'}};
  const fetchImpl=async(url,options)=>{
   const body=JSON.parse(options.body),input=JSON.parse(body.messages[0].content[0].text),name=body.tools[0].name;
   assert.equal(input.recordedSourceEvidence.records.length,1);assert.equal(input.sourceWarnings.length,1);
   assert.equal(input.sourceWarnings[0].humanConfirmed,false);calls.push(input.recordedSourceEvidence.fingerprint);
   const value=name==='submit_english'?{translations:[{id:'a',en:'Consumer Staples stocks.'}],notes:[],protectedFacts:[]}:
    name==='submit_english_review'?{checkedIds:['a'],patches:[],issues:[]}:{checkedIds:['a'],issues:[]};
   return Response.json({content:[{type:'tool_use',name,input:value}]});
  };
  const args={project:p,targets:p.rows,settings:{sourceEvidenceContextPolicy:SOURCE_EVIDENCE_CONTEXT_POLICY},key:'evidence',options:{fetchImpl,runtime:{healthDir:path.join(dir,'health')}}};
  await translateCantonesParagraph(dir,config,args);assert.equal(calls.length,3);assert.equal(new Set(calls).size,1);
  await translateCantonesParagraph(dir,config,args);assert.equal(calls.length,3);
  p.rows[0].focusedEvidenceChanges[0].evidenceDecision.evidence.observedText='Price Performance XLP:SPY';
  await translateCantonesParagraph(dir,config,args);assert.equal(calls.length,6);assert.notEqual(calls[0],calls[3]);
 }finally{assert.equal(path.dirname(dir),os.tmpdir());await fs.rm(dir,{recursive:true,force:true});}
});
