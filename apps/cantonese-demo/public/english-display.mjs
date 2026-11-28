import { wrapCaption } from './subtitle-layout.mjs';

export const ENGLISH_DISPLAY = 'source-boundaries-v1';
export function displayAnchorSnapshot(row) {
  return JSON.stringify({start:row.start,end:row.end,sourceUnits:row.sourceUnits,
    sourceTimeline:row.sourceTimeline?.map(u=>[u.text,u.start,u.end,u.sourceUnits,u.timingAuthority??null])});
}

export function hasCurrentDisplayParts(row) {
  if(!Array.isArray(row.englishDisplayParts)||row.englishDisplayParts.length<2||row.englishTimingText!==row.en||row.englishTimingSource!==row.yue)return false;
  return row.englishTimingAnchors == null || row.englishTimingAnchors === displayAnchorSnapshot(row);
}
// Display cues can combine adjacent translation rows, but never invent an
// English word timestamp, delete a word, or change the editable source rows.
export function englishDisplayRows(project) {
  if (project.englishDisplayPolicy !== ENGLISH_DISPLAY) return project.rows;
  const compact = s => s.replace(/\s/gu, '');
  const prepared = project.rows.flatMap(row => {
    const parts = row.englishDisplayParts;
    if (!hasCurrentDisplayParts(row)) return [{ ...row, sourceRowIds: [row.id] }];
    const valid = parts.every((p, i) => typeof p.en === 'string' && p.en.trim() && Number.isFinite(p.start) && Number.isFinite(p.end) && p.end > p.start && p.start >= row.start && p.end <= row.end && (!i || p.start >= parts[i-1].end)) &&
      parts[0].start === row.start && parts.at(-1).end === row.end &&
      compact(parts.map(p=>p.en).join('')) === compact(row.en) &&
      JSON.stringify(parts.flatMap(p=>p.sourceUnits)) === JSON.stringify(row.sourceUnits);
    if (!valid) throw Error('Invalid persisted English display partition');
    return parts.map((p,i) => ({ ...row, ...p, id: `${row.id}-p${i+1}`, sourceRowIds: [row.id] }));
  });
  const output = [];
  for (const row of prepared) {
    const previous = output.at(-1);
    const text = previous ? `${previous.en.trim()} ${row.en.trim()}` : row.en;
    const short = previous && (previous.end - previous.start < 1.2 || row.end - row.start < 1.2);
    const sameSpeaker = previous && (previous.speaker == null || row.speaker == null || previous.speaker === row.speaker);
    const gap = previous ? row.start - previous.end : Infinity;
    const lines = wrapCaption(text, 'en').split('\n');
    if (short && sameSpeaker && gap >= 0 && gap < 1.2 && row.end - previous.start <= 7 &&
        lines.length <= 2 && lines.every(line => line.length <= 42)) {
      previous.en = text;
      previous.end = row.end;
      previous.stale = Boolean(previous.stale || row.stale);
      if(Array.isArray(previous.sourceUnits)&&Array.isArray(row.sourceUnits))previous.sourceUnits=[...previous.sourceUnits,...row.sourceUnits];
      previous.sourceRowIds = [...new Set([...previous.sourceRowIds, ...row.sourceRowIds])];
    } else output.push({ ...row, sourceRowIds: [...row.sourceRowIds] });
  }
  const owners = output.flatMap(r=>r.sourceRowIds).filter((id,i,all)=>!i||id!==all[i-1]);
  if (compact(output.map(r => r.en).join('')) !== compact(project.rows.map(r => r.en).join('')) ||
      JSON.stringify(owners) !== JSON.stringify(project.rows.map(r => r.id))) throw Error('English display coverage mismatch');
  if(project.rows.every(r=>Array.isArray(r.sourceUnits))&&JSON.stringify(output.flatMap(r=>r.sourceUnits))!==JSON.stringify(project.rows.flatMap(r=>r.sourceUnits)))throw Error('English display source-unit coverage mismatch');
  return output;
}
