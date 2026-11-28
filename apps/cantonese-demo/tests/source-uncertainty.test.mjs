import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {SOURCE_WARNING_POLICY,pendingSourceWarnings,sourceWarningHash,sourceWarningsForModel} from '../source-uncertainty.mjs';
import {sourceHash} from '../workflow-checks.mjs';
import {approvedTranslationInput} from '../semantic-repair.mjs';
import {confirmCantonesSource,projectRevision,sourceQuestions,translateCantonesParagraph,englishWarnings,cantonesDelivery} from '../cantones-workflow.mjs';

const fixture=()=>({profile:'cantones-v1',sourceWarningPolicy:SOURCE_WARNING_POLICY,filename:'source.mp4',duration:8,kind:'source-review',rows:[
 {id:'a',start:0,end:3,yue:'呢個指數跌咗七點。',en:'',zh:'',sourceIssues:[{text:'指數',suggestion:'A hypothetical name',reason:'Index name is uncertain',frameIds:[]}]},
 {id:'b',start:4,end:7,yue:'佢之後有機會回升。',en:'',zh:'',sourceIssues:[{text:'佢',reason:'Pronoun antecedent is uncertain',frameIds:[]}]},
]});
const decisions=(p,resolution)=>({revision:projectRevision(p),reviewActor:'human',rows:sourceQuestions(p).map(q=>({id:q.id,yue:p.rows.find(r=>r.id===q.id).yue,resolution,note:resolution==='unresolved'?'Audio remains unclear; draft only':'Checked the source audio and matching frame'}))});

test('informational notes stay out of source uncertainty and collecting warnings cannot mutate source',()=>{
 const p=fixture();p.rows[1].sourceIssues[0].action='informational';const original=JSON.stringify(p);
 assert.equal(pendingSourceWarnings(p).length,1);assert.equal(JSON.stringify(p),original);
});
test('assistant notes cannot silently turn unresolved source into human-confirmed facts',()=>{
 const p=fixture(),body=decisions(p,'confirmed');body.reviewActor='assistant';
 const reviewed=confirmCantonesSource(p,body);
 assert.equal(pendingSourceWarnings(reviewed).length,2);assert.ok(pendingSourceWarnings(reviewed).every(w=>w.status==='assistant-checked'&&!w.humanConfirmed));
 assert.deepEqual(reviewed.sourceDecision.humanReviewedIds,[]);
 assert.equal(reviewed.rows[0].sourceIssues[0].suggestion,'A hypothetical name');
});
test('human review may retain uncertainty with an explicit note, without pretending missing speech is resolved',()=>{
 const p=fixture(),body=decisions(p,'unresolved');body.rows[0].note='';
 assert.throws(()=>confirmCantonesSource(p,body),/review note/);
 body.rows[0].note='Name still unclear';const result=confirmCantonesSource(p,body);
 assert.equal(pendingSourceWarnings(result).length,2);assert.ok(result.rows.every(r=>!r.sourceReviewed));
 assert.deepEqual(result.sourceDecision.unresolvedIds,['a','b']);
});
test('human confirmation covers only the exact source text, timing and recorded issues',()=>{
 const p=fixture(),confirmed=confirmCantonesSource(p,decisions(p,'confirmed'));
 assert.deepEqual(pendingSourceWarnings(confirmed),[]);assert.equal(confirmed.rows[0].sourceIssues.length,1);
 const changed=structuredClone(confirmed);changed.rows[0].sourceIssues.push({text:'七',reason:'New number ambiguity'});
 assert.equal(pendingSourceWarnings(changed).length,2);assert.notEqual(projectRevision(changed),projectRevision(confirmed));
 const retimed=structuredClone(confirmed);retimed.rows[0].end=3.2;assert.equal(pendingSourceWarnings(retimed).length,1);
});
test('reviewing unchanged source after translation retains English; source edits invalidate translation',()=>{
 let p=fixture();p={...p,kind:'english-draft',rows:p.rows.map(r=>({...r,en:'A draft.'})),sourceDecision:{mode:'assistant-assisted-review',sourceHash:sourceHash(p.rows)},translationSourceHash:sourceHash(p.rows)};
 const reviewed=confirmCantonesSource(p,decisions(p,'confirmed'));
 assert.deepEqual(reviewed.rows.map(r=>r.en),p.rows.map(r=>r.en));assert.equal(reviewed.translationSourceHash,p.translationSourceHash);
 const edited=decisions(p,'confirmed');edited.rows[0].yue+='啊。';const changed=confirmCantonesSource(p,edited);
 assert.equal(changed.translationSourceHash,null);assert.equal(changed.rows[0].en,'');
});
test('model inputs retain target and contextual uncertainty while candidates remain unverified hypotheses',()=>{
 const p=fixture(),warnings=sourceWarningsForModel(p);
 const input=approvedTranslationInput(p.rows,[p.rows[1]],{sourceWarnings:warnings,sourceWarningPolicy:SOURCE_WARNING_POLICY});
 assert.equal(input.sourceWarnings[0].id,'b');assert.equal(input.contextSourceWarnings[0].id,'a');
 assert.equal(input.contextSourceWarnings[0].candidateNotVerified,'A hypothetical name');
 assert.equal(input.sourceWarnings[0].humanConfirmed,false);assert.equal(input.referenceIncluded,false);
});
test('all three English stages receive uncertainties and a clean model audit cannot erase delivery warnings',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cantones-uncertain-'));
 try{
  let p=fixture();p=confirmCantonesSource(p,{...decisions(p,'unresolved'),reviewActor:'assistant'});
  const seen=[];
  const fetchImpl=async(url,options)=>{
   const body=JSON.parse(options.body),tool=body.tools[0].name,input=JSON.parse(body.messages[0].content[0].text);
   seen.push(tool);assert.equal(input.sourceWarnings.length,1);assert.equal(input.sourceWarnings[0].id,'a');assert.equal(input.contextSourceWarnings[0].id,'b');
   assert.equal(input.sourceWarningPolicy,SOURCE_WARNING_POLICY);assert.equal(input.referenceIncluded,false);
   const value=tool==='submit_english'?{translations:[{id:'a',en:'This index fell seven points.'}],notes:[],protectedFacts:[]}:tool==='submit_english_review'?{checkedIds:['a'],patches:[],issues:[]}:{checkedIds:['a'],issues:[]};
   return Response.json({content:[{type:'tool_use',name:tool,input:value}]});
  };
  const config={translation:{model:'MiniMax-M3',apiKey:'synthetic',baseUrl:'https://unit.invalid/v1'}};
  const translated=await translateCantonesParagraph(dir,config,{project:p,targets:[p.rows[0]],settings:{rules:{},policy:{},auditReceivesRules:true},key:'uncertainty',options:{fetchImpl,runtime:{healthDir:path.join(dir,'health')}}});
  assert.equal(seen.length,3);
  const done={...p,kind:'english-draft',rows:[translated[0],{...p.rows[1],en:'It could recover later.'}],translationSourceHash:sourceHash(p.rows),translationWarningHash:sourceWarningHash(p)};
  const delivery=cantonesDelivery(done);
  assert.equal(englishWarnings(done).filter(w=>w.code==='source-uncertainty').length,2);
  assert.equal(delivery.manifest.sourceUncertainty.status,'review-required');assert.equal(delivery.manifest.sourceUncertainty.translationReceivedWarnings,true);
  assert.ok(!delivery.content.includes('hypothetical'));assert.equal(delivery.manifest.humanFinalApproval,false);
 }finally{if(path.dirname(path.resolve(dir))!==path.resolve(os.tmpdir()))throw Error('Unexpected cleanup path');await fs.rm(dir,{recursive:true,force:true});}
});
test('legacy completed jobs expose source warnings without claiming historical translation received them',()=>{
 const p=fixture();delete p.sourceWarningPolicy;p.kind='english-draft';p.rows.forEach(r=>r.en='A draft.');p.sourceDecision={sourceHash:sourceHash(p.rows)};p.translationSourceHash=sourceHash(p.rows);
 const before=JSON.stringify(p),delivery=cantonesDelivery(p);
 assert.equal(delivery.manifest.sourceUncertainty.translationReceivedWarnings,false);assert.equal(delivery.manifest.sourceUncertainty.warnings.length,2);
 assert.equal(JSON.stringify(p),before);
});
