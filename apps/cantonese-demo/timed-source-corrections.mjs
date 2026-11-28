// Approved wording may differ from ASR. Only coarsen the changed span: no
// corrected word receives an invented individual timestamp. Unchanged atoms
// outside the span retain their original acoustic times and identities.
export function reconcileTimedSource(row) {
  const units = row.sourceTimeline;
  const compact = s => String(s ?? '').replace(/\s/gu, '');
  if (!Array.isArray(units) || !units.length || !Array.isArray(row.sourceUnits) ||
      JSON.stringify(units.flatMap(u => u.sourceUnits)) !== JSON.stringify(row.sourceUnits) ||
      units[0].start !== row.start || Math.max(...units.map(u => u.end)) !== row.end) return row;
  const raw = units.map(u => compact(u.text)).join(''), approved = compact(row.yue);
  if (raw === approved) return row;
  if (!approved || units.some((u,i)=> !Number.isFinite(u.start)||!Number.isFinite(u.end)||u.end<u.start||
      (i && u.start < units[i-1].start))) return row;
  let prefix = 0, suffix = 0;
  while (prefix < Math.min(raw.length, approved.length) && raw[prefix] === approved[prefix]) prefix++;
  while (suffix < raw.length-prefix && suffix < approved.length-prefix && raw[raw.length-1-suffix] === approved[approved.length-1-suffix]) suffix++;
  let changedStart=prefix,changedEnd=raw.length-suffix;
  for(const token of new Intl.Segmenter('zh-Hant',{granularity:'word'}).segment(raw)){
    if(!token.isWordLike)continue;
    const start=token.index,end=start+token.segment.length;
    if(changedStart>start&&changedStart<end)changedStart=start;
    if(changedEnd>start&&changedEnd<end)changedEnd=end;
  }
  const starts = []; let offset = 0;
  for (const unit of units) { starts.push(offset); offset += compact(unit.text).length; }
  starts.push(offset);
  let first = units.findIndex((u,i)=>starts[i+1] > changedStart);
  if (first < 0) first = units.length-1; // insertion at the end belongs to the final atom
  let last = first;
  while (last+1 < units.length && starts[last+1] < changedEnd) last++;
  const left = starts[first], right = approved.length-(raw.length-starts[last+1]);
  // Recover the exact approved substring, including internal whitespace.
  const positions = []; for(let i=0;i<row.yue.length;i++)if(!/\s/u.test(row.yue[i]))positions.push(i);
  const text = right > left ? row.yue.slice(positions[left], right === positions.length ? row.yue.length : positions[right]) : '';
  const span = units.slice(first,last+1);
  const replacement = { text, start: span[0].start, end: Math.max(...span.map(u=>u.end)), sourceUnits:span.flatMap(u=>u.sourceUnits),
    timingAuthority:'approved-correction-span', individualCorrectedWordTimesKnown:false };
  const sourceTimeline = [...units.slice(0,first),replacement,...units.slice(last+1)];
  if (compact(sourceTimeline.map(u=>u.text).join('')) !== approved ||
      JSON.stringify(sourceTimeline.flatMap(u=>u.sourceUnits)) !== JSON.stringify(row.sourceUnits)) return row;
  return {...row,sourceTimeline,timedCorrection:{policy:'coarsened-approved-span-v1',sourceUnits:replacement.sourceUnits,
    originalText:span.map(u=>u.text).join(''),approvedText:text,individualCorrectedWordTimesKnown:false}};
}

// Keep an explicitly joined cause/result relation in one acoustic atom. English
// may reorder the relation inside that interval, but cannot move its result to
// an earlier display part which only contains the spoken cause.
export function protectCausalTiming(row) {
  if(row.semanticJoin!=='explicit-cause-result'||!row.sourceTimeline?.length)return row;
  const compact=s=>s.replace(/\s/gu,''),units=row.sourceTimeline;
  const text=units.map(u=>compact(u.text)).join('');
  if(text!==compact(row.yue))return row;
  const relation=/因[為为][^。！？!?；;]*?(?:咁|所以|因此|因而)[^。！？!?；;]*(?:[。！？!?；;]|$)/u.exec(text);
  if(!relation)return row;
  let offset=0;const starts=units.map(u=>{const n=offset;offset+=compact(u.text).length;return n;});starts.push(offset);
  const first=units.findIndex((u,i)=>starts[i+1]>relation.index);
  let last=first;while(last+1<units.length&&starts[last+1]<relation.index+relation[0].length)last++;
  if(first<0||first===last)return row;
  const span=units.slice(first,last+1),atom={text:span.map(u=>u.text).join(''),start:span[0].start,end:Math.max(...span.map(u=>u.end)),sourceUnits:span.flatMap(u=>u.sourceUnits),timingAuthority:'indivisible-cause-result'};
  return {...row,sourceTimeline:[...units.slice(0,first),atom,...units.slice(last+1)],protectedTimingRelations:[{kind:'cause-result',sourceUnits:atom.sourceUnits,start:atom.start,end:atom.end}]};
}
