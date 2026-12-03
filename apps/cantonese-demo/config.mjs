import fs from 'node:fs';
import path from 'node:path';
import { resolveAsrTimeout } from './asr-request.mjs';
import { buildProviderCatalog } from './provider-catalog.mjs';

export function loadConfig(root, env = process.env) {
  const configRoot = env.VIDEO2TEXT_CONFIG_DIR || path.resolve(root, '../../config');
  const providersFile = path.join(configRoot, 'providers.json');
  const legacyMinimaxFile = path.join(configRoot, 'minimax.json');
  const providersPayload = fs.existsSync(providersFile) ? JSON.parse(fs.readFileSync(providersFile, 'utf8').replace(/^\uFEFF/, '')) : {};
  const minimax = providersPayload.providers?.minimax || (fs.existsSync(legacyMinimaxFile) ? JSON.parse(fs.readFileSync(legacyMinimaxFile, 'utf8').replace(/^\uFEFF/, '')) : {});
  const responses = providersPayload.providers?.responses;
  const funasr = providersPayload.providers?.funasr;
  const remoteAsr = funasr?.api_key ? {
    apiKey: funasr.api_key, origin: funasr.endpoint, expiresAt: funasr.expires_at, model: 'funasr-nano',
    endpoint: new URL('/v1/transcription-jobs', funasr.endpoint).href,
  } : null;
  const responsesFallback = responses?.api_key && responses?.model && responses?.endpoint ? {
    apiKey: responses.api_key, model: responses.model, baseUrl: responses.endpoint, protocol: 'responses',
  } : null;
  const keyFile = env.GLADIA_KEYS_PATH || path.join(configRoot, 'gladia_keys.txt');
  const keys = fs.existsSync(keyFile) ? fs.readFileSync(keyFile, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#')) : [];
  const config = {
    ...(remoteAsr ? { remoteAsr } : {}),
    asr: {
      apiKey: env.MINIMAX_ASR_API_KEY || env.MINIMAX_API_KEY || minimax.api_key || '',
      endpoint: env.MINIMAX_ASR_ENDPOINT || 'https://api.minimax.cn/v1/speech_to_text',
      model: env.MINIMAX_ASR_MODEL || 'asr-1.0',
      timeoutMs: resolveAsrTimeout(env.MINIMAX_ASR_TIMEOUT_MS),
    },
    gladiaKey: env.GLADIA_API_KEY || keys[Number(env.GLADIA_KEY_INDEX || 0)] || '',
    translation: {
      apiKey: env.TRANSLATION_API_KEY || env.MINIMAX_API_KEY || minimax.api_key || '',
      baseUrl: env.TRANSLATION_BASE_URL || env.MINIMAX_BASE_URL || minimax.base_url || 'https://api.minimaxi.com/v1',
      model: env.TRANSLATION_MODEL || env.MINIMAX_MODEL || minimax.model || 'MiniMax-M3',
      ...(responsesFallback ? { fallback: responsesFallback } : {}),
    },
    ffmpeg: env.FFMPEG_PATH || 'ffmpeg', ffprobe: env.FFPROBE_PATH || 'ffprobe',
  };
  return { ...config, cantonesProviders: buildProviderCatalog(config, providersPayload.cantones, providersPayload.providers) };
}
