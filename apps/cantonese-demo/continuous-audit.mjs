export const CONTINUOUS_AUDIT_POLICY='continuous-paragraph-v1';
// Experimental presentation of the exact English, without segmentation changes.
export function continuousView(rows){
 if(!Array.isArray(rows)||!rows.length||new Set(rows.map(r=>r.id)).size!==rows.length)throw Error('Unique ordered rows are required');
 let english='',cantonese='';const spans=[];
 for(const row of rows){
  if(typeof row.en!=='string'||!row.en.trim()||typeof row.yue!=='string'||!row.yue.trim())throw Error('Both tracks are required');
  if(spans.length){english+=' ';cantonese+=' ';}
  const span={id:row.id,englishStart:english.length,cantoneseStart:cantonese.length};
  english+=row.en;cantonese+=row.yue;
  spans.push({...span,englishEnd:english.length,cantoneseEnd:cantonese.length});
 }
 return {english,cantonese,spans,offsetUnit:'JavaScript UTF-16 code units',
  instruction:'This is the exact concatenation of targetRows in order, separated only by spaces. Read the whole paragraph before judging fragments. Spans map text back to original IDs. This view does not prove the translation correct. Preserve true omissions, repetition, tense, causal and source-uncertainty findings.'};
}
