import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { modelTool } from '../model-client.mjs';
import { canonicalizeVisualPatches, quarantineVisualEvidence, validateVisualReview } from '../visual-review.mjs';

const source = [{ id: 'a', start: 1, end: 5, yue: '指數升5%。', sourceUnits: [[0, 0]] }];
const first = () => ({ rows: [{ id: 'a', changes: [], issues: [
  { text: '5%', suggestion: '', reason: '需回聽確認。', action: 'requires-review', frameIds: [] },
] }], visualTerms: [{ text: 'SPX', frameIds: [] }] });
const check = (payload, enabled = true) => {
  const q = quarantineVisualEvidence(canonicalizeVisualPatches(payload, source).payload, source, ['f1'], { quarantineUnreferencedTerms: enabled });
  return { ...validateVisualReview(q.payload, source, ['f1']), quarantinedEvidence: q.quarantinedEvidence };
};

test('unreferenced ancillary terms are logged without changing source, timing, ownership or pending issues', () => {
  const payload = first(), before = structuredClone(payload), result = check(payload);
  assert.deepEqual(payload, before);
  assert.deepEqual(result.rows[0], { ...source[0], changes: [], issues: payload.rows[0].issues });
  assert.deepEqual(result.visualTerms, []);
  assert.deepEqual(result.quarantinedEvidence, [{ kind: 'visual-term', original: payload.visualTerms[0], invalidFrameIds: [], reason: 'missing-frame-reference' }]);
  assert.throws(() => check(payload, false), /Unproven visual term/);
  const legacy = quarantineVisualEvidence(canonicalizeVisualPatches(payload, source).payload, source, ['f1']);
  assert.throws(() => validateVisualReview(legacy.payload, source, ['f1']), /Unproven visual term/);
});

test('ancillary quarantine still rejects missing or duplicate rows and malformed terms', () => {
  assert.throws(() => check({ ...first(), rows: [] }), /row count mismatch/);
  assert.throws(() => check({ ...first(), rows: [first().rows[0], first().rows[0]] }), /row count mismatch/);
  const invalid = first(); invalid.visualTerms = [{ text: '', frameIds: [] }];
  assert.throws(() => check(invalid), /Unproven visual term/);
});

test('uncited observations cannot authorize numeric changes; attached terms are preserved', () => {
  const invalid = first();
  invalid.rows[0].changes = [{ from: '5%', to: '7%', category: 'number', basis: 'visual', confidence: 'high', reason: '猜測', frameIds: [] }];
  assert.throws(() => check(invalid), /Numeric correction needs visual evidence/);
  const valid = first(); valid.visualTerms.push({ text: 'MA(200)', frameIds: ['f1'] });
  assert.deepEqual(check(valid).visualTerms, [{ text: 'MA(200)', frameIds: ['f1'] }]);
});

test('complete source plus uncited metadata uses one call, legacy two; accepted resume uses zero additional calls', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'metadata-review-'));
  try {
    const counts = {};
    for (const enabled of [false, true]) {
      const key = enabled ? 'new-policy' : 'legacy', dir = path.join(root, key);
      counts[key] = 0;
      const options = { prompt: 'same source review', input: { targetRows: source }, tool: { name: 'submit_review', input_schema: {} },
        validate: payload => check(payload, enabled), fetchImpl: async () => {
          const payload = first();
          if (++counts[key] > 1) payload.visualTerms[0].frameIds = ['f1'];
          return Response.json({ content: [{ type: 'tool_use', name: 'submit_review', input: payload }] });
        } };
      const config = { apiKey: 'synthetic', model: 'MiniMax-M3', baseUrl: 'https://unit.invalid' };
      const result = await modelTool(dir, 'batch', config, options), calls = counts[key];
      assert.deepEqual(result.rows[0].issues, first().rows[0].issues);
      assert.equal(result.rows[0].yue, source[0].yue);
      assert.deepEqual(await modelTool(dir, 'batch', config, options), result);
      assert.equal(counts[key], calls);
    }
    assert.deepEqual(counts, { legacy: 2, 'new-policy': 1 });
  } finally {
    if (path.dirname(path.resolve(root)) !== path.resolve(os.tmpdir())) throw Error('Unsafe temporary cleanup');
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('new policy never accepts truncated output or resends an unknown network outcome', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'metadata-stop-'));
  try {
    const config = { apiKey: 'synthetic', model: 'MiniMax-M3', baseUrl: 'https://unit.invalid' };
    const common = { prompt: 'review', input: { targetRows: source }, tool: { name: 'submit_review', input_schema: {} }, validate: payload => check(payload), maxRepairs: 0 };
    await assert.rejects(modelTool(path.join(root, 'truncated'), 'batch', config, { ...common, fetchImpl: async () =>
      Response.json({ stop_reason: 'max_tokens', content: [{ type: 'tool_use', name: 'submit_review', input: first() }] }) }), /截断/);
    let calls = 0;
    const options = { ...common, fetchImpl: async () => { calls++; throw Error('interrupted'); } };
    await assert.rejects(modelTool(path.join(root, 'unknown'), 'batch', config, options), /结果未知/);
    await assert.rejects(modelTool(path.join(root, 'unknown'), 'batch', config, options), /结果未知/);
    assert.equal(calls, 1);
  } finally {
    if (path.dirname(path.resolve(root)) !== path.resolve(os.tmpdir())) throw Error('Unsafe temporary cleanup');
    await fs.rm(root, { recursive: true, force: true });
  }
});
