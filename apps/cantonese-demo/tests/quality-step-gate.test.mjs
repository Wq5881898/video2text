import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateQualityStep} from '../quality-step-gate.mjs';
const project=text=>({sourceHash:'same-video',duration:5,rows:[{id:'a',start:1,end:3,sourceUnits:[[0,0],[0,1]],yue:text}]});
const args=()=>({champion:project('指數升32.5點。'),candidate:project('指數升32.5點。'),testsPassed:true,track:'yue',cases:[{id:'unit',before:'pass',after:'pass'}],scope:{name:'unit regression',changedDifferencesFullyCovered:true}});

test('matching the champion is neutral rather than a claimed quality improvement',()=>{
 const input=args(),before=JSON.stringify(input),result=evaluateQualityStep(input);
 assert.equal(result.verdict,'neutral');assert.equal(result.baselinePromotionEligible,false);assert.equal(result.decision,'retain-champion');assert.equal(JSON.stringify(input),before);
});
test('passing software tests cannot hide a previously correct case becoming wrong',()=>{
 const input=args();input.candidate=project('指數升32.5 percent。');input.cases[0].after='fail';
 const result=evaluateQualityStep(input);assert.equal(result.verdict,'regression');assert.equal(result.decision,'reject-candidate');
});
test('a gain cannot offset a different regression or lost source unit',()=>{
 const input=args();input.cases.push({id:'new-fix',before:'fail',after:'pass'});input.candidate.rows[0].sourceUnits.pop();
 assert.equal(evaluateQualityStep(input).verdict,'regression');
 input.candidate=project('指數升32.5點。');input.cases[0].after='fail';assert.equal(evaluateQualityStep(input).verdict,'regression');
});
test('unreviewed meaning changes remain candidates even with a clean model score',()=>{
 const input=args();input.candidate=project('指數跌32.5點。');input.scope.changedDifferencesFullyCovered=false;
 assert.equal(evaluateQualityStep(input).verdict,'unresolved');
});
test('only explicit presentation variants can be ignored; number signs and names remain meaningful',()=>{
 const input=args();input.candidate=project('指數升32.5点。');input.presentationVariants=[{from:'點',to:'点',evidence:'Approved writing equivalence'}];
 assert.equal(evaluateQualityStep(input).verdict,'neutral');
 input.candidate=project('指數升-32.5点。');assert.equal(evaluateQualityStep(input).verdict,'unresolved');
 input.candidate=project('指數升32.5点。');delete input.presentationVariants[0].evidence;assert.throws(()=>evaluateQualityStep(input),/evidence/);
});
test('performance gains require the same work scope and a quality recheck',()=>{
 const input=args();input.performance={beforeMs:100,afterMs:50,matchedScope:false,qualityRechecked:true};
 assert.equal(evaluateQualityStep(input).verdict,'neutral');input.performance.matchedScope=true;
 const result=evaluateQualityStep(input);assert.equal(result.verdict,'improvement');assert.equal(result.performance.verifiedFaster,true);assert.equal(result.baselineAutomaticallyReplaced,false);
});

test('a latency optimization cannot pass by reducing payload while measured latency regresses',()=>{
 const input=args();input.scope.requireNonRegressionLatency=true;input.performance={beforeMs:100,afterMs:160,matchedScope:true,qualityRechecked:true};
 const result=evaluateQualityStep(input);assert.equal(result.contentEquivalent,true);assert.equal(result.verdict,'regression');assert.equal(result.baselinePromotionEligible,false);
});
