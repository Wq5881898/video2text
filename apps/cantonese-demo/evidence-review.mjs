import { scanTerminology } from './terminology-review.mjs';
import { applyLocalChanges,REVIEW_TOOL } from './visual-review.mjs';
import { sourceQualityFacts } from './english-quality.mjs';

export const EVIDENCE_REVIEW_POLICY='typed-evidence-review-v1';
export function evidenceReviewTool(base=REVIEW_TOOL){
 const tool=structuredClone(base),issue=tool.input_schema.properties.rows.items.properties.issues.items,change=tool.input_schema.properties.rows.items.properties.changes.items;
 if(!issue.required.includes('action'))issue.required.push('action');issue.properties.action={type:'string',enum:['requires-review','informational']};
 if(!change.required.includes('visualEvidence'))change.required.push('visualEvidence');
 change.properties.visualEvidence={type:['object','null'],required:['frameId','observedText','objectMatch','sourceObject','frameObject','valueRole','legibility'],properties:{
  frameId:{type:'string'},observedText:{type:'string'},objectMatch:{type:'string',enum:['same-object','uncertain','different-object']},sourceObject:{type:'string'},frameObject:{type:'string'},
  valueRole:{type:'string',enum:['identity','indicator-period','spoken-value','reference-value','unrelated']},legibility:{type:'string',enum:['clear','unclear']}}};
 return tool;
}
const common=new Set(("i me my mine we us our you your he his she her it its they them their a an the and or but so because as if then than that this these those to of in on at for from with without by is am are was were be been being do does did have has had can could will would shall should may might not no yes ok okay oh uh um ah eh well now today yesterday tomorrow hello hey hi bye right really very pretty quite just also only still already again more most much many some any all there here how what when where why who which since before after about around almost kind like one two three four five six seven eight nine ten year years day days month months people person friend friends food good bad little small big speak speaking spoken say saying said learn learned learning write writing remember don't doesn't isn't aren't it's i'm i'll i've").split(/\s+/u));
const financial=/指[數数]|股票|股市|市場|市场|均[線线]|債券|债券|利[率息]|息口|板[塊块]|技術|技术|期[貨货]|基金|\b(?:market|stock|index|sector|bond|yield|chart|rate|S&P|Nasdaq|Russell|MA)\b/iu;
const norm=s=>String(s??'').normalize('NFKC').replace(/\s/gu,'').toLowerCase();

export function planEvidenceReviews(rows,lexicon){
 const checks=[];
 const add=check=>{if(!checks.some(c=>c.rowId===check.rowId&&norm(c.text)===norm(check.text)&&c.action===check.action))checks.push(check);};
 for(const hit of scanTerminology(rows,lexicon).filter(h=>h.contextMatches)){
  const action=hit.status!=='confirmed'?'listen-or-review':hit.mode==='audio'?'required-audio-check':hit.mode==='review'?'listen-or-review':hit.mode==='visual'?'required-frame-check':'confirmed-term-correction';
  add({rowId:hit.rowId,time:hit.start,text:hit.from,ruleId:hit.ruleId,trigger:'known-error',action,priority:hit.mode==='context'&&hit.status==='confirmed'?20:100,
   channels:hit.status!=='confirmed'?['audio']:hit.mode==='context'?['dictionary']:['audio','review'].includes(hit.mode)?['audio']:['frame'],
   sampleTimes:hit.mode==='visual'?[Math.max(0,hit.start-1),hit.start,hit.start+1]:[]});
 }
 for(let index=0;index<rows.length;index++){
  const row=rows[index],context=rows.slice(Math.max(0,index-1),index+2).map(r=>r.yue).join(' '),technical=financial.test(context);
  const matches=[...row.yue.matchAll(/(?:\d[\d,.]*|[零〇一二兩两三四五六七八九十百千萬万億亿點点廿卅]+)(?:\s*(?:個|个)?\s*(?:percent\b|[%％]|天(?:平均[線线]|均[線线])|年|歲|岁|點|点|厘|釐))|\b\d{4}\b|\b\d+[.,]\d+\b|\b(?:[A-Z]\s+){1,5}[A-Z]\b|\b[A-Z][A-Z\d&.-]{1,8}\b/gu)];
  for(const match of matches){
   if(['OK','TV','II','III'].includes(match[0].replace(/\s/gu,''))||checks.some(c=>c.rowId===row.id&&norm(c.text).includes(norm(match[0]))))continue;
   add({rowId:row.id,time:row.start,text:match[0],ruleId:null,trigger:'quantity-or-code',action:'frame-check',priority:60,channels:['frame-if-readable'],technicalContext:technical,sampleTimes:[row.start]});
  }
  for(const term of lexicon.protectedTerms??[])if(term&&row.yue.toLowerCase().includes(term.toLowerCase())&&technical){
   if(checks.some(c=>c.rowId===row.id&&norm(c.text).includes(norm(term))))continue;
   add({rowId:row.id,time:row.start,text:term,ruleId:null,trigger:'known-technical-term',action:'frame-check',priority:50,channels:['frame-if-readable'],technicalContext:true,sampleTimes:[row.start]});
  }
  for(const match of row.yue.matchAll(/[A-Za-z][A-Za-z&.-]*/gu)){
   const text=match[0],bare=text.replace(/[.-]+$/u,'');
   if(common.has(bare.toLowerCase())||bare.length<2||!/^[A-Z]|[a-z][A-Z]/u.test(bare)||checks.some(c=>c.rowId===row.id&&norm(c.text).includes(norm(bare))))continue;
   add({rowId:row.id,time:row.start,text:bare,ruleId:null,trigger:'possible-name',action:'frame-if-readable',priority:30,channels:['frame-if-readable'],technicalContext:technical,sampleTimes:[row.start]});
  }
 }
 return checks;
}

export function sourceFramePlan(targets,triggers,inventory,duration){
 const frames=[],decisions=[];
 const add=(time,rowId,reason)=>{const bounded=Math.max(0,Math.min(duration-.05,Math.round(time*10)/10));let f=frames.find(f=>Math.abs(f.time-bounded)<.11);if(!f){f={time:bounded,rowIds:[],reasons:[]};frames.push(f);}if(!f.rowIds.includes(rowId))f.rowIds.push(rowId);if(!f.reasons.includes(reason))f.reasons.push(reason);};
 for(const row of targets){
  const checks=triggers.filter(t=>t.rowId===row.id),near=(inventory?.frames??[]).filter(f=>f.time>=row.start-15&&f.time<=row.end+5);
  const required=checks.some(c=>c.action==='required-frame-check');
  const technical=checks.some(c=>c.technicalContext)||financial.test(row.yue);
  const knownTextless=near.length&&near.every(f=>f.hasReadableText===false&&f.sceneType!=='chart'&&f.sceneType!=='slide');
  const reason=required?'required-term-frame':technical?'technical-source':!knownTextless?'visible-or-unknown-screen':'textless-context';
  const take=required||technical||!knownTextless;
  if(take){add((row.start+row.end)/2,row.id,reason);if(required){add(row.start,row.id,reason);add(Math.min(row.end,row.start+1),row.id,reason);}}
  decisions.push({rowId:row.id,decision:take?'attach-frame':'no-per-cue-ocr',reason,hasMandatoryFrame:required});
 }
 // Keep one same-time frame for each textless batch. A fallible inventory does
 // not become a claim that no words appeared anywhere in the video.
 if(!frames.length&&targets.length){const row=targets[0];add((row.start+row.end)/2,row.id,'textless-batch-anchor');}
 return {policy:EVIDENCE_REVIEW_POLICY,frames:frames.sort((a,b)=>a.time-b.time),decisions};
}

export function visualCorrectionDecision(change,row,{frames=[],inventory,pending=[],lexicon}={}){
 if(typeof change.from!=='string'||!change.from||!row.yue.includes(change.from))return {accept:false,reason:'修改未引用原文確切字串。'};
 const matches=pending.filter(p=>p.rowId===row.id&&(change.from.includes(p.from)||p.from.includes(change.from)));
 if(change.confidence!=='high')return {accept:false,reason:'修改置信度不足。'};
 if(matches.some(p=>p.status!=='confirmed'||['audio','review'].includes(p.mode)))return {accept:false,reason:'此詞要求原音核實或尚未確認；圖片或文字推斷不能替代回聽。'};
 if(change.basis!=='visual'){
  if(norm(change.from)===norm(change.to))return {accept:true,reason:'僅正字／空白格式規整。'};
  return {accept:false,reason:'沒有可驗證的同期圖證；已知可直接規整的術語由詞庫處理，其餘保留待核。'};
 }
 const proof=change.visualEvidence;
 const known=matches.map(m=>lexicon?.rules?.find(r=>r.id===m.ruleId)).filter(Boolean);
 const identityMatches=proof&&known.some(r=>{
  const identity=r.evidenceIdentity;if(!identity||norm(change.to)!==norm(r.canonical))return false;
  const aliases=[identity.canonical,...(identity.aliases??[])].map(norm).sort((a,b)=>b.length-a.length);
  const sameIdentity=value=>{let rest=norm(value),steps=0;while(rest&&steps++<8){const alias=aliases.find(a=>rest.startsWith(a));if(!alias)return false;rest=rest.slice(alias.length);}return !rest;};
  return sameIdentity(proof.sourceObject)&&sameIdentity(proof.frameObject);
 });
 if(!proof||proof.objectMatch!=='same-object'||proof.legibility!=='clear'||typeof proof.sourceObject!=='string'||typeof proof.frameObject!=='string'||typeof proof.observedText!=='string'||!proof.sourceObject.trim()||(!identityMatches&&norm(proof.sourceObject)!==norm(proof.frameObject))||!proof.observedText.trim())return {accept:false,reason:'缺少清楚可讀、同一對象的結構化圖證。'};
 if(!['identity','indicator-period','spoken-value'].includes(proof.valueRole))return {accept:false,reason:'畫面是參考值或其他對象，不能用來改口述內容。'};
 const frame=frames.find(f=>f.id===proof.frameId&&change.frameIds.includes(f.id));
 if(!frame?.sha256||frame.time<row.start-2||frame.time>row.end+2)return {accept:false,reason:'圖證未附於本次請求、缺少影像指紋或時間不符。'};
 const observed=norm(proof.observedText),ocr=(inventory?.frames??[]).find(f=>f.frameId===frame.id);
 if(ocr?.hasReadableText===false)return {accept:false,reason:'畫面讀字結果與本次修改證據衝突，需人工核圖。'};
 if(ocr){const text=norm([ocr.title,...(ocr.terms??[])].join(' '));if(!text.includes(observed))return {accept:false,reason:'獨立畫面讀字未支持這段觀察文字；保留待審，不將OCR當成真值。'};}
 if(known.some(r=>r.id==='ma200')&&proof.valueRole!=='indicator-period')return {accept:false,reason:'均線詞庫要求指標周期證據；畫面價格或其他數值不能代替周期。'};
 const supported=observed.includes(norm(change.to))||known.some(r=>r.evidencePattern&&new RegExp(r.evidencePattern,'iu').test(proof.observedText))||change.category==='unit'&&/\b(?:Chg|Change)\s*[+-]?\d/iu.test(proof.observedText);
 if(!supported)return {accept:false,reason:'圖中實際文字未支持所提替換內容。'};
 const number=change.category==='number'||change.category==='unit'||/[\d零〇一二兩两三四五六七八九十百千萬万億亿點点廿卅]/u.test(change.from+change.to);
 if(['number','unit'].includes(change.category)&&!known.some(r=>['number','unit'].includes(r.category))){
  const next={...row,yue:applyLocalChanges(row.yue,[change])};
  const before=sourceQualityFacts([row]).filter(f=>f.type==='explicit-quantity'),after=sourceQualityFacts([next]).filter(f=>f.type==='explicit-quantity');
  const chg=proof.observedText.match(/\b(?:Chg|Change)\s*([+-]?[\d,]+(?:\.\d+)?)\s*\(\s*([+-]?[\d,]+(?:\.\d+)?)\s*%\s*\)/iu);
  const pair=before.find(b=>after.some(a=>a.value===b.value&&a.unit!==b.unit));
  const replacement=pair&&after.find(a=>a.value===pair.value&&a.unit!==pair.unit);
  const plotted=chg&&replacement&&(replacement.unit==='source-point'?Number(chg[1].replaceAll(',','')):Number(chg[2].replaceAll(',','')));
  if(!pair||!replacement||!chg||Math.abs(Math.abs(plotted)-replacement.value)>1e-8)return {accept:false,reason:'數量改動需對應的值／單位證據；只允許原數值不變、明確Chg欄位支持的點數／百分比單位糾正，不能拿現價替代變動幅度。'};
 }
 if(number&&/(?:大概|差唔多|約|约|左右|咁滯|around|approx)/iu.test(row.yue))return {accept:false,reason:'口述為約數，圖中精確值不能擴寫口述精度。'};
 const precision=s=>Math.max(0,...[...s.matchAll(/[\d零〇一二兩两三四五六七八九十百千萬万億亿][.點点]([\d零〇一二兩两三四五六七八九]+)/gu)].map(m=>m[1].length));
 if(number&&precision(change.to)>precision(change.from))return {accept:false,reason:'一般圖證不能增加口述小數精度；需本片明確授權或人工確認。'};
 return {accept:true,requiresHumanReview:true,reason:'同期附圖、清楚文字與同一對象通過機器校核；仍非人工核實。',evidence:{...proof,frameSha256:frame.sha256,frameTime:frame.time}};
}

export function quarantineEvidenceCorrections(payload,targets,context){
 const rejected=[];
 const rows=payload.rows.map(proposal=>{
  const original=targets.find(r=>r.id===proposal.id);if(!original)throw Error('Unknown evidence-review row');
  const changes=[],issues=[...proposal.issues];
  for(const change of proposal.changes){
   const decision=visualCorrectionDecision(change,original,context);
   if(decision.accept){changes.push({...change,evidenceDecision:decision});if(decision.requiresHumanReview)issues.push({text:change.from,suggestion:change.to,reason:decision.reason,frameIds:change.frameIds,action:'requires-review',kind:'machine-visual-correction'});}
   else{rejected.push({rowId:proposal.id,change,decision});issues.push({text:change.from,suggestion:change.to,reason:decision.reason,frameIds:change.frameIds??[],action:'requires-review',kind:'withheld-correction'});}
  }
  return {...proposal,changes,issues,yue:applyLocalChanges(original.yue,changes)};
 });
 return {payload:{...payload,rows},rejected};
}
