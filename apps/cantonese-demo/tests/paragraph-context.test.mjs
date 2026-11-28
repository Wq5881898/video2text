import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {paragraphContextIssues,PARAGRAPH_CONTEXT_POLICY} from '../paragraph-context.mjs';
import {PARAGRAPH_GUARD_POLICY} from '../paragraph-guard.mjs';
import {ENGLISH_QUALITY_POLICY} from '../english-quality.mjs';
import {translateCantonesParagraph,buildCantonesParagraphInput} from '../cantones-workflow.mjs';
const row=(id,yue,en)=>({id,yue,en,start:0,end:3,sourceUnits:[[0,id]],sourceIssues:[]});
const settings={qualityPolicy:ENGLISH_QUALITY_POLICY,paragraphGuardPolicy:PARAGRAPH_GUARD_POLICY,paragraphContextPolicy:PARAGRAPH_CONTEXT_POLICY,rules:{},policy:{}};
const falling=()=>row('a','特別係今日咁樣嘅跌市入邊你見到交易所','Especially today in a market like this, you can see the exchange');
test('explicit declining-session generic wording is a non-mutating, source-grounded question',()=>{
 const rows=[falling()],before=structuredClone(rows),issues=paragraphContextIssues(rows);
 assert.equal(issues.length,1);assert.equal(issues[0].kind,'explicit-market-situation');assert.equal(issues[0].status,'suspected');
 assert.ok(rows[0].yue.includes(issues[0].sourceQuote));assert.deepEqual(rows,before);
 for(const text of ['Especially in today’s falling market,','Especially today in a declining session,','During a sell-off like this,','In a market like this, with prices falling,'])
  assert.equal(paragraphContextIssues([{...falling(),en:text}]).length,0);
 assert.equal(paragraphContextIssues([row('a','今日咁樣嘅市況入邊','In a market like this,')]).length,0);
});
test('unfinished auxiliary and named-subject restart is flagged, never deleted even for spoken hesitation',()=>{
 const rows=[row('a','佢終於就係呃','They had underperformed, and they have finally —'),row('b','消費股開始受追捧','Consumer Staples stocks have started attracting buying interest.')];
 const before=structuredClone(rows),issues=paragraphContextIssues(rows);
 assert.equal(issues.length,1);assert.equal(issues[0].kind,'auxiliary-subject-restart');assert.deepEqual(issues[0].relatedIds,['a','b']);assert.deepEqual(rows,before);
 for(const [left,right] of [['They have','finally risen.'],['They have finally risen.','Consumer Staples stocks have risen too.'],['They have finally —','risen.'],['They have finally —','or perhaps they have not.']])
  assert.equal(paragraphContextIssues([row('a','前句',left),row('b','後句',right)]).length,0);
});
test('pre-existing relative repeats receive review questions but legitimate sentence boundaries do not',()=>{
 assert.equal(paragraphContextIssues([row('a','前句','The stocks that fall'),row('b','後句','that fall sharply.')])[0].kind,'existing-relative-repetition');
 assert.equal(paragraphContextIssues([row('a','前句','I know that.'),row('b','後句','That is true.')]).length,0);
});
test('context candidate has distinct frozen input; disabled inputs remain unchanged and invalid policy is rejected',()=>{
 const p={rows:[falling()]},legacy={...settings};delete legacy.paragraphContextPolicy;
 const original=buildCantonesParagraphInput(p,p.rows,legacy),candidate=buildCantonesParagraphInput(p,p.rows,settings);
 const {paragraphContextPolicy,...rest}=candidate;assert.deepEqual(rest,original);assert.equal(paragraphContextPolicy,PARAGRAPH_CONTEXT_POLICY);
 assert.throws(()=>buildCantonesParagraphInput(p,p.rows,{...settings,paragraphContextPolicy:'future'}),/Unknown frozen/);
 assert.throws(()=>buildCantonesParagraphInput(p,p.rows,{...settings,paragraphGuardPolicy:undefined}),/requires paragraph guard/);
});
test('real three-stage pipeline sends draft risks to review, final risks to audit and preserves unresolved risks after a clean model audit',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'paragraph-context-'));
 try{
  const targets=[falling()],seen=[],cfg={translation:{model:'MiniMax-M3',apiKey:'synthetic',baseUrl:'https://unit.invalid'}};
  const fetchImpl=async(url,options)=>{
   const body=JSON.parse(options.body),name=body.tools[0].name,input=JSON.parse(body.messages[0].content[0].text);seen.push(name);
   let value;
   if(name==='submit_english')value={translations:targets.map(r=>({id:r.id,en:r.en})),notes:[],protectedFacts:[]};
   else if(name==='submit_english_review'){
    assert.equal(input.paragraphContextQuestions[0].kind,'explicit-market-situation');value={checkedIds:['a'],patches:[],issues:[]};
   }else{assert.equal(input.paragraphContextQuestions[0].kind,'explicit-market-situation');value={checkedIds:['a'],issues:[]};}
   return Response.json({content:[{type:'tool_use',name,input:value}]});
  };
  const options={project:{rows:targets},targets,settings,key:'context',options:{fetchImpl,runtime:{healthDir:path.join(dir,'health')}}};
  const result=await translateCantonesParagraph(dir,cfg,options);
  assert.equal(result[0].en,targets[0].en);assert.equal(result[0].semanticIssues[0].kind,'explicit-market-situation');assert.equal(result[0].reviewed,false);
  assert.equal(seen.length,3);await translateCantonesParagraph(dir,cfg,options);assert.equal(seen.length,3);
  const ledger=JSON.parse(await fs.readFile(path.join(dir,'english-evidence-context-pg1-pc1.json'),'utf8'));
  assert.equal(ledger.paragraphContext.remainingQuestions.length,1);assert.equal(ledger.paragraphContext.automaticTextEdits,false);
 }finally{assert.equal(path.dirname(dir),os.tmpdir());await fs.rm(dir,{recursive:true,force:true});}
});
