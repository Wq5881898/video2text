import test from 'node:test';
import assert from 'node:assert/strict';
import { timingCandidates, validateDisplayTiming, quarantineDisplayTiming } from '../english-timing.mjs';
import { englishDisplayRows, ENGLISH_DISPLAY } from '../public/english-display.mjs';

const row = () => ({id:'a',start:0,end:4,yue:'市場下跌，債券上升。',en:'The market fell, but bonds rose.',sourceUnits:[[0,0],[0,1]],
 sourceTimeline:[{text:'市場下跌，',start:0,end:2,sourceUnits:[[0,0]]},{text:'債券上升。',start:2,end:4,sourceUnits:[[0,1]]}]});
const payload = () => ({rows:[{id:'a',parts:[{lastUnit:0,en:'The market fell,'},{lastUnit:1,en:'but bonds rose.'}],reason:'First clause corresponds to the market; second to bonds.'}]});
test('display partitions are anchored to real source atoms and contain every English word once',()=>{
 const source=row(), result=validateDisplayTiming(payload(),[source]);
 assert.deepEqual(result[0].englishDisplayParts.map(p=>[p.start,p.end]),[[0,2],[2,4]]);
 assert.equal(result[0].en,source.en);assert.equal(result[0].englishTimingNeedsReview,true);
 const display=englishDisplayRows({englishDisplayPolicy:ENGLISH_DISPLAY,rows:result});
 assert.equal(display.length,2);assert.deepEqual(display.map(r=>r.sourceRowIds),[['a'],['a']]);
 result[0].en='A corrected English sentence.';
 assert.equal(englishDisplayRows({englishDisplayPolicy:ENGLISH_DISPLAY,rows:result}).length,1);
});
test('source edits without new word timing are not split using obsolete alignments',()=>{
 const source=row();source.yue='市場上升，債券下跌。';assert.deepEqual(timingCandidates(source),[]);
 assert.throws(()=>validateDisplayTiming(payload(),[source]),/No admissible/);
});
test('omission, duplication, invented time indices and unreadable flashes are rejected',()=>{
 for(const mutation of [p=>p.rows[0].parts[0].en='The market',p=>p.rows[0].parts[1].en='The market fell, but bonds rose.',p=>p.rows[0].parts[0].lastUnit=-1]){
  const p=payload();mutation(p);assert.throws(()=>validateDisplayTiming(p,[row()]));
 }
 const source=row();source.sourceTimeline[0].end=.2;source.sourceTimeline[1].start=.2;
 assert.throws(()=>validateDisplayTiming(payload(),[source]),/unreadable/);
 const bad=payload();bad.rows[0].parts[0].en='The mar';bad.rows[0].parts[1].en='ket fell, but bonds rose.';
 assert.throws(()=>validateDisplayTiming(bad,[row()]),/English word/);
});
test('an uncertain semantic alignment stays one flagged cue and never fabricates times',()=>{
 const result=validateDisplayTiming({rows:[{id:'a',parts:[],reason:'Word order cannot be aligned confidently.'}]},[row()]);
 assert.equal(result[0].englishDisplayParts,undefined);assert.match(result[0].englishTimingIssue,/confidently/);
});
test('interior audio edits invalidate display timing even when the outer interval and text stay the same',()=>{
 const result=validateDisplayTiming(payload(),[row()])[0];
 assert.ok(result.englishTimingAnchors);
 const source=structuredClone(result);
 source.sourceTimeline[0].end=1.5;source.sourceTimeline[1].start=1.5;
 assert.equal(englishDisplayRows({englishDisplayPolicy:ENGLISH_DISPLAY,rows:[source]}).length,1);
 assert.equal(englishDisplayRows({englishDisplayPolicy:ENGLISH_DISPLAY,rows:[result]}).length,2);
});
test('one invalid timing proposal is quarantined without discarding valid neighbours',()=>{
 const a=row(),b={...row(),id:'b'},p=payload();
 p.rows.push({...payload().rows[0],id:'b'});p.rows[1].parts[0].en='Dropped words';
 const result=quarantineDisplayTiming(p,[a,b]);
 assert.equal(result[0].englishDisplayParts.length,2);assert.ok(result[1].englishTimingIssue);
 assert.equal(result[1].en,b.en);assert.equal(result[1].englishDisplayParts,undefined);
 assert.throws(()=>quarantineDisplayTiming({rows:[]},[a,b]),/every target/);
});
