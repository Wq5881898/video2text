import { resolveAsrTimeout } from './asr-request.mjs';
import { providerStamp } from './provider-runtime.mjs';

const stages = ['recognition', 'translation'];
const idPattern = /^[a-z][a-z0-9-]{0,39}$/u;

function providerSpec(id, stage, entry, credentials) {
  if (!idPattern.test(id)) throw Error('Invalid Cantonese provider ID');
  const connection = credentials[entry.provider];
  if (!connection?.api_key) throw Error('Cantonese provider credentials are missing: ' + id);
  const { adapter, label = id } = entry;
  const model = entry.model ?? connection.model;
  const endpoint = entry.endpoint ?? connection.endpoint ?? connection.base_url;
  if (typeof model !== 'string' || !model.trim() || typeof label !== 'string' || !label.trim()) throw Error('Missing Cantonese model or label: ' + id);
  const url = new URL(endpoint);
  const loopback = url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname);
  if (!(url.protocol === 'https:' || loopback) || url.username || url.password || url.search || url.hash) throw Error('Invalid Cantonese provider endpoint: ' + id);
  const spec = { id, label, model, adapter, apiKey: connection.api_key };
  if (stage === 'recognition' && adapter === 'minimax-asr') {
    return { ...spec, endpoint: url.href, timeoutMs: resolveAsrTimeout(entry.timeout_ms) };
  }
  if (stage === 'recognition' && adapter === 'funasr-jobs' && model === 'funasr-nano' && url.pathname === '/') {
    return { ...spec, endpoint: new URL('/v1/transcription-jobs', url).href, origin: url.origin, expiresAt: connection.expires_at };
  }
  if (stage === 'translation' && ['messages', 'responses'].includes(adapter)) {
    if (adapter === 'responses' && url.pathname !== '/v1/responses') throw Error('Invalid Responses endpoint: ' + id);
    return { ...spec, baseUrl: url.href, protocol: adapter };
  }
  throw Error('Unsupported Cantonese adapter: ' + id);
}

export function buildProviderCatalog(config, settings = {}, credentials = {}) {
  const builtins = {
    recognition: [
      { ...config.asr, id: 'minimax', label: 'MiniMax ASR', adapter: 'minimax-asr' },
      { ...config.remoteAsr, id: 'funasr', label: 'FunASR Nano', adapter: 'funasr-jobs' },
    ],
    translation: [
      { ...config.translation, fallback: undefined, id: 'minimax', label: 'MiniMax', adapter: 'messages' },
      { ...config.translation.fallback, id: 'chatgpt', label: 'ChatGPT', adapter: 'responses' },
    ],
  };
  return Object.fromEntries(stages.map(stage => {
    const configured = settings[stage] ?? {};
    const providers = new Map(builtins[stage].filter(spec => spec.apiKey && spec.model).map(spec => [spec.id, spec]));
    for (const [id, entry] of Object.entries(configured.providers ?? {})) {
      if (entry.enabled === false) providers.delete(id);
      else providers.set(id, providerSpec(id, stage, entry, credentials));
    }
    const order = configured.order ?? [...providers.keys()];
    if (!Array.isArray(order) || new Set(order).size !== order.length || order.some(id => !providers.has(id))) {
      throw Error('Invalid Cantonese provider order for ' + stage);
    }
    return [stage, { providers, order }];
  }));
}

export function publicProviderCatalog(catalog) {
  return Object.fromEntries(stages.map(stage => [stage, {
    default: catalog[stage].order[0] ?? null,
    options: catalog[stage].order.map(id => {
      const { label, model } = catalog[stage].providers.get(id);
      return { id, label, model };
    }),
  }]));
}

export function selectProviderIds(catalog, requested = {}) {
  return Object.fromEntries(stages.map(stage => {
    const { order } = catalog[stage];
    const preferred = requested[stage] ?? order[0];
    if (preferred && !order.includes(preferred)) throw Error('Invalid Cantonese ' + stage + ' provider');
    return [stage, preferred ? [preferred, ...(requested.autoFallback === false ? [] : order.filter(id => id !== preferred))] : []];
  }));
}

export function resolveJobProviders(config, ids) {
  const resolved = Object.fromEntries(stages.map(stage => [stage, ids[stage].map(id => {
    const provider = config.cantonesProviders[stage].providers.get(id);
    if (!provider) throw Error('Restore the original Cantonese provider: ' + id);
    return provider;
  })]));
  const translation = resolved.translation[0];
  if (!translation || !resolved.recognition.length) throw Error('Missing Cantonese recognition or translation configuration');
  return { ...config, recognitionRoute: resolved.recognition, visualTranslation: config.translation,
    translation: { ...translation, route: resolved.translation } };
}

export function routeSignature(config) {
  return JSON.stringify([config.recognitionRoute.map(providerStamp), config.translation.route.map(providerStamp)]);
}
