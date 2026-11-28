import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {planEvidenceReviews,sourceFramePlan,visualCorrectionDecision,quarantineEvidenceCorrections} from '../evidence-review.mjs';
import {scanTerminology} from '../terminology-review.mjs';
import {validateTypedInventory} from '../visual-inventory.mjs';
const lexicon=JSON.parse(fs.readFileSync(new URL('../financial-error-lexicon.json',import.meta.url),'utf8'));
const row=(id,yue,start=10)=>({id,start,end:start+3,yue});
test('ordinary English function words and hesitations are not treated as technical names',()=>{
 const checks=planEvidenceReviews([row('a','I was, um, I have learned to speak and write. It is quite good. Okay.')],lexicon);
 assert.deepEqual(checks,[]);
});
test('unseen entities, figures and mandatory known errors remain discoverable',()=>{
 const rows=[row('a','AcmeCloud喺2031年報125.75，股票指數。'),row('b','派息板塊 UST 用二八天平均線。')];
 const checks=planEvidenceReviews(rows,lexicon);
 for(const term of ['AcmeCloud','2031年','125.75'])assert.ok(checks.some(c=>c.text===term),term);
 for(const id of ['real-estate','ma200'])assert.ok(checks.some(c=>c.ruleId===id&&c.action==='required-frame-check'),id);
 assert.ok(planEvidenceReviews([row('c','S M H指數。')],lexicon).some(c=>c.text==='S M H'));
 assert.ok(planEvidenceReviews([row('c','S&P 500同Bollinger Band股票指數。')],lexicon).length);
});
test('unconfirmed dictionary entries cannot become automatic spelling corrections merely by mode',()=>{
 const candidate={...lexicon,rules:[{id:'new',pattern:'NewSound',canonical:'NewName',context:'.',mode:'context',status:'unconfirmed'}],protectedTerms:[]};
 const checks=planEvidenceReviews([row('a','NewSound')],candidate);
 assert.equal(checks[0].action,'listen-or-review');assert.deepEqual(checks[0].channels,['audio']);
});
test('textless batches retain an anchor, while required charts cannot be skipped by an OCR classification',()=>{
 const face={frames:[{frameId:'f1',time:12,hasReadableText:false,sceneType:'talking-head',terms:[],title:''}]};
 const plain=[row('a','我覺得幾好。'),row('b','我都係。',14)];
 assert.equal(sourceFramePlan(plain,[],face,30).frames.length,1);
 assert.ok(sourceFramePlan(plain,[],face,30).decisions.every(d=>d.decision==='no-per-cue-ocr'));
 const required=sourceFramePlan([row('c','派息板塊UST')],[{rowId:'c',action:'required-frame-check'}],face,30);
 assert.ok(required.frames.length>=2);assert.equal(required.decisions[0].hasMandatoryFrame,true);
 const unknown=sourceFramePlan(plain,[],null,30);assert.equal(unknown.frames.length,2);
});
const original=row('a','派息板塊UST同consumer defensive。');
const change={from:'UST',to:'Real Estate',category:'proper_name',basis:'visual',confidence:'high',reason:'Matching sector label',frameIds:['f1'],
 visualEvidence:{frameId:'f1',observedText:'Real Estate',sourceObject:'real-estate-sector',frameObject:'real-estate-sector',objectMatch:'same-object',valueRole:'identity',legibility:'clear'}};
const context={frames:[{id:'f1',time:11,sha256:'actual-attached-image-hash'}],inventory:{frames:[{frameId:'f1',hasReadableText:true,title:'Sectors',terms:['Real Estate']}]},pending:scanTerminology([original],lexicon),lexicon};
test('structured same-time, same-object evidence supports a candidate but still requires human confirmation',()=>{
 const decision=visualCorrectionDecision(change,original,context);assert.equal(decision.accept,true);assert.equal(decision.requiresHumanReview,true);
 const result=quarantineEvidenceCorrections({rows:[{id:'a',changes:[change],issues:[]}]},[original],context);
 assert.equal(result.payload.rows[0].yue,'派息板塊Real Estate同consumer defensive。');
 assert.equal(result.payload.rows[0].issues[0].action,'requires-review');assert.equal(original.yue,'派息板塊UST同consumer defensive。');
});
test('wrong object, unlinked image, reference values and unreadable observations cannot change source',()=>{
 for(const proof of [null,{...change.visualEvidence,objectMatch:'different-object'},{...change.visualEvidence,frameObject:'treasury-bond'},
  {...change.visualEvidence,valueRole:'reference-value'},{...change.visualEvidence,legibility:'unclear'},{...change.visualEvidence,frameId:'not-attached'},
  {...change.visualEvidence,observedText:'Utilities'}])assert.equal(visualCorrectionDecision({...change,visualEvidence:proof},original,context).accept,false);
 assert.equal(visualCorrectionDecision(change,original,{...context,frames:[{id:'f1',time:100,sha256:'hash'}]}).accept,false);
 assert.equal(visualCorrectionDecision(change,original,{...context,frames:[{id:'f1',time:11}]}).accept,false);
});
test('text-only guesses cannot correct names, and exact values cannot replace approximations',()=>{
 assert.equal(visualCorrectionDecision({...change,basis:'language_context',visualEvidence:null},original,context).accept,false);
 const approx=row('a','大概9.6厘');
 const numeric={...change,from:'9.6',to:'9.625',category:'number',visualEvidence:{...change.visualEvidence,observedText:'9.625%',sourceObject:'coupon',frameObject:'coupon',valueRole:'spoken-value'}};
 assert.equal(visualCorrectionDecision(numeric,approx,{...context,inventory:null,pending:[]}).accept,false);
 assert.equal(visualCorrectionDecision(numeric,row('a','九點六厘'),{...context,inventory:null,pending:[]}).accept,false);
});
test('a visual moving-average period can be proposed only as a period, with clear matching evidence',()=>{
 const source=row('a','指數跌穿二八天平均線。'),pending=scanTerminology([source],lexicon);
 const candidate={...change,from:'二八天',to:'二百天',category:'number',visualEvidence:{...change.visualEvidence,observedText:'MA(200)',sourceObject:'moving-average-period',frameObject:'moving-average-period',valueRole:'indicator-period'}};
 const decision=visualCorrectionDecision(candidate,source,{...context,pending,inventory:{frames:[{frameId:'f1',hasReadableText:true,title:'MA(200)',terms:[]}]}});
 assert.equal(decision.accept,true);assert.equal(decision.requiresHumanReview,true);
 assert.equal(visualCorrectionDecision({...candidate,visualEvidence:{...candidate.visualEvidence,valueRole:'reference-value'}},source,{...context,pending}).accept,false);
 assert.equal(visualCorrectionDecision({...candidate,visualEvidence:{...candidate.visualEvidence,valueRole:'spoken-value'}},source,{...context,pending}).accept,false);
});

test('an unconfirmed dictionary rule remains pending even if a matching image is supplied',()=>{
 assert.equal(visualCorrectionDecision(change,original,{...context,pending:context.pending.map(p=>({...p,status:'unconfirmed'}))}).accept,false);
});
test('audio-required expressions cannot be confirmed by screenshot or language fluency',()=>{
 const source=row('a','今日video千祈冇錯過。'),pending=scanTerminology([source],lexicon);
 const proposal={...change,from:'千祈冇錯過',to:'千祈唔好錯過'};
 assert.equal(visualCorrectionDecision(proposal,source,{...context,pending}).accept,false);
});
test('typed OCR does not turn clothing or shape descriptions into recognized screen text',()=>{
 const result=validateTypedInventory({frames:[{frameId:'f1',hasReadableText:false,sceneType:'talking-head',title:'Blue T-shirt',terms:['geometric pattern'],unclear:[]}]},[{id:'f1',time:0}]);
 assert.deepEqual(result[0].terms,[]);assert.equal(result[0].title,'');assert.ok(result[0].rejectedNonTextObservations);
});

test('configured entity aliases connect SPY to S&P 500 while unrelated sector codes remain different',()=>{
 const source=row('a','healthcare對S M B五八。'),pending=scanTerminology([source],lexicon);
 const candidate={...change,from:'S M B五八',to:'S&P 500',visualEvidence:{...change.visualEvidence,observedText:'Price Performance XLV:SPY',sourceObject:'S&P 500',frameObject:'SPY'}};
 assert.equal(visualCorrectionDecision(candidate,source,{...context,pending,inventory:null}).accept,true);
 assert.equal(visualCorrectionDecision({...candidate,visualEvidence:{...candidate.visualEvidence,frameObject:'XLV'}},source,{...context,pending,inventory:null}).accept,false);
 const short=row('a','S M P系跌咗。'),shortPending=scanTerminology([short],lexicon);
 assert.equal(visualCorrectionDecision({...candidate,from:'S M P',visualEvidence:{...candidate.visualEvidence,observedText:'S&P 500 Large Cap Index',frameObject:'S&P 500 Large Cap Index'}},short,{...context,pending:shortPending,inventory:null}).accept,true);
 assert.equal(visualCorrectionDecision({...candidate,from:'S M P',visualEvidence:{...candidate.visualEvidence,observedText:'$SPX S&P 500 Large Cap Index INDX',frameObject:'$SPX S&P 500 Large Cap Index INDX'}},short,{...context,pending:shortPending,inventory:null}).accept,true);
 assert.equal(visualCorrectionDecision({...candidate,visualEvidence:{...candidate.visualEvidence,frameObject:'SPY XLV'}},source,{...context,pending,inventory:null}).accept,false);
});

test('point/percent correction preserves the spoken amount and requires the matching Chg field',()=>{
 const source=row('a','指數升咗三十二點五個percent。');
 const proposal={...change,from:'percent',to:'點',category:'unit',visualEvidence:{...change.visualEvidence,observedText:'Chg +32.5 (0.12%)',sourceObject:'market-index',frameObject:'market-index',valueRole:'spoken-value'}};
 const ctx={...context,pending:[],inventory:null};
 assert.equal(visualCorrectionDecision(proposal,source,ctx).accept,true);
 assert.equal(visualCorrectionDecision({...proposal,visualEvidence:{...proposal.visualEvidence,observedText:'Last 32.5'}},source,ctx).accept,false);
 assert.equal(visualCorrectionDecision({...proposal,visualEvidence:{...proposal.visualEvidence,observedText:'Chg +30.5 (0.12%)'}},source,ctx).accept,false);
 const invented={...proposal,from:'三十二點五個percent',to:'七千六百點',visualEvidence:{...proposal.visualEvidence,observedText:'Last 7600; Chg +32.5 (0.12%)'}};
 assert.equal(visualCorrectionDecision(invented,source,ctx).accept,false);
});
