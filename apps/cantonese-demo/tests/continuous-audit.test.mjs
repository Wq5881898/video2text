import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {continuousView,CONTINUOUS_AUDIT_POLICY} from '../continuous-audit.mjs';
import {translateCantonesParagraph,buildCantonesParagraphInput} from '../cantones-workflow.mjs';
test('continuous audit preserves broken restarts, repetition, negation, decimals and UTF-16 ownership',()=>{
 const rows=[{id:'a',yue:'一段話',en:'They have finally —'},{id:'b',yue:'又再起句',en:'These stocks have risen 22.41 points, not 2.41. 🐈'}],before=structuredClone(rows);
 const view=continuousView(rows);assert.equal(view.english,rows.map(r=>r.en).join(' '));
 for(const s of view.spans){const row=rows.find(r=>r.id===s.id);assert.equal(view.english.slice(s.englishStart,s.englishEnd),row.en);assert.equal(view.cantonese.slice(s.cantoneseStart,s.cantoneseEnd),row.yue);}
 assert.deepEqual(rows,before);assert.throws(()=>continuousView([]));assert.throws(()=>continuousView([rows[0],rows[0]]));assert.throws(()=>continuousView([{id:'a',yue:'一句',en:''}]));
});
test('only the audit request changes; enabling candidate reuses draft/review cache and preserves a real warning',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'continuous-audit-'));
 try{
  const rows=[{id:'a',start:0,end:2,yue:'股票',en:'It is stocks'},{id:'b',start:2,end:4,yue:'係跌啫',en:'that fell.'}],project={rows},config={translation:{model:'test',apiKey:'synthetic',baseUrl:'https://unit.invalid'}},seen=[];
  const fetchImpl=async(url,opts)=>{const body=JSON.parse(opts.body),name=body.tools[0].name,input=JSON.parse(body.messages[0].content[0].text);seen.push({name,input});
   const value=name==='submit_english'?{translations:rows.map(({id,en})=>({id,en})),notes:[],protectedFacts:[]}:
    name==='submit_english_review'?{checkedIds:['a','b'],patches:[],issues:[]}:{checkedIds:['a','b'],issues:[{id:'a',lang:'source',severity:'source',quote:'股票',reason:'Unresolved original audio.'}]};
   return Response.json({content:[{type:'tool_use',name,input:value}]});};
  const args={project,targets:rows,key:'same-draft',settings:{},options:{fetchImpl,runtime:{healthDir:path.join(dir,'health')}}};
  await translateCantonesParagraph(dir,config,args);assert.equal(seen.length,3);
  const candidate={...args,settings:{continuousAuditPolicy:CONTINUOUS_AUDIT_POLICY}};
  assert.deepEqual(buildCantonesParagraphInput(project,rows,{}),buildCantonesParagraphInput(project,rows,candidate.settings));
  const result=await translateCantonesParagraph(dir,config,candidate);assert.equal(seen.length,4);assert.equal(seen[3].name,'submit_track_audit');
  assert.equal(seen[3].input.continuousParagraph.english,'It is stocks that fell.');
  const {continuousParagraph,...rest}=seen[3].input;assert.deepEqual(rest,seen[2].input);
  assert.deepEqual(result.map(r=>r.en),rows.map(r=>r.en));assert.equal(result[0].semanticIssues[0].lang,'source');
  await translateCantonesParagraph(dir,config,candidate);assert.equal(seen.length,4);
  assert.throws(()=>buildCantonesParagraphInput(project,rows,{continuousAuditPolicy:'future'}),/Unknown frozen/);
 }finally{assert.equal(path.dirname(dir),os.tmpdir());await fs.rm(dir,{recursive:true,force:true});}
});
