import {boundaryRepetitions} from './paragraph-guard.mjs';

// Opt-in diagnostic, not a substitution dictionary or a semantic oracle.
export const PARAGRAPH_CONTEXT_POLICY='paragraph-context-check-v1';
export const PARAGRAPH_CONTEXT_INSTRUCTIONS=`Read all target English cues as one continuous paragraph before checking individual cues. A cue boundary is not a sentence boundary. Preserve explicit source situations (for example a declining session), restriction, contrast, negation, tense, entities and quantities. A nearby mention of a decline does not necessarily preserve a later explicit contrast. If a pronoun plus auxiliary trails off before the next cue restarts the named subject, check whether this is intentional spoken self-correction or an accidental broken translation. For readable subtitles, propose minimal linked edits only when the same subject and full meaning are established; preserve modifiers such as finally when relocating a clause. Do not delete a source claim, emphasis or uncertainty to make the prose smoother. Detector findings are questions, not proven errors or permission to invent missing content. Preserve correct wording; do not rewrite the paragraph wholesale.`;

export function paragraphContextIssues(rows) {
 const issues=[];
 for(const r of boundaryRepetitions(rows))issues.push({id:r.rightId,lang:'en',severity:'style',status:'suspected',kind:'existing-relative-repetition',
  relatedIds:[r.leftId,r.rightId],quote:rows.find(x=>x.id===r.rightId).en,
  reason:'相鄰字幕連讀可能重複從句；核對原稿是否有意重複，不可直接刪字。'});
 for(let i=0;i<rows.length;i++){
  const row=rows[i],en=String(row.en??''),yue=String(row.yue??'');
  // Only flag an explicit source market situation aligned with an English
  // generic demonstrative situation. No broad word-absence scoring.
  const situation=yue.match(/(?:今日|今天|當日|当日).{0,16}(?:跌市|下跌市況|下跌市况).{0,6}(?:入[邊边]|[中內内])/u);
  const generic=/\b(?:in|during)\s+(?:(?:a|the|this|such a)\s+)?(?:market|session|day)\s+(?:like this|such as this)\b/iu.test(en);
  if(situation&&generic&&!/\b(?:falling|declining|down|sell[- ]?off|bearish|lower|dropping)\b/iu.test(en))
   issues.push({id:row.id,lang:'en',severity:'style',status:'suspected',kind:'explicit-market-situation',quote:en,sourceQuote:situation[0],relatedIds:[row.id],
    reason:'原稿明說當日跌市，譯文的「這樣的市場」可能弱化該情境。請連同鄰句核對；保留跌市與部分股票上升的對照，不推斷跌幅。'});
  const next=rows[i+1];if(!next||!en.trim()||!String(next.en??'').trim())continue;
  // A dash is required: don't flag ordinary cross-cue auxiliary continuations,
  // complete sentences, or "they have ... risen". No entity/coreference guess.
  const unfinished=en.match(/\b(?:and\s+|but\s+)?(?:they|it|he|she|we|I)\s+(?:have|has|had|are|is|was|were|will|would|can|could)\s*(?:(?:finally|now|already|also|just)\s*)?[—–-]\s*$/iu);
  const restart=/^\s*(?:(?:the|these|those)\s+)?(?:[A-Za-z][\w'-]*\s+){1,6}(?:have|has|had|are|is|was|were|will|would|can|could)\b/iu.test(next.en);
  if(unfinished&&restart&&!/^\s*(?:or|but|and|because|although|if|unless|when|whether)\b/iu.test(next.en))issues.push({id:row.id,lang:'en',severity:'style',status:'suspected',kind:'auxiliary-subject-restart',quote:unfinished[0],
   relatedIds:[row.id,next.id],sourceQuote:yue+' '+next.yue,
   reason:'前句停在主語／助動詞，後句重新起主語。可能是口播自我修正，也可能是譯文接續失敗；核對後成組修改，保留 finally 等原意，不自動刪除。'});
 }
 return issues;
}
