import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {boundaryRepetitions,repairParagraphRelations,PARAGRAPH_GUARD_POLICY} from '../paragraph-guard.mjs';
import {applyGuardedEnglishReview,applyEnglishReview,quarantineEnglishReview,translateCantonesParagraph,buildCantonesParagraphInput} from '../cantones-workflow.mjs';
import {ENGLISH_QUALITY_POLICY} from '../english-quality.mjs';
const row=(id,yue,en,i=0)=>({id,start:i*3,end:i*3+2,yue,en,sourceUnits:[[0,i]],sourceIssues:[],englishQuestions:[]});
const rows=()=>[row('a','跌唔代表所有股票一齊跌係某方面嘅股票','It is only stocks in some sectors'),
 row('b','係跌啫但系好多股票仍然升緊嘅','that fall; but many stocks are still rising.',1)];
const patch=(id,from,to,sourceQuote)=>({id,from,to,sourceQuote,reason:'Synthetic local review'});
const review=(rs,patches)=>({checkedIds:rs.map(r=>r.id),patches,issues:[],quarantinedEvidence:[]});
test('review-induced relative-clause repetition is held while source, timing and pending questions remain',()=>{
 const rs=rows();rs[0].englishQuestions.push({id:'a',reason:'Existing uncertainty'});
 const p=patch('a',rs[0].en,rs[0].en+' that fall',rs[0].yue),v=review(rs,[p]),snapshot=structuredClone({rs,v});
 const raw=applyEnglishReview(rs,v);assert.equal(boundaryRepetitions(raw).length,1);
 const result=applyGuardedEnglishReview(rs,v);
 assert.equal(result.heldPatches.length,1);assert.deepEqual(result.rows.map(r=>r.en),rs.map(r=>r.en));
 assert.ok(result.rows[0].englishQuestions.some(q=>q.kind==='paragraph-boundary-held'));
 assert.ok(result.rows[0].englishQuestions.some(q=>q.reason==='Existing uncertainty'));
 assert.deepEqual({rs,v},snapshot);
 const identity=rs=>rs.map(({id,start,end,yue,sourceUnits,sourceIssues})=>({id,start,end,yue,sourceUnits,sourceIssues}));
 assert.deepEqual(identity(result.rows),identity(rs));
});
test('legitimate atomic cross-cue relocation is accepted; complete linked groups are held on a different new boundary defect',()=>{
 const rs=[row('a','第一個情況','The ones that are falling'),row('b','第二個情況','are weak.',1),row('c','第三個情況','that are falling sharply.',2)];
 const patches=[patch('a','that are falling','today',rs[0].yue),patch('b','are weak.','that are falling are weak.',rs[1].yue)];
 const moved=applyGuardedEnglishReview(rs,review(rs,patches));
 assert.equal(moved.heldPatches.length,0);assert.equal(moved.rows[0].en,'The ones today');assert.equal(moved.rows[1].en,'that are falling are weak.');
 const bad=[...patches.slice(0,1),patch('b','are weak.','that are falling',rs[1].yue)];
 const held=applyGuardedEnglishReview(rs,review(rs,bad));
 assert.equal(held.heldPatches.length,2);assert.deepEqual(held.rows.map(r=>r.en),rs.map(r=>r.en));
});
test('existing repeats, separate sentences and repeated numbers are not silently removed',()=>{
 const rs=rows();rs[0].en+=' that fall';
 const existing=applyGuardedEnglishReview(rs,review(rs,[]));assert.deepEqual(existing.rows.map(r=>r.en),rs.map(r=>r.en));
 assert.equal(boundaryRepetitions([row('a','一句','I know that.'),row('b','再一句','That is correct.',1)]).length,0);
 assert.equal(boundaryRepetitions([row('a','金額','It was 100'),row('b','金額','100 points.',1)]).length,0);
});
test('unrelated good patch remains after a newly repeating patch is held',()=>{
 const rs=[...rows(),row('c','一隻貓','A dog.',2)];
 const result=applyGuardedEnglishReview(rs,review(rs,[patch('a',rs[0].en,rs[0].en+' that fall',rs[0].yue),patch('c','dog','cat',rs[2].yue)]));
 assert.equal(result.heldPatches.length,1);assert.equal(result.rows[2].en,'A cat.');
});
test('explicit restrictive contrast fixes only a syntactically aligned cleft; facts and numbers stay intact',()=>{
 const rs=rows();rs[0].en='It is only stocks in some sectors';rs[1].en='that are falling only, because many stocks are still rising by 2.5%.';
 const before=structuredClone(rs),fixed=repairParagraphRelations(rs);
 assert.equal(fixed.rows[1].en,'that are falling, but many stocks are still rising by 2.5%.');
 assert.deepEqual(fixed.repairs.map(r=>r.rule),['explicit-contrast-not-cause','restrictive-cleft-placement']);
 assert.deepEqual(rs,before);assert.equal(fixed.rows[1].sourceUnits[1],undefined);
 assert.deepEqual(repairParagraphRelations(fixed.rows).rows.map(r=>r.en),fixed.rows.map(r=>r.en));
 const missing=rows();missing[0].en='It is stocks in some sectors';
 assert.equal(repairParagraphRelations(missing).rows[0].en,'It is only stocks in some sectors');
});
test('genuine causality, ambiguous alignment and because of stay unchanged and never trigger broad replacement',()=>{
 for(let attempt=0;attempt<2;attempt++){
  const rs=rows();rs[0].yue+='因為息口跌';rs[1].en='that fall, because rates declined.';
  const result=repairParagraphRelations(rs);assert.equal(result.repairs.length,0);assert.equal(result.rows[1].en,rs[1].en);assert.equal(result.held.length,1);
 }
 const mixed=[row('a','但係佢升因需求強','It rose because demand was strong.')];
 assert.equal(repairParagraphRelations(mixed).rows[0].en,mixed[0].en);
 const unknown=[row('a','但係價格仍然上升','It rose because buyers returned.')];
 assert.equal(repairParagraphRelations(unknown).repairs.length,0);assert.equal(repairParagraphRelations(unknown).held.length,1);
 const preposition=rows();preposition[1].en='that fall, because of weak demand.';
 assert.equal(repairParagraphRelations(preposition).repairs.length,0);
 const double=rows();double[0].yue+='而且只有一個';double[1].en='that are falling only, but others rise.';
 assert.equal(repairParagraphRelations(double).repairs.length,0);
 const negative=rows();negative[1].yue='係唔跌啫但系好多股票仍然升緊嘅';negative[1].en='that are not falling only, because others rise.';
 assert.equal(repairParagraphRelations(negative).repairs.length,0);
});
test('unknown policy values fail and opt-in changes the input identity while legacy input stays unchanged',()=>{
 const p={rows:rows()},settings={qualityPolicy:ENGLISH_QUALITY_POLICY,rules:{},policy:{}};
 const before=buildCantonesParagraphInput(p,p.rows,settings),after=buildCantonesParagraphInput(p,p.rows,{...settings,paragraphGuardPolicy:PARAGRAPH_GUARD_POLICY});
 const {paragraphGuardPolicy,...rest}=after;assert.deepEqual(rest,before);assert.equal(paragraphGuardPolicy,PARAGRAPH_GUARD_POLICY);
 assert.throws(()=>buildCantonesParagraphInput(p,p.rows,{...settings,paragraphGuardPolicy:'future'}),/Unknown frozen/);
 assert.throws(()=>buildCantonesParagraphInput(p,p.rows,{paragraphGuardPolicy:PARAGRAPH_GUARD_POLICY}),/requires source-guard/);
});
test('guarded production flow feeds the corrected text into a new audit request, persists evidence and resumes without calls',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'paragraph-flow-'));
 try{
  const rs=rows(),p={rows:rs},seen=[],settings={qualityPolicy:ENGLISH_QUALITY_POLICY,paragraphGuardPolicy:PARAGRAPH_GUARD_POLICY,rules:{},policy:{}};
  const fetchImpl=async(url,options)=>{
   const body=JSON.parse(options.body),name=body.tools[0].name,input=JSON.parse(body.messages[0].content[0].text);seen.push(name);
   let value;
   if(name==='submit_english')value={translations:rs.map(r=>({id:r.id,en:r.en})),protectedFacts:[],notes:[]};
   else if(name==='submit_english_review')value=review(rs,[patch('a',rs[0].en,rs[0].en+' that fall',rs[0].yue)]);
   else{assert.equal(input.targetRows[0].en,rs[0].en);assert.equal(input.targetRows[1].en,rs[1].en);value={checkedIds:rs.map(r=>r.id),issues:[]};}
   return Response.json({content:[{type:'tool_use',name,input:value}]});
  };
  const cfg={translation:{model:'MiniMax-M3',baseUrl:'https://unit.invalid',apiKey:'synthetic'}};
  const opts={project:p,targets:rs,settings,key:'guard',options:{fetchImpl,runtime:{healthDir:path.join(dir,'health')}}};
  const result=await translateCantonesParagraph(dir,cfg,opts);
  assert.deepEqual(result.map(r=>r.en),rs.map(r=>r.en));assert.equal(seen.length,3);
  const ledger=JSON.parse(await fs.readFile(path.join(dir,'english-evidence-guard-pg1.json'),'utf8'));
  assert.equal(ledger.paragraphGuard.heldPatches.length,1);
  const names=await fs.readdir(path.join(dir,'requests'));assert.ok(names.every(f=>f.includes('-pg1-')));
  await translateCantonesParagraph(dir,cfg,opts);assert.equal(seen.length,3);
 }finally{
  if(path.dirname(path.resolve(dir))!==path.resolve(os.tmpdir()))throw Error('Unsafe cleanup');
  await fs.rm(dir,{recursive:true,force:true});
 }
});
