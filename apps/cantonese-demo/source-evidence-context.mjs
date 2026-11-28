import {digest} from './model-client.mjs';

export const SOURCE_EVIDENCE_CONTEXT_POLICY='recorded-source-evidence-v1';
export const SOURCE_EVIDENCE_INSTRUCTIONS=`Recorded machine evidence accompanies the approved source and the complete unresolved warning history. Read them together. An older warning is not necessarily the latest state of the evidence. A record supports only its exact term/unit correction and cited object; it does not prove the original audio, tense, causality or surrounding sentence. Same-video spelling support is not a screenshot of this utterance. Machine acceptance is not human confirmation. Do not revert approved text based only on an older warning, and do not suppress unresolved source risks. No record here claims that the current translation model has seen the image.`;
const sha=s=>typeof s==='string'&&/^[a-f\d]{64}$/iu.test(s);
const present=(text,term)=>typeof term==='string'&&term.trim()&&String(text).normalize('NFKC').toLowerCase().includes(term.normalize('NFKC').toLowerCase());

// Projection of existing accepted records, not a new visual adjudication.
// Malformed, stale and orphan inherited evidence remains explicitly rejected.
export function recordedSourceEvidence(project){
 const records=[],unusable=[];
 for(const row of project.rows)for(const change of row.focusedEvidenceChanges??[]){
  const decision=change.evidenceDecision,e=decision?.evidence;
  let reason=null;
  if(!sha(project.sourceHash))reason='missing-media-fingerprint';
  else if(!decision?.accept||!e||e.objectMatch!=='same-object'||e.legibility!=='clear'||!e.observedText?.trim()||!sha(e.frameSha256)||!Number.isFinite(e.frameTime)||!change.frameIds?.includes(e.frameId))reason='incomplete-accepted-machine-record';
  else if(!present(row.yue,change.to)||present(row.yue,change.from))reason='correction-not-current';
  else if(change.basis==='visual'&&(e.frameTime<row.start-1||e.frameTime>row.end+1))reason='frame-outside-local-interval';
  else if(!['visual','same-video-entity'].includes(change.basis))reason='unsupported-evidence-basis';
  else if(change.basis==='same-video-entity'){
   const origin=project.rows.find(r=>r.id===change.evidenceFromRowId);
   const match=origin?.focusedEvidenceChanges?.some(c=>c.basis==='visual'&&c.to===change.to&&present(origin.yue,c.to)&&!present(origin.yue,c.from)&&c.evidenceDecision?.accept&&
    c.evidenceDecision.evidence?.frameId===e.frameId&&c.evidenceDecision.evidence?.frameSha256===e.frameSha256&&
    c.evidenceDecision.evidence?.observedText===e.observedText&&c.evidenceDecision.evidence?.objectMatch==='same-object'&&c.evidenceDecision.evidence?.legibility==='clear'&&
    c.frameIds?.includes(e.frameId)&&e.frameTime>=origin.start-1&&e.frameTime<=origin.end+1);
   if(!match)reason='missing-current-direct-origin';
  }
  if(reason){unusable.push({id:row.id,from:change.from,to:change.to,reason});continue;}
  const record={id:row.id,sourceText:row.yue,from:change.from,to:change.to,category:change.category,basis:change.basis,
   originRowId:change.evidenceFromRowId??row.id,observedText:e.observedText,frameId:e.frameId,frameSha256:e.frameSha256,frameTime:e.frameTime,
   sourceObject:e.sourceObject,frameObject:e.frameObject,status:'recorded-machine-accepted-not-human-confirmed',humanConfirmed:false,
   imageBytesRechecked:false,audioVerified:false,scope:change.basis==='visual'?'local visual correction':'same-video spelling only'};
  records.push({...record,recordFingerprint:digest({sourceHash:project.sourceHash,start:row.start,end:row.end,sourceUnits:row.sourceUnits,record})});
 }
 return {policy:SOURCE_EVIDENCE_CONTEXT_POLICY,sourceHash:project.sourceHash,records,unusable,instructions:SOURCE_EVIDENCE_INSTRUCTIONS,
  warningsResolved:0,sourceModified:false,fingerprint:digest({sourceHash:project.sourceHash,records,unusable})};
}
