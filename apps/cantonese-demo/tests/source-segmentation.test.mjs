import test from 'node:test';
import assert from 'node:assert/strict';
import { segmentSourceUnits, SOURCE_SEGMENTATION } from '../source-segmentation.mjs';
import { englishDisplayRows, ENGLISH_DISPLAY } from '../public/english-display.mjs';
import { cantonesDelivery, englishWarnings } from '../cantones-workflow.mjs';
import { sourceHash, paragraphBatches } from '../workflow-checks.mjs';

const units = texts => texts.map((text, i) => ({ text, start: i * .3, end: (i + 1) * .3, chunkIndex: 0, unitIndex: i, speaker: 'A' }));
const covered = (input, rows) => {
  assert.equal(rows.map(r=>r.yue).join('').replace(/\s/gu,''), input.map(u=>u.text).join('').replace(/\s/gu,''));
  assert.deepEqual(rows.flatMap(r=>r.sourceUnits), input.flatMap(u=>u.sourceUnits??[[u.chunkIndex,u.unitIndex]]));
  for(const row of rows) { assert.ok(input.some(u=>u.start===row.start)); assert.ok(input.some(u=>u.end===row.end)); }
};
test('unfinished clauses across hesitation share translation context without bridging display silence', () => {
  const rows = [{id:'a',start:0,end:.3,yue:'我嚟',speaker:'A'}, {id:'b',start:2,end:4,yue:'自澳門。',speaker:'A'}];
  assert.equal(paragraphBatches(rows).length,2);
  assert.equal(paragraphBatches(rows,{semanticBoundaries:true}).length,1);
  assert.equal(paragraphBatches([{...rows[0],yue:'係。'},rows[1]],{semanticBoundaries:true}).length,2);
  assert.equal(paragraphBatches([rows[0],{...rows[1],speaker:'B'}],{semanticBoundaries:true}).length,2);
});
test('word-aware cuts protect Chinese words, numbers, and continuous transport boundaries', () => {
  const input = units(['而家','英文','比','較','好，','可以','寫','中','文，','跌咗','七','個','percent','。']);
  for(let i=8;i<input.length;i++){input[i].chunkIndex=1;input[i].unitIndex=i-8;}
  const rows=segmentSourceUnits(input,{maxCharacters:14}); covered(input,rows);
  for(const word of ['比較','中文','七個percent']) assert.ok(rows.some(r=>r.yue.includes(word)),word);
});
test('real short utterances survive silence and speaker boundaries without manufactured duration', () => {
  const input=[{text:'唔係。',start:0,end:.3,chunkIndex:0,unitIndex:0,speaker:'A'},
    {text:'係。',start:2,end:2.3,chunkIndex:0,unitIndex:1,speaker:'A'},
    {text:'唔係。',start:2.3,end:2.6,chunkIndex:0,unitIndex:2,speaker:'B'}];
  const rows=segmentSourceUnits(input); covered(input,rows);assert.equal(rows.length,3);
  assert.equal(rows[0].end,.3);
});
test('a topical index and falling rates do not become separate asserted declines', () => {
  const input=[{text:'小型股因為息口向下跌啦，',start:0,end:4.5,chunkIndex:0,unitIndex:0,speaker:'A'},
    {text:'咁佢開始回升。',start:4.6,end:8,chunkIndex:0,unitIndex:1,speaker:'A'}];
  const result=segmentSourceUnits(input);covered(input,result);
  assert.equal(result.length,1);assert.equal(result[0].semanticJoin,'explicit-cause-result');
  assert.equal(result[0].end,8);
  const separate=segmentSourceUnits([input[0],{...input[1],start:6,end:9}]);assert.equal(separate.length,2);
});
test('zero-time punctuation is retained and duplicate or invalid unit identities fail', () => {
  const input=units(['嗯','我','知道']);input.unshift({text:'啊',start:0,end:0,chunkIndex:1,unitIndex:0});
  input.push({text:'。',start:.9,end:.9,chunkIndex:1,unitIndex:1});
  covered(input,segmentSourceUnits(input));
  assert.throws(()=>segmentSourceUnits([input[0],input[0]]),/Duplicate/);
  assert.throws(()=>segmentSourceUnits([{...input[0],end:-1}]),/timing/);
  assert.throws(()=>segmentSourceUnits([{...input[0]}]),/Cannot segment/);
});
test('indivisible corrected spans and long technical names are retained, with limits flagged', () => {
  const input=[{text:'這是一個已經校正而不能憑空重新分配字時間的長句。',start:0,end:9,sourceUnits:[[0,0],[0,1]]}];
  const rows=segmentSourceUnits(input);covered(input,rows);assert.equal(rows[0].segmentation,SOURCE_SEGMENTATION);
  assert.deepEqual(rows[0].segmentationWarnings,['indivisible-source-span']);
});
test('display/export preserve all translation rows and share actual source boundary times', () => {
  const rows=[{id:'a',start:0,end:.4,yue:'英文',en:'English is',zh:'',speaker:'A',sourceUnits:[[0,0]]},
    {id:'b',start:.4,end:2.4,yue:'比較好',en:'better.',zh:'',speaker:'A',sourceUnits:[[0,1]]},
    {id:'c',start:4,end:4.5,yue:'係。',en:'Yes.',zh:'',speaker:'A',sourceUnits:[[0,2]]}];
  const project={rows,duration:5,filename:'video.mp4',kind:'english-draft',englishDisplayPolicy:ENGLISH_DISPLAY,sourceDecision:{sourceHash:sourceHash(rows)},translationSourceHash:sourceHash(rows)};
  const display=englishDisplayRows(project);assert.equal(display.length,2);assert.deepEqual(display[0].sourceRowIds,['a','b']);
  assert.equal(display[0].en,'English is better.');assert.equal(display[0].start,0);assert.equal(display[0].end,2.4);
  assert.deepEqual(display[0].sourceUnits,[[0,0],[0,1]]);
  assert.equal(rows[0].en,'English is');
  const result=cantonesDelivery(project);assert.match(result.content,/00:00:00,000 --> 00:00:02,400/);
  assert.deepEqual(result.manifest.displayMapping[0].sourceRowIds,['a','b']);
  assert.ok(englishWarnings(project).some(w=>w.id==='c'&&w.code==='duration-en'));
  const edited=structuredClone(project);edited.rows[1].en='much better.';
  assert.equal(englishDisplayRows(edited)[0].en,'English is much better.');
  delete project.englishDisplayPolicy;assert.equal(englishDisplayRows(project),rows);
});
test('display will not combine across speakers, long pauses, or create oversized captions', () => {
  const first={id:'a',start:0,end:.5,en:'Yes.',speaker:'A'};
  for(const next of [{id:'b',start:.5,end:2,en:'No.',speaker:'B'}, {id:'b',start:2,end:3,en:'No.',speaker:'A'},
    {id:'b',start:.5,end:6,en:'A very long caption '.repeat(10),speaker:'A'}]) {
    assert.equal(englishDisplayRows({englishDisplayPolicy:ENGLISH_DISPLAY,rows:[first,next]}).length,2);
  }
});
