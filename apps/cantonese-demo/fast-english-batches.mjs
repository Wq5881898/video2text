import { englishTranslationInput } from './english-translation.mjs';
import { digest } from './model-client.mjs';
import { sourceWarningsForModel } from './source-uncertainty.mjs';
import { paragraphBatches } from './workflow-checks.mjs';

export function fastEnglishBatches(project, rules, { prefix = false } = {}) {
  const sizes = [];
  let count = 0;
  for (const paragraph of paragraphBatches(project.rows, { semanticBoundaries: true })) {
    if (count && count + paragraph.length > 24) {
      sizes.push(count);
      count = 0;
    }
    count += paragraph.length;
  }
  if (count) sizes.push(count);
  const warnings = sourceWarningsForModel(project);
  let start = 0;
  return sizes.flatMap((size, index) => {
    const offset = start;
    start += size;
    // Leave the open batch and the three following context cues untouched.
    // Two terminology scans and the adjacent-row repair need five more rows.
    if (prefix && (index === sizes.length - 1 || start + 3 + 5 > project.rows.length)) return [];
    const input = englishTranslationInput(project.rows, offset, size);
    const ids = new Set([...input.targetRows, ...input.contextBefore, ...input.contextAfter].map(row => row.id));
    const request = { ...input, glossary: project.glossary, sourceWarnings: warnings.filter(row => ids.has(row.id)),
      generalTranslationRules: rules };
    return [{ index, targets: project.rows.slice(offset, start), input: request, fingerprint: digest(request) }];
  });
}

// Source progress can enqueue work without waiting for a translation request.
// The final pass uses the same queue and joins only identical requests.
export function fastEnglishQueue(translate) {
  const requests = new Map();
  const waiting = [];
  const active = new Set();
  let stopped;
  function pump() {
    while (!stopped && active.size < 2 && waiting.length) {
      const item = waiting.shift();
      const work = Promise.resolve().then(() => translate(item.batch, `input-v1-${item.batch.fingerprint}`, () => {
        if (stopped) throw stopped;
      })).then(item.resolve, error => {
        item.reject(error);
        stop(error);
      }).finally(() => {
        active.delete(work);
        pump();
      });
      active.add(work);
    }
  }
  function stop(error = new Error('The source task did not finish')) {
    stopped ??= error;
    while (waiting.length) waiting.shift().reject(stopped);
  }
  return {
    stop,
    request(batch) {
      if (requests.has(batch.fingerprint)) return requests.get(batch.fingerprint);
      if (stopped) return Promise.reject(stopped);
      const result = new Promise((resolve, reject) => waiting.push({ batch, resolve, reject }));
      result.catch(() => {});
      requests.set(batch.fingerprint, result);
      pump();
      return result;
    },
    async close() {
      stop();
      await Promise.all(active);
    },
  };
}
