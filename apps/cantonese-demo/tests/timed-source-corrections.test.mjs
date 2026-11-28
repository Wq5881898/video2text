import test from 'node:test';
import assert from 'node:assert/strict';
import {reconcileTimedSource,protectCausalTiming} from '../timed-source-corrections.mjs';
import {timingCandidates,validateDisplayCuts,englishCutOptions,displayPlans,validatePlanSelection,revalidateStoredDisplay} from '../english-timing.mjs';
const fixture=(text,approved)=>{
 const sourceTimeline=text.map((text,i)=>({text,start:i,end:i+1,sourceUnits:[[0,i]]}));
 return{id:'s1',start:0,end:text.length,yue:approved,en:'The S&P 500 fell, but bonds rose.',sourceTimeline,sourceUnits:sourceTimeline.flatMap(u=>u.sourceUnits)};
};
test('approved term spans coarsen old timestamps without assigning times to replacement characters',()=>{
 const input=fixture(['今日','S','M','P','五八','跌咗，','債券','上升。'],'今日S&P 500跌咗，債券上升。');
 assert.deepEqual(timingCandidates(input),[]);
 const result=reconcileTimedSource(input);
 assert.equal(result.yue,input.yue);assert.equal(result.en,input.en);
 assert.deepEqual(result.sourceTimeline.flatMap(u=>u.sourceUnits),input.sourceUnits);
 const changed=result.sourceTimeline.find(u=>u.timingAuthority);
 assert.equal(changed.start,1);assert.equal(changed.end,5);
 assert.equal(changed.text.replace(/\s/gu,''),'S&P500');
 assert.equal(changed.individualCorrectedWordTimesKnown,false);
 assert.ok(timingCandidates(result).length);assert.equal(input.sourceTimeline.length,8);
});
test('multiple edits conservatively coarsen their entire shared span and preserve untouched anchors',()=>{
 const input=fixture(['甲','UST','與','VST','乙'],'甲Real Estate與Real Estate乙');
 const result=reconcileTimedSource(input);
 assert.equal(result.sourceTimeline.length,3);
 assert.equal(result.sourceTimeline[0].text,'甲');assert.equal(result.sourceTimeline[2].text,'乙');
 assert.equal(result.sourceTimeline[1].start,1);assert.equal(result.sourceTimeline[1].end,4);
 assert.deepEqual(result.sourceTimeline.flatMap(u=>u.sourceUnits),input.sourceUnits);
});
test('insertion, deletion and wholly changed text preserve all original unit identities',()=>{
 for(const [words,text] of [[['甲','乙'],'甲新乙'],[['甲','誒','乙'],'甲乙'],[['甲','乙'],'完全不同']]){
  const row=fixture(words,text),result=reconcileTimedSource(row);
  assert.equal(result.sourceTimeline.map(u=>u.text).join('').replace(/\s/gu,''),text);
  assert.deepEqual(result.sourceTimeline.flatMap(u=>u.sourceUnits),row.sourceUnits);
  assert.equal(result.sourceTimeline[0].start,row.start);assert.equal(result.sourceTimeline.at(-1).end,row.end);
 }
});
test('changed atom identities or unavailable timings do not authorize remapping',()=>{
 const row=fixture(['甲','乙'],'甲丙');row.sourceTimeline[0].sourceUnits=[[1,9]];
 assert.equal(reconcileTimedSource(row),row);
 const noTimeline={...row,sourceTimeline:undefined};assert.equal(reconcileTimedSource(noTimeline),noTimeline);
});
test('index-only proposals cannot rewrite English and automatically include the final words',()=>{
 const row=fixture(['市場下跌，','債券上升。'],'市場下跌，債券上升。');row.en='The market fell, but bonds rose.';
 const result=validateDisplayCuts({rows:[{id:'s1',cuts:[{afterUnit:0,afterWord:2}],reason:'market clause then bond clause'}]},[row])[0];
 assert.deepEqual(result.englishDisplayParts.map(p=>p.en),['The market fell,','but bonds rose.']);
 assert.deepEqual(result.englishDisplayParts.map(p=>[p.start,p.end]),[[0,1],[1,2]]);
 const invalid=validateDisplayCuts({rows:[{id:'s1',cuts:[{afterUnit:0,afterWord:20}],reason:'Invalid English position'}]},[row])[0];
 assert.equal(invalid.en,row.en);assert.ok(invalid.englishTimingIssue);
});
test('ticker-number and number-unit pairs cannot be selected as English cut boundaries',()=>{
 const row={en:'The S&P 500 fell 7 percent today.'};
 const options=englishCutOptions(row);
 assert.ok(!options.some(c=>c.afterWord===1||c.afterWord===4));
});
test('every offered menu preserves all words and timings; an unknown plan cannot be selected',()=>{
 const row=fixture(['市場下跌，','債券上升。'],'市場下跌，債券上升。');row.en='The market fell, but bonds rose.';
 const plans=displayPlans(row);assert.ok(plans.length);
 for(const plan of plans){
  const result=validatePlanSelection({rows:[{id:row.id,planIndex:plan.index,reason:'Phrase correspondence'}]},[row],[plans])[0];
  assert.ok(result.englishDisplayParts?.length);
  assert.equal(result.englishDisplayParts.map(p=>p.en).join('').replace(/\s/gu,''),row.en.replace(/\s/gu,''));
 }
 assert.throws(()=>validatePlanSelection({rows:[{id:row.id,planIndex:1000,reason:'Unknown'}]},[row],[plans]),/Unknown/);
 const held=validatePlanSelection({rows:[{id:row.id,planIndex:null,reason:'Semantics uncertain'}]},[row],[plans])[0];
 assert.equal(held.englishDisplayParts,undefined);
});
test('unreadable timing menus stay empty without moving times or deleting text',()=>{
 const row=fixture(['嗯，','係。'],'嗯，係。');row.en='A very long subtitle '.repeat(20);
 assert.deepEqual(displayPlans(row),[]);
});
test('the source cause and its result stay in one time span when English reorders them',()=>{
 const row=fixture(['小型股，','因為息口下跌，','咁佢開始recover。','指數升0.19。'],'小型股，因為息口下跌，咁佢開始recover。指數升0.19。');
 row.semanticJoin='explicit-cause-result';row.en='Small caps have started to recover as rates fall. The index rose 0.19.';
 const result=protectCausalTiming(row);
 assert.deepEqual(result.sourceTimeline.map(u=>[u.start,u.end]),[[0,1],[1,3],[3,4]]);
 assert.deepEqual(result.sourceTimeline.flatMap(u=>u.sourceUnits),row.sourceUnits);
 assert.equal(result.sourceTimeline[1].timingAuthority,'indivisible-cause-result');
});
test('an exact shared loanword cannot move to a different source time part',()=>{
 const row=fixture(['市場係，','準備recover。'],'市場係，準備recover。');row.en='Markets recover, you know.';
 const result=validateDisplayCuts({rows:[{id:'s1',cuts:[{afterUnit:0,afterWord:1}],reason:'Premature recovery'}]},[row])[0];
 assert.ok(result.englishTimingIssue);assert.equal(result.englishDisplayParts,undefined);
});
test('repeated entity occurrences retain per-part ownership rather than borrowing a later occurrence',()=>{
 const row=fixture(['Russell上升，','Russell下跌。'],'Russell上升，Russell下跌。');row.en='Russell Russell rose and fell.';
 const result=validateDisplayCuts({rows:[{id:'s1',cuts:[{afterUnit:0,afterWord:1}],reason:'Borrowed second entity'}]},[row])[0];
 assert.match(result.englishTimingIssue,/anchor/);assert.equal(result.englishDisplayParts,undefined);
});
test('spoken digits and a percent unit are indivisible even when ASR emits separate atoms',()=>{
 const row=fixture(['指數跌到','七','三','五','零','點，','再跌','二十','幾','個','percent','。'],'指數跌到七三五零點，再跌二十幾個percent。');
 const cuts=timingCandidates(row).map(c=>c.afterUnit);
 for(const index of [1,2,3,4,7,8,9])assert.ok(!cuts.includes(index),String(index));
 assert.ok(cuts.includes(5));
});
test('stored partitions are rechecked against new source quantity protections',()=>{
 const row=fixture(['跌七','三五零','點。'],'跌七三五零點。');row.en='It fell to 7350 points.';
 Object.assign(row,{englishTimingText:row.en,englishTimingSource:row.yue,englishDisplayParts:[
  {start:0,end:1,en:'It fell',sourceUnits:[[0,0]]},
  {start:1,end:3,en:'to 7350 points.',sourceUnits:[[0,1],[0,2]]},
 ]});
 const result=revalidateStoredDisplay(row);assert.equal(result.englishDisplayParts,undefined);assert.ok(result.englishTimingIssue);
});
