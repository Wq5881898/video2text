import { readJson, writeJson } from './pipeline.mjs';
import { ProviderServiceError, providerStamp } from './provider-runtime.mjs';

export function confirmedProviderFailure(error) {
  return error instanceof ProviderServiceError
    && (['quota', 'rate_limit', 'capacity', 'authentication', 'configuration'].includes(error.kind)
      || error.kind === 'unavailable' && error.confirmedRejection)
    && ![502, 504].includes(error.httpStatus);
}

export async function runProviderRoute(route, work, { file, canFallback = confirmedProviderFailure } = {}) {
  const stamps = route.map(providerStamp);
  const saved = file ? await readJson(file) : null;
  if (saved && (JSON.stringify(saved.stamps) !== JSON.stringify(stamps) || !Number.isInteger(saved.index)
    || saved.index < 0 || saved.index >= route.length)) throw Error('Restore the original Cantonese provider route');
  for (let index = saved?.index ?? 0; index < route.length; index++) {
    const spec = route[index];
    if (file) await writeJson(file, { stamps, index });
    try { return await work(spec); }
    catch (error) {
      if (index === route.length - 1 || !canFallback(error)) throw error;
    }
  }
  throw Error('No configured Cantonese provider is available');
}
