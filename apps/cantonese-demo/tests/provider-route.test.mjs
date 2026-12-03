import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { confirmedProviderFailure, runProviderRoute } from '../provider-route.mjs';
import { ProviderServiceError } from '../provider-runtime.mjs';
import { buildProviderCatalog, publicProviderCatalog, selectProviderIds } from '../provider-catalog.mjs';

test('new compatible models join the configured stage order without frontend changes', () => {
  const catalog = buildProviderCatalog({
    asr: { model: 'asr-1.0', apiKey: 'asr' },
    translation: { model: 'MiniMax-M3', apiKey: 'translation', fallback: { model: 'gpt-6.2-sol', apiKey: 'text' } },
  }, {
    translation: {
      order: ['chatgpt', 'hosted-text', 'minimax'],
      providers: { 'hosted-text': { provider: 'hosted', adapter: 'responses', label: 'Hosted text' } },
    },
  }, { hosted: { model: 'configured-model', endpoint: 'https://provider.invalid/v1/responses', api_key: 'private-key' } });
  assert.deepEqual(selectProviderIds(catalog), {
    recognition: ['minimax'], translation: ['chatgpt', 'hosted-text', 'minimax'],
  });
  assert.deepEqual(selectProviderIds(catalog, { translation: 'hosted-text', autoFallback: false }).translation, ['hosted-text']);
  assert.deepEqual(publicProviderCatalog(catalog).translation.options[1], {
    id: 'hosted-text', label: 'Hosted text', model: 'configured-model',
  });
  assert.doesNotMatch(JSON.stringify(publicProviderCatalog(catalog)), /private-key|provider\.invalid/);
});

test('an unconfirmed gateway failure cannot switch providers', () => {
  const failure = confirmedRejection => new ProviderServiceError({ kind: 'unavailable', httpStatus: 503, confirmedRejection });
  assert.equal(confirmedProviderFailure(failure(false)), false);
  assert.equal(confirmedProviderFailure(failure(true)), true);
  assert.equal(confirmedProviderFailure(new ProviderServiceError({ kind: 'unavailable', httpStatus: 504 })), false);
});

test('provider route keeps its recorded selection, preserves unknown attempts and supports more than two providers', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cantones-provider-route-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'route.json');
  const route = ['first', 'second', 'third'].map(id => ({ id, model: id, apiKey: 'key-' + id }));
  const called = [];
  await assert.rejects(runProviderRoute(route, spec => {
    called.push(spec.id);
    if (spec.id === 'first') throw new ProviderServiceError({ kind: 'quota', httpStatus: 402 });
    throw Error('Transport outcome unknown');
  }, { file }), /outcome unknown/);
  assert.deepEqual(called, ['first', 'second']);
  assert.equal(await runProviderRoute(route, spec => {
    called.push(spec.id);
    if (spec.id === 'second') throw new ProviderServiceError({ kind: 'capacity', httpStatus: 529 });
    return spec.id;
  }, { file }), 'third');
  assert.deepEqual(called, ['first', 'second', 'second', 'third']);
  await assert.rejects(runProviderRoute(route.slice().reverse(), () => assert.fail('changed route sent a request'), { file }), /original Cantonese provider route/);
});
