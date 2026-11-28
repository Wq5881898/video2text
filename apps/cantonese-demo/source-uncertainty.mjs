import { digest } from './model-client.mjs';

export const SOURCE_WARNING_POLICY='source-uncertainty-v1';
const unclear=text=>/\[[^\]\r\n]*(?:unclear|unintelligible|听不清|聽不清)[^\]\r\n]*\]/iu.test(text);

export function sourceQuestionItems(project,row){
 const issues=(row.sourceIssues??[]).filter(i=>i.action!=='informational').map(i=>({...i}));
 for(const trigger of row.triggers??[])if(['required-audio-check','listen-or-review'].includes(trigger.action))issues.push({text:trigger.text,suggestion:'',reason:'易錯詞庫要求回聽或審閱，文字模型的判斷不能替代原音證據。',frameIds:[]});
 for(const item of project.residualTerms??[])if(item.rowId===row.id&&row.yue.includes(item.from))issues.push({text:item.from,suggestion:item.to,reason:'Known terminology needs confirmation',frameIds:[]});
 if(unclear(row.yue))issues.push({text:row.yue,suggestion:'',reason:'Unresolved source words',frameIds:[]});
 if(row.confidence!=null&&row.confidence<.7)issues.push({text:row.yue,suggestion:'',reason:'Low recognition confidence; listen to the original',frameIds:[]});
 for(const issue of row.semanticIssues??[])if(issue.lang==='source')issues.push({text:issue.quote??row.yue,suggestion:'',reason:issue.reason,frameIds:[],origin:'source-meaning-audit'});
 return issues;
}

export function sourceReviewFingerprint(project,row){
 return digest({id:row.id,start:row.start,end:row.end,yue:row.yue,issues:sourceQuestionItems(project,row)});
}

export function pendingSourceWarnings(project){
 return project.rows.flatMap(row=>{
  const items=sourceQuestionItems(project,row);if(!items.length)return [];
  const review=row.sourceReview;
  const current=review?.fingerprint===sourceReviewFingerprint(project,row);
  if(current&&review.actor==='human'&&review.resolution==='confirmed')return [];
  const status=current&&review.resolution==='confirmed'?'assistant-checked':current?'unresolved':review?'review-outdated':'unconfirmed';
  return items.map((issue,index)=>({id:row.id,warningId:`${row.id}-${digest(issue).slice(0,12)}-${index}`,start:row.start,end:row.end,
   text:String(issue.text??''),suggestion:String(issue.suggestion??''),reason:String(issue.reason??'Source meaning needs review'),
   frameIds:Array.isArray(issue.frameIds)?issue.frameIds:[],status,
   reviewActor:current?review.actor:null,reviewNote:current?review.note:String(row.sourceReviewNote??''),
   sourceText:row.yue,origin:issue.origin??'source-review',humanConfirmed:false}));
 });
}

export function pendingSourceQuestions(project){
 const warnings=pendingSourceWarnings(project);
 return project.rows.flatMap(row=>{const issues=warnings.filter(w=>w.id===row.id);return issues.length?[{id:row.id,issues}]:[];});
}

export const sourceWarningHash=project=>digest(pendingSourceWarnings(project));
export function sourceWarningsForModel(project){
 // Suggestions are hypotheses, never replacement instructions. Keep exact
 // approved source separately and retain ambiguity through every model stage.
 return pendingSourceWarnings(project).map(({id,text,suggestion,reason,status,reviewActor,reviewNote})=>({id,text,
  candidateNotVerified:suggestion,reason,status,reviewActor,reviewNote,
  instruction:'Source evidence is unresolved. Do not turn this hypothesis into a verified name, number, action or relation. Preserve uncertainty and flag it.'}));
}
