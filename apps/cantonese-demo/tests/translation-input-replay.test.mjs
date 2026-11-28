import test from 'node:test';
import assert from 'node:assert/strict';
import {buildCantonesParagraphInput} from '../cantones-workflow.mjs';
import {SOURCE_WARNING_POLICY,sourceWarningHash} from '../source-uncertainty.mjs';
import {ENGLISH_QUALITY_POLICY} from '../english-quality.mjs';

const fixture=()=>({sourceWarningPolicy:SOURCE_WARNING_POLICY,rows:[
 {id:'a',start:1,end:3,yue:'指數升5%。',sourceIssues:[]},
 {id:'b',start:4,end:6,yue:'資金喺入邊輪轉。',sourceIssues:[]}
]});
const settings={rules:{version:'synthetic'},policy:{},qualityPolicy:ENGLISH_QUALITY_POLICY};

test('offline and production input construction preserve source, facts and warning boundaries without leaking raw evidence',()=>{
 const p=fixture();p.rows[1].visualTerms=[{text:'UNPROVEN EXTRA CHART CLAIM',frameIds:[]}];
 const original=structuredClone(p),input=buildCantonesParagraphInput(p,[p.rows[0]],settings,{glossary:'S&P 500'});
 assert.deepEqual(p,original);assert.equal(input.glossary,'S&P 500');assert.equal(input.referenceIncluded,false);
 assert.equal(input.targetRows[0].yue,p.rows[0].yue);assert.equal(input.completeSource.length,2);
 assert.ok(input.sourceQualityFacts.length);assert.ok(!JSON.stringify(input).includes('UNPROVEN EXTRA'));
 assert.deepEqual(input.sourceWarnings,[]);assert.deepEqual(input.contextSourceWarnings,[]);
});

test('a new unresolved context issue changes translation input and cache identity even when every source word is unchanged',()=>{
 const p=fixture(),next=structuredClone(p);
 next.rows[1].sourceIssues=[{text:'入邊',suggestion:'入面',reason:'原音近音歧義，需要回聽。',action:'requires-review',frameIds:[]}];
 const before=buildCantonesParagraphInput(p,[p.rows[0]],settings),after=buildCantonesParagraphInput(next,[next.rows[0]],settings);
 assert.deepEqual(before.targetRows,after.targetRows);assert.deepEqual(before.completeSource,after.completeSource);
 assert.deepEqual(before.sourceQualityFacts,after.sourceQualityFacts);assert.notDeepEqual(before,after);
 assert.equal(after.contextSourceWarnings[0].id,'b');assert.equal(after.contextSourceWarnings[0].humanConfirmed,false);
 assert.equal(after.contextSourceWarnings[0].candidateNotVerified,'入面');
 assert.notEqual(sourceWarningHash(p),sourceWarningHash(next));
 const informational=structuredClone(p);informational.rows[1].sourceIssues=[{text:'資金',reason:'一般提醒。',action:'informational'}];
 assert.deepEqual(buildCantonesParagraphInput(informational,[informational.rows[0]],settings),before);
});
