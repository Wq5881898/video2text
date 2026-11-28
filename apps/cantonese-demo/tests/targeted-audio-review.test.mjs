import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {targetedAudioPlan,runTargetedAudioReview,validateAudioSourceCandidates,proposeAudioSourceCandidates,AUDIO_REVIEW_POLICY,AUDIO_REVIEW_CONTEXT_POLICY,AUDIO_REVIEW_RISK_POLICY} from '../targeted-audio-review.mjs';
import {runProcess} from '../pipeline.mjs';
import {prepareSource} from '../workflow-v2.mjs';
import {digestFile} from '../model-client.mjs';
import {pendingSourceWarnings} from '../source-uncertainty.mjs';
import {SOURCE_REVIEW_METADATA_POLICY} from '../visual-review.mjs';
const lexicon=JSON.parse(await fs.readFile(new URL('../financial-error-lexicon.json',import.meta.url),'utf8'));
const row=(id,start)=>({id,start,end:start+3,yue:'housing股票空标会反弹。'});
test('audio selection is bounded, prioritizes dictionary risks, shares overlapping clips and discloses deferred rows',()=>{
 const rows=[row('a',10),row('b',12),row('c',50),row('d',90),row('e',130)];
 const plan=targetedAudioPlan(rows,lexicon,160);
 assert.ok(plan.windows.length<=3);assert.ok(plan.sourceSeconds<=60);assert.ok(plan.windows.every(w=>w.end-w.start<=24&&w.start>=0&&w.end<=160));
 assert.ok(plan.windows.some(w=>w.rowIds.includes('a')&&w.rowIds.includes('b')));assert.ok(plan.deferred.length);
 assert.equal(plan.automaticCorrection,false);
 const none=targetedAudioPlan([{id:'x',start:0,end:3,yue:'普通一句。',sourceIssues:[{action:'informational',reason:'No audio problem'}]}],lexicon,4);
 assert.equal(none.windows.length,0);
});

test('semantic and entity risks outrank early repetitions without sample names or timestamps',()=>{
 const rows=[{id:'early',start:10,end:12,yue:'我我我',sourceIssues:[{reason:'口語重複，需回聽確認原發音。',action:'requires-review'}]},
  {id:'middle',start:70,end:73,yue:'一句不明',sourceIssues:[{reason:'語音疑似缺詞，請回聽。',action:'requires-review'}]},
  {id:'late',start:140,end:143,yue:'An unknown sound',sourceIssues:[{reason:'人名或地名有近音誤轉，需回聽。',action:'requires-review'}]}];
 const plan=targetedAudioPlan(rows,lexicon,180);
 assert.deepEqual(plan.windows.map(w=>w.rowIds[0]),['late','middle']);assert.ok(plan.deferred.some(r=>r.rowId==='early'));
 const legacy=targetedAudioPlan(rows,lexicon,180,{policy:AUDIO_REVIEW_CONTEXT_POLICY});
 assert.deepEqual(legacy.windows.map(w=>w.rowIds[0]),['early','middle']);assert.equal(legacy.policy,AUDIO_REVIEW_CONTEXT_POLICY);
 assert.throws(()=>targetedAudioPlan(rows,lexicon,180,{policy:'unknown'}),/Unknown audio-review/);
});

test('unresolved mandatory visual rules fall back to audio before fluency notes; fixed aliases do not',()=>{
 const rows=[{id:'early',start:4,end:7,yue:'我我我',sourceIssues:[{reason:'口語重複，需回聽。',action:'requires-review'}]},
  {id:'visual',start:50,end:54,yue:'consumer stable派息股票。'},
  {id:'fixed',start:100,end:104,yue:'Consumer Staples派息股票。'}];
 const plan=targetedAudioPlan(rows,lexicon,130);
 assert.equal(plan.windows[0].rowIds[0],'visual');assert.ok(plan.windows[0].ruleIds.includes('consumer-staples'));
 assert.ok(!plan.windows.some(w=>w.rowIds.includes('fixed')));
 const legacy=targetedAudioPlan(rows,lexicon,130,{policy:AUDIO_REVIEW_RISK_POLICY});
 assert.ok(!legacy.windows.some(w=>w.rowIds.includes('visual')));
});

test('nearby unresolved visual phrases share one complete context window without expanding audio budget',()=>{
 const rows=[{id:'a',start:40,end:44,yue:'consumer stable股票。'},
  {id:'b',start:49,end:54,yue:'consumer stable派息。'},{id:'far',start:100,end:103,yue:'consumer stable股票。'}];
 const plan=targetedAudioPlan(rows,lexicon,150);
 assert.equal(plan.windows.length,2);assert.equal(plan.sourceSeconds,48);
 const shared=plan.windows.find(w=>w.rowIds.includes('a'));
 assert.ok(shared.rowIds.includes('b'));assert.ok(shared.start<=36&&shared.end>=58);
 const legacy=targetedAudioPlan(rows,lexicon,150,{policy:AUDIO_REVIEW_RISK_POLICY});assert.equal(legacy.windows.length,0);
});

test('withheld content candidates trigger audio while punctuation preferences do not',()=>{
 const rows=[{id:'alias',start:40,end:44,yue:'對S M B五八。',sourceIssues:[{text:'S M B五八',suggestion:'S&P 500',reason:'缺少圖證。',kind:'withheld-correction',action:'requires-review'}]},
  {id:'format',start:90,end:94,yue:'software application',sourceIssues:[{text:'software application',suggestion:'Software - Application',reason:'格式',kind:'withheld-correction',action:'requires-review'}]}];
 const plan=targetedAudioPlan(rows,lexicon,130);
 assert.deepEqual(plan.windows.flatMap(w=>w.rowIds),['alias']);
});
test('real extracted normal/slow clips are fingerprinted, cached and never overwrite text or human review',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cantones-audio-review-'));
 try{
  const config={ffmpeg:process.env.FFMPEG_PATH||'ffmpeg',ffprobe:process.env.FFPROBE_PATH||'ffprobe',asr:{apiKey:'synthetic',model:'asr-1.0',endpoint:'https://unit.invalid/asr'}};
  await runProcess(config.ffmpeg,['-v','error','-y','-f','lavfi','-i','sine=frequency=400:duration=10','-ac','1','-ar','16000','-c:a','flac',path.join(dir,'audio.flac')]);
  const rows=[row('a',1)],before=JSON.stringify(rows);let calls=0;
  const fetchImpl=async(url,options)=>{
   calls++;assert.equal(options.headers.language,'yue');
   const part=options.body.get('file');assert.equal(part.type,'audio/mpeg');assert.ok(part.size>0);
   return Response.json({text:calls===1?'一個音頻候選。':'另一個音頻候選。'});
  };
  const media={duration:10,sourceVideoSha256:'synthetic-video'};
  const result=await runTargetedAudioReview(dir,config,rows,lexicon,media,async()=>{},{asrFetchImpl:fetchImpl});
  assert.equal(calls,2);assert.equal(JSON.stringify(rows),before);
  assert.equal(result.results[0].comparison,'different-transcripts');assert.equal(result.results[0].sameEngine,true);assert.equal(result.results[0].humanConfirmed,false);
  const clips=result.results[0].recognitions;assert.equal(new Set(clips.map(c=>c.audioSha256)).size,2);
  for(const clip of clips)assert.ok((await fs.stat(path.join(dir,clip.file))).size>0);
  await runTargetedAudioReview(dir,config,rows,lexicon,media,async()=>{},{asrFetchImpl:fetchImpl});assert.equal(calls,2);
  await assert.rejects(()=>runTargetedAudioReview(dir,config,rows,lexicon,{...media,sourceVideoSha256:'other-video'},async()=>{},{asrFetchImpl:fetchImpl}),/differs/);
 }finally{if(path.dirname(path.resolve(dir))!==path.resolve(os.tmpdir()))throw Error('Unexpected cleanup directory');await fs.rm(dir,{recursive:true,force:true});}
});

test('long target cues are covered in full or explicitly deferred instead of partially reviewed',()=>{
 const long={...row('long',30),end:48},oversized={...row('oversized',80),end:110};
 const plan=targetedAudioPlan([long,oversized],lexicon,130);
 assert.equal(plan.windows.length,1);assert.ok(plan.windows[0].start<=long.start&&plan.windows[0].end>=long.end);
 assert.equal(plan.deferred[0].rowId,'oversized');assert.match(plan.deferred[0].reason,/exceeds/);
});
test('source suggestions require literal support in both variants and never mutate source',()=>{
 const rows=[{id:'a',start:0,end:2,yue:'Gongin one'}],evidence={results:[{id:'clip',rowIds:['a'],recognitions:[{variant:'normal',text:'我想講英文。'},{variant:'slow',text:'誒我想講英文。'}]}]};
 const proposal={id:'a',suggestedText:'我想講英文。',normalQuote:'我想講英文',slowQuote:'我想講英文',reason:'The same target phrase is present in both variants.'};
 const before=JSON.stringify(rows),result=validateAudioSourceCandidates({rows:[proposal]},rows,evidence);
 assert.equal(result[0].sourceTextChanged,false);assert.equal(result[0].humanConfirmed,false);assert.equal(JSON.stringify(rows),before);
 assert.ok(validateAudioSourceCandidates({rows:[{...proposal,slowQuote:'invented quote'}]},rows,evidence)[0].held);
 assert.throws(()=>validateAudioSourceCandidates({rows:[]},rows,evidence),/every ordered/);
});

test('audio proposals do not turn an interjection preference into a content correction',()=>{
 const rows=[{id:'a',yue:'我而家英文哦比較好。'}],evidence={results:[{id:'clip',rowIds:['a'],recognitions:[{variant:'normal',text:'我而家英文啊比較好。'},{variant:'slow',text:'我而家英文誒比較好。'}]}]};
 const result=validateAudioSourceCandidates({rows:[{id:'a',suggestedText:'我而家英文誒比較好。',normalQuote:'我而家英文啊比較好',slowQuote:'我而家英文誒比較好',reason:'Slower output is preferred.'}]},rows,evidence);
 assert.equal(result[0].held,true);assert.match(result[0].reason,/語氣詞/);
});

test('new-workflow audio diagnostics attach candidates, retain source warnings and resume without new calls',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cantones-p2-flow-')),previousFetch=globalThis.fetch,calls=[];
 try{
  const config={ffmpeg:process.env.FFMPEG_PATH||'ffmpeg',ffprobe:process.env.FFPROBE_PATH||'ffprobe',
   asr:{apiKey:'synthetic',model:'asr-1.0',endpoint:'https://unit.invalid/asr'},translation:{apiKey:'synthetic',model:'MiniMax-M3',baseUrl:'https://unit.invalid/v1'}};
  const file=path.join(dir,'source.flac');
  await runProcess(config.ffmpeg,['-v','error','-y','-f','lavfi','-i','sine=frequency=400:duration=4','-ac','1','-ar','16000','-c:a','flac',file]);
  await fs.writeFile(path.join(dir,'job.json'),JSON.stringify({id:'synthetic-p2',profile:'cantones-v1',sourceReviewMetadataPolicy:SOURCE_REVIEW_METADATA_POLICY,filename:'Synthetic.flac',sourceFile:'source.flac',sourceHash:await digestFile(file),glossary:''}));
  const fakeAsr=async(url,options)=>{
   const diagnostic=options.body.get('response_format')==='json';calls.push(diagnostic?'audio-diagnostic':'main-asr');
   return Response.json(diagnostic?{text:'我想講英文。'}:{text:'Gongin one',segments:[{start:1,end:3,text:'Gongin one'}]});
  };
  globalThis.fetch=async(url,options)=>{
   const body=JSON.parse(options.body),tool=body.tools[0].name,input=JSON.parse(body.messages[0].content[0].text);calls.push(tool);
   const payload=tool==='submit_review'?{rows:input.targetRows.map(r=>({id:r.id,changes:[],issues:[{text:r.yue,suggestion:'',reason:'原音近音歧義，需要回聽。',frameIds:[],action:'requires-review'}]})),visualTerms:[{text:'unverified observation',frameIds:[]}]}:
    tool==='submit_audio_source_candidates'?{rows:input.targetRows.map(r=>({id:r.id,suggestedText:'我想講英文。',normalQuote:'我想講英文',slowQuote:'我想講英文',reason:'Both diagnostic outputs contain the target phrase.'}))}:null;
   assert.ok(payload,'Unexpected model call '+tool);return Response.json({content:[{type:'tool_use',name:tool,input:payload}]});
  };
  const project=await prepareSource(dir,config,async()=>{},{independentVisualInventory:true,asrFetchImpl:fakeAsr});
  assert.equal(project.rows[0].yue,'Gongin one');assert.equal(project.rows[0].audioRechecks.length,1);
  assert.equal(project.rows[0].audioRecheckSuggestion.suggestedText,'我想講英文。');
  assert.equal(project.rows[0].sourceReviewed,false);assert.ok(pendingSourceWarnings(project).length);
  assert.equal(project.audioReviewSummary.humanConfirmed,false);assert.equal(calls.filter(c=>c==='audio-diagnostic').length,2);
  assert.equal(project.settings.audioReviewPolicy,AUDIO_REVIEW_POLICY);
  assert.equal(project.settings.sourceReviewMetadataPolicy,SOURCE_REVIEW_METADATA_POLICY);
  assert.equal(calls.filter(c=>c==='submit_review').length,1);
  const metadataEvidence=JSON.parse(await fs.readFile(path.join(dir,'review-evidence-0.json'),'utf8'));
  assert.equal(metadataEvidence.quarantinedEvidence[0].reason,'missing-frame-reference');
  const count=calls.length;await prepareSource(dir,config,async()=>{},{independentVisualInventory:true,asrFetchImpl:fakeAsr});assert.equal(calls.length,count);
 }finally{globalThis.fetch=previousFetch;if(path.dirname(path.resolve(dir))!==path.resolve(os.tmpdir()))throw Error('Unexpected cleanup directory');await fs.rm(dir,{recursive:true,force:true});}
});
