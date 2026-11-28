import {englishReviewPatchGroups} from './english-quality.mjs';

export const PARAGRAPH_GUARD_POLICY='paragraph-relations-v1';
const tokens=s=>String(s).toLowerCase().match(/[a-z]+(?:'[a-z]+)?/gu)??[];
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const numeric=rows=>rows.map(r=>r.en).join(' ').match(/\d+(?:[,.]\d+)*/gu)??[];

export function boundaryRepetitions(rows) {
 const found=[];
 for(let i=1;i<rows.length;i++){
  const a=rows[i-1],b=rows[i];
  if(/[.!?]["'”’]?\s*$/u.test(a.en)||!/^\s*(?:that|which|who|whose)\b/iu.test(b.en))continue;
  const left=tokens(a.en),right=tokens(b.en);
  for(let n=Math.min(8,left.length,right.length);n>=2;n--){
   if(same(left.slice(-n),right.slice(0,n))){found.push({leftId:a.id,rightId:b.id,phrase:right.slice(0,n).join(' ')});break;}
  }
 }
 return found;
}

// Hold complete linked patch groups, not individual edits from a multi-cue
// move. The original source and draft remain available with review warnings.
export function guardParagraphReview(rows,review,applyReview) {
 const baseline=new Set(boundaryRepetitions(rows).map(r=>JSON.stringify(r)));
 const groups=englishReviewPatchGroups(review),held=[],events=[];
 let patches=[...review.patches],result;
 for(let pass=0;pass<=groups.length;pass++){
  result=applyReview(rows,{...review,patches});
  const introduced=boundaryRepetitions(result).filter(r=>!baseline.has(JSON.stringify(r)));
  if(!introduced.length)break;
  const ids=new Set(introduced.flatMap(r=>[r.leftId,r.rightId]));
  const rejected=new Set(groups.filter(g=>g.some(p=>!p.rejected&&patches.includes(p)&&ids.has(p.id))).flatMap(g=>g.filter(p=>!p.rejected)));
  const removed=patches.filter(p=>rejected.has(p));
  if(!removed.length)throw Error('New boundary repetition has no tracked review patch');
  held.push(...removed);events.push(...introduced);patches=patches.filter(p=>!rejected.has(p));
 }
 if(boundaryRepetitions(result).some(r=>!baseline.has(JSON.stringify(r))))throw Error('Boundary guard did not converge');
 const output=result.map(row=>({...row,englishQuestions:[...(row.englishQuestions??[]),...held.filter(p=>p.id===row.id).map(p=>({
  id:row.id,reason:'局部修改會新增相鄰字幕的重複從句；整組關聯修改未採納，保留原譯待覆核。',rejectedPatch:p,kind:'paragraph-boundary-held'}))]}));
 return {rows:output,heldPatches:held,events,policy:PARAGRAPH_GUARD_POLICY};
}

const contrast=/(?:但[係系是]|不過|不过|然而)/gu;
const cause=/因|由[於于]|所以|故此|以致|導致|导致|\bbecause\b|\btherefore\b|多得|拜.{0,8}所賜/iu;
const restriction=/(?:啫|只有|只係|只系|只是|僅|仅|淨係|净系)/gu;

// Narrow source-grounded relation repairs. Never globally replace because.
// Ambiguous/causal paragraphs remain unchanged with an explicit warning.
export function repairParagraphRelations(rows) {
 const output=rows.map(r=>({...r})),repairs=[],held=[];
 const source=rows.map(r=>r.yue).join(' '),hasCausalSource=cause.test(source);
 const record=(row,from,to,rule,sourceIds,sourceQuote)=>{
  if(from===to)return;
  if(!row.en.includes(from)||row.en.indexOf(from)!==row.en.lastIndexOf(from))throw Error('Relation repair needs an exact unique span');
  row.en=row.en.replace(from,to);const repair={id:row.id,from,to,rule,sourceIds,sourceQuote,policy:PARAGRAPH_GUARD_POLICY,humanConfirmed:false};
  row.paragraphRepairs=[...(row.paragraphRepairs??[]),repair];repairs.push(repair);
 };
 for(const [index,row] of output.entries()){
  const marks=[...row.yue.matchAll(contrast)],causal=[...row.en.matchAll(/\bbecause\b/giu)];
  if(marks.length!==1||causal.length!==1||/\b(?:but|however|nevertheless|yet)\b/iu.test(row.en))continue;
  const after=row.yue.slice(marks[0].index+marks[0][0].length).replace(/[\s，,。.!！?？；;：:]/gu,'');
  if(after.length<4)continue;
  const previous=output[index-1],cleft=previous&&/\bit\s+(?:is|was)\s+(?:only\s+)?[^.!?;]{3,100}$/iu.test(previous.en);
  const alignedContinuation=/^[\s，,]*[係系].{1,24}?啫[\s，,]*但[係系是]/u.test(row.yue)&&
   /^(?:that|which)\s+(?:(?:is|are|was|were)\s+)?[A-Za-z][A-Za-z '-]{0,50}[,;]\s*because\b/iu.test(row.en);
  const restrictiveHead=row.yue.slice(0,marks[0].index);
  if(hasCausalSource||!cleft||!alignedContinuation||/[唔未不冇無无沒没]/u.test(restrictiveHead)||/\bbecause\s+of\b/iu.test(row.en)){
   held.push({id:row.id,reason:'源稿同段含因果或英語結構不適合精確替換；保留 because，需人工判定其與轉折的對應。',kind:'ambiguous-contrast'});
   continue;
  }
  record(row,causal[0][0],/^[A-Z]/u.test(causal[0][0])?'But':'but','explicit-contrast-not-cause',[previous.id,row.id],previous.yue+' '+row.yue);
 }
 for(let i=1;i<output.length;i++){
  const a=output[i-1],b=output[i],local=a.yue+' '+b.yue;
  if((local.match(restriction)??[]).length!==1||/唔.{0,2}(?:只|淨|净)|不只|不僅|不仅|唔單止/u.test(local)||
    !/^[\s，,]*[係系].{1,24}?啫[\s，,]*但[係系是]/u.test(b.yue))continue;
  const head=a.en.match(/\bit\s+(?:is|was)\s+(?:only\s+)?[^.!?;]{3,100}$/iu);
  const tail=b.en.match(/^(?:that|which|who)\s+[A-Za-z][A-Za-z '-]{0,60}?(?=\s*[,;]\s*but\b)/iu);
  if(!head||!tail||/\b(?:not|never|no)\b|n't\b/iu.test(head[0]+' '+tail[0])||/[唔未不冇無无沒没]/u.test(b.yue.split(/但[係系是]/u)[0])||
    (head[0].match(/\bonly\b/giu)??[]).length>1||(tail[0].match(/\bonly\b/giu)??[]).length>1)continue;
  if(!/\bit\s+(?:is|was)\s+only\b/iu.test(head[0]))
   record(a,head[0],head[0].replace(/\b(it\s+(?:is|was))\s+/iu,'$1 only '),'restrictive-cleft-placement',[a.id,b.id],local);
  if(/\s+only$/iu.test(tail[0]))record(b,tail[0],tail[0].replace(/\s+only$/iu,''),'restrictive-cleft-placement',[a.id,b.id],local);
 }
 if(!same(numeric(rows),numeric(output)))throw Error('Paragraph relation repair changed a numeric token');
 const final=output.map(row=>({...row,englishQuestions:[...(row.englishQuestions??[]),...held.filter(h=>h.id===row.id)]}));
 return {rows:final,repairs,held,policy:PARAGRAPH_GUARD_POLICY};
}
