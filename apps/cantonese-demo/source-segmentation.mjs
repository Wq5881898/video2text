import { joinRecognitionText } from './minimax-asr.mjs';

export const SOURCE_SEGMENTATION = 'semantic-boundaries-v1';
const terminal = /[。！？!?；;.]\s*$/u;
const punctuation = /[，,：:]\s*$/u;
const canon = text => String(text).replace(/\s/gu, '');
const identity = u => u.sourceUnits ?? [[u.chunkIndex, u.unitIndex]];

// A transport chunk is not a sentence. Long silence and an identified speaker
// change ARE barriers. No timing is interpolated and no recognized text is removed.
export function hardSourceBoundary(a, b) {
  return b.start - a.end >= 1.2 || (a.speaker != null && b.speaker != null && a.speaker !== b.speaker);
}

export function segmentSourceUnits(units, { protectedTerms = [], maxSeconds = 7, maxCharacters = 72 } = {}) {
  if (!Number.isFinite(maxSeconds) || maxSeconds <= 0 || !Number.isFinite(maxCharacters) || maxCharacters < 1) throw Error('Invalid segmentation limits');
  if (!units.length) return [];
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    if (!Number.isFinite(u.start) || !Number.isFinite(u.end) || u.end < u.start || u.start < 0 || (i && u.start < units[i - 1].start)) throw Error('Invalid source unit timing');
  }
  const sourceIds = units.flatMap(identity).map(id => JSON.stringify(id));
  if (new Set(sourceIds).size !== sourceIds.length) throw Error('Duplicate source unit identity');
  const rows = [];
  const emit = (group, boundaryWarning = false) => {
    const start = group[0].start, end = Math.max(...group.map(u => u.end));
    if (end <= start) throw Error('Source fragment has no positive timed interval');
    const text = joinRecognitionText(group.map(u => u.text));
    rows.push({ id: `s${String(rows.length + 1).padStart(4, '0')}`, start, end, yue: text,
      en: '', zh: '', confidence: null, speaker: group.find(u => u.speaker != null)?.speaker ?? null,
      language: 'yue', reviewed: false, stale: false, sourceUnits: group.flatMap(identity),
      sourceTimeline: group.map(u => ({ text: u.text, start: u.start, end: u.end, sourceUnits: identity(u) })),
      segmentation: SOURCE_SEGMENTATION,
      ...((end - start > maxSeconds || text.length > maxCharacters || boundaryWarning) ? { segmentationWarnings: [
        ...(end - start > maxSeconds || text.length > maxCharacters ? ['indivisible-source-span'] : []),
        ...(boundaryWarning ? ['forced-word-boundary'] : []),
      ] } : {}),
    });
  };
  const partition = block => {
    let full = ''; const cuts = [0];
    for (const u of block) { full = joinRecognitionText([full, u.text]); cuts.push(full.length); }
    const wordEnds = new Set([0, full.length]);
    const insideWords = new Set();
    for (const s of new Intl.Segmenter('zh-Hant', { granularity: 'word' }).segment(full)) {
      wordEnds.add(s.index + s.segment.length);
      if (s.isWordLike) for (let n = s.index + 1; n < s.index + s.segment.length; n++) insideWords.add(n);
    }
    // Protect configurable terminology and spoken amounts in addition to ICU words.
    const spans = [];
    for (const term of protectedTerms.filter(t => typeof t === 'string' && t.trim())) {
      let at = full.indexOf(term);
      while (at >= 0) { spans.push([at, at + term.length]); at = full.indexOf(term, at + term.length); }
    }
    for (const m of full.matchAll(/[\d零〇一二兩两三四五六七八九十百千萬万億亿點点]+(?:[.,]\d+)*(?:\s*(?:個|个)?\s*(?:percent|%|％|天|年|點|点|厘|釐))?/giu)) spans.push([m.index, m.index + m[0].length]);
    const cutCost = i => {
      if (i === block.length) return 0;
      const at = cuts[i], before = full.slice(0, at);
      if (spans.some(([a, b]) => at > a && at < b) || insideWords.has(at)) return 80;
      if (terminal.test(before)) return 0;
      if (punctuation.test(before)) return .8;
      const gap = block[i].start - block[i - 1].end;
      return gap >= .55 ? 1.2 : wordEnds.has(at) ? 3 : 7;
    };
    const n = block.length, costs = Array(n + 1).fill(Infinity), previous = Array(n + 1).fill(-1);
    costs[0] = 0;
    for (let end = 1; end <= n; end++) {
      let text = '', stop = block[end - 1].end;
      for (let start = end - 1; start >= 0; start--) {
        text = joinRecognitionText([block[start].text, text]); stop = Math.max(stop, block[start].end);
        const duration = stop - block[start].start;
        // Single supplied atoms may be long; retain and flag, never truncate.
        if (end - start > 1 && (duration > maxSeconds || text.length > maxCharacters)) break;
        if (duration <= 0 || !Number.isFinite(costs[start])) continue;
        const han = (text.match(/\p{Script=Han}/gu) ?? []).length;
        const size = han * 2 + text.length - han;
        const short = duration < 1 ? 14 * (1 - duration) + 6 : duration < 1.7 ? (1.7 - duration) * 3 : 0;
        // Prefer natural clauses, not a fixed-width grid; dense speech remains visible.
        const score = costs[start] + 2 + short + Math.max(0, duration - 4.8) * 2 + Math.max(0, size - 48) * .65 + cutCost(end);
        if (score < costs[end]) { costs[end] = score; previous[end] = start; }
      }
    }
    if (previous[n] < 0) throw Error('Cannot segment timed source without losing content');
    const groups = []; for (let end = n; end > 0;) { const start = previous[end]; groups.push({ units: block.slice(start, end), warning: cutCost(end) >= 80 || start > 0 && cutCost(start) >= 80 }); end = start; }
    for (const group of groups.reverse()) emit(group.units, group.warning);
  };
  let block = [];
  for (const u of units) {
    if (block.length && hardSourceBoundary(block.at(-1), u)) { partition(block); block = []; }
    block.push(u);
  }
  if (block.length) partition(block);
  // A topical noun followed by a because-clause is not a standalone assertion
  // about that noun. Keep its explicit adjacent result in the SAME translation
  // unit. Display partitioning later uses the retained acoustic atoms.
  const clauses = [];
  for (const row of rows) {
    const previous = clauses.at(-1);
    const because = previous?.yue.match(/因[為为]([^。！？!?；;]*)$/u);
    const pendingCause = because && !/(?:所以|因此|因而|咁|令到|導致|导致)/u.test(because[1]);
    if (previous && pendingCause && /^(?:咁|所以|因此|因而)/u.test(row.yue) &&
        !hardSourceBoundary(previous, row) && row.end - previous.start <= 12) {
      previous.yue = joinRecognitionText([previous.yue, row.yue]);
      previous.end = row.end;
      previous.sourceUnits.push(...row.sourceUnits);
      previous.sourceTimeline.push(...row.sourceTimeline);
      previous.semanticJoin = 'explicit-cause-result';
    } else clauses.push({ ...row, sourceUnits: [...row.sourceUnits], sourceTimeline: [...row.sourceTimeline] });
  }
  rows.splice(0, rows.length, ...clauses.map((r,i)=>({...r,id:`s${String(i+1).padStart(4,'0')}`})));
  if (canon(rows.map(r => r.yue).join('')) !== canon(units.map(u => u.text).join('')) ||
      JSON.stringify(rows.flatMap(r => r.sourceUnits)) !== JSON.stringify(units.flatMap(identity))) throw Error('Segmentation lost or duplicated source');
  for (let i = 1; i < rows.length; i++) if (rows[i].start < rows[i - 1].end) throw Error('Source alignment overlaps at a caption boundary');
  return rows;
}
