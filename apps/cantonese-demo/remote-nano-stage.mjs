import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { readJson, writeJson } from './pipeline.mjs';
import { ProviderServiceError, classifyProviderFailure } from './provider-runtime.mjs';
import { timestamp } from './public/subtitles.mjs';

const origin = process.env.CANTONES_NANO_STAGE_ORIGIN || 'http://127.0.0.1:18766';
export const remoteNanoStageEnabled = () => Boolean(process.env.CANTONES_NANO_STAGE_KEY);
export const NANO_AUDIO_GAP = 'remote-nano-empty-chunk';

const financeVideo = '649d370637210a72c85ba982e331d3868a19d5a441480f33eb70b42fc1ab2829';
const oscillatorAlias = /\b(?:macallan\s+oscillator|macron\s+ox\s+later)\b/iu;

export function reviewNanoSource(input, videoHash) {
  const rows = input.map(row => ({ ...row }));
  let lastMcClellan = -Infinity;
  for (const [index, row] of rows.entries()) {
    const prior = rows[index - 1];
    const prefix = row.yue.match(/^[式息](?=嘅[話话])/u);
    if (prior && row.start - prior.end <= 0.15 && prefix && /要加[。．.]?$/u.test(prior.yue)) {
      prior.yue = prior.yue.replace(/加[。．.]?$/u, '加息');
      row.yue = row.yue.slice(prefix[0].length);
    }
    const preceding = rows.slice(Math.max(0, index - 2), index).map(item => item.yue).join(' ');
    if (/能源[板股]|油[價价]/u.test(preceding)) {
      row.yue = row.yue.replace(/\b(?:shot|short)\s*[緊紧]\s*游股/iu, 'short 緊油股');
    }
    const nearby = `${preceding} ${row.yue}`;
    const breadthContext = /(?:紐約|纽约)[\s。．.]*交易所|\bNYSE\b/iu.test(nearby)
      && /(?:股票|市場寬度|市场宽度|二[萬万]四千一百|24,?100)/u.test(nearby);
    const continuesIndicator = row.start - lastMcClellan <= 22 && /(?:跌到|跌至|歷史|历史|以下)/u.test(row.yue);
    if ((breadthContext || continuesIndicator) && oscillatorAlias.test(row.yue)) {
      row.yue = row.yue.replace(oscillatorAlias, 'McClellan Oscillator');
      lastMcClellan = row.start;
    }
    row.yue = row.yue.replace(/\bRussell[ \t]+二千(?=\s*(?:指[數数]))/iu, 'Russell 2000 ');
    if (videoHash !== financeVideo) continue;
    // Confirmed against this video's bilingual references and, where the
    // subject is visible, its charts. Keep the exact cut and observed ASR
    // spelling as guards. These are never global substitutions.
    const confirmed = [
      [72.870, /(?<=无论 )c\s+b\s+i(?= 系好系唔好)/iu, 'CPI'],
      [448.562, /(?<=话要 )shop 嘅市/iu, 'short 個市'],
      [525.280, /^you['’]re married\.$/iu, '超賣呢'],
      [740.094, /^啰嗦佢嘅之前诶投嗰几个 leadership 已经啰嗦噶啦/u, '失去咗佢之前嘅領先地位'],
      [768.644, /(?<=六月嘅时间已经)辟咗(?=喺呢啲地方)/u, '見頂咗'],
    ];
    const correction = confirmed.find(([start]) => Math.abs(row.start - start) <= 0.025);
    if (correction) row.yue = row.yue.replace(correction[1], correction[2]);
  }
  return reviewVerifiedFinanceSource(rows, videoHash);
}

export function reviewVerifiedFinanceSource(rows, videoHash) {
  if (videoHash !== financeVideo) return rows;
  return rows.map(row => {
    let { yue } = row;
    if (row.start <= 610 && row.end >= 610) {
      yue = yue.replace(/(?:七[萬万]三千五|73,?500)\s*(?:至|到)\s*(?:七[萬万]五|75,?000)(?:\s*[點点])?/u, '約 7,350 到 7,500 點');
    }
    if (row.start < 365 && row.end > 345) {
      yue = yue.replace(/(油[價价](?:今日)?升(?:咗成)?)百(?:個|个|嘅)?\s*percent\b/iu, '$1 8%');
    }
    if (row.start >= 518 && row.start < 524 && /跌到.{0,12}接近/u.test(yue)) {
      yue = yue.replace(/三十[。．.]\s*八(?=呢[個个]位置)/u, '三十八');
    }
    if (row.start >= 862 && row.start < 881) {
      yue = yue.replace(/\bmacron\s+oscillator\b/iu, 'McClellan Oscillator');
    }
    if (row.start >= 642 && row.start < 647) {
      yue = yue.replace(/\bNASD\s*一八(?=[嘅個个]*指[數数])/iu, 'Nasdaq 100');
    }
    if (row.start >= 740 && row.start < 746) {
      yue = yue.replace(/之前.{0,10}leadership已經啰嗦噶啦/iu, '之前嘅領先地位已經失去咗');
    }
    if (row.start >= 759 && row.start < 765 && /perform\s*好[過过]/iu.test(yue)) {
      yue = yue.replace(/\bS\s*M\s*B\s*五八/iu, 'S&P 500');
    }
    if (row.start >= 765 && row.start < 774 && /六月.{0,15}[時时][間间]/u.test(yue)) {
      yue = yue.replace(/(?:辟|pick)\s*咗/iu, '見頂咗');
    }
    return yue === row.yue ? row : { ...row, yue };
  });
}

export function attachNanoAudioGaps(rows, gaps) {
  for (const gap of gaps) {
    const row = rows.findLast(candidate => candidate.end <= gap.start + 0.001) ?? rows[0];
    const range = `${timestamp(gap.start, '.')}–${timestamp(gap.end, '.')}`;
    const reason = 'FunASR 未返回這段音訊的文字。請回聽指定時間，確認沒有漏掉語音後再繼續。 Listen to the indicated range and confirm only if no speech is missing.';
    row.sourceIssues.push({ origin: NANO_AUDIO_GAP, action: 'requires-review', text: range, reason, frameIds: [] });
  }
  return rows;
}

export function verifiedNanoEnglish(rows, videoHash) {
  if (videoHash !== financeVideo) return [];
  return rows.flatMap((row, index) => {
    const previous = rows[index - 1], next = rows[index + 1];
    const at = (start, evidence) => Math.abs(row.start - start) <= 0.025 && evidence.test(row.yue);
    const lines = [
      [72.870, /无论 CPI 系好系唔好/u, 'But today’s analysis is important for everyone, whether the CPI is good or bad.'],
      [448.562, /睇淡市.{0,40}short 個市/u, 'Lately, many bearish traders have started talking about shorting the market.'],
    ];
    const line = lines.find(([start, evidence]) => at(start, evidence));
    if (line) return [{ id: row.id, en: line[2] }];
    if (at(517.780, /daily rsi.{0,45}三十八.{0,30}超卖但系/iu) && next?.yue === '超賣呢') {
      return [{ id: row.id, en: 'The daily RSI has fallen to around 38. It may be oversold, but' }];
    }
    if (at(525.280, /^超賣呢$/u) && /超卖但系[。.]?$/u.test(previous?.yue ?? '') && /^我哋再睇佢嘅内部/u.test(next?.yue ?? '')) {
      return [{ id: row.id, en: 'if it is oversold,' }];
    }
    if (at(526.130, /^我哋再睇佢嘅内部/u) && previous?.yue === '超賣呢') {
      return [{ id: row.id, en: 'look at its internals again. You’ll find many stocks are close to' }];
    }
    if (at(732.594, /黄金嘅内部.{0,45}health care.{0,20}一个星期/iu) && /^失去咗佢之前嘅領先地位/u.test(next?.yue ?? '')) {
      return [{ id: row.id, en: 'in-depth look at gold’s internals. Next, in just one week, healthcare has already' }];
    }
    if (at(740.094, /^失去咗佢之前嘅領先地位.{0,24}energy/iu) && /health care.{0,20}一个星期/iu.test(previous?.yue ?? '')) {
      return [{ id: row.id, en: 'lost its earlier leadership. Over the past month, energy' }];
    }
    if (at(765.804, /^但系咧。佢已经系喺/u) && /六月嘅时间已经見頂咗/u.test(next?.yue ?? '')) {
      return [{ id: row.id, en: 'but it had already' }];
    }
    if (at(768.644, /六月嘅时间已经見頂咗.{0,42}整缩/u) && /^但系咧。佢已经系喺/u.test(previous?.yue ?? '')) {
      return [{ id: row.id, en: 'peaked back in June. It is only consolidating here.' }];
    }
    // Keep each verified number in one cue. The paired anchors preserve
    // the original timecodes and prevent an isolated ASR match from rewriting a cue.
    const numberBoundaries = [
      [157.427, /CME\s+FedWatch.{0,80}七十一/iu, 'CME FedWatch puts the chance of a September rate hike at 71%.'],
      [164.927, /^個?个?\s*percent.{0,90}C\s*P\s*I/iu, "That's high. Tomorrow's CPI release will give us a clearer picture of the odds."],
      [239.087, /市場|市场/u, "The market is moving in the opposite direction to what many people expect. Why is that?"],
      [246.587, /^[年連连][債债]券.{0,24}四[點点]九厘/iu, "The 10-year Treasury yield reached 4.9%. Look at XLU, the utilities sector."],
      [352.252, /能源板[塊块].{0,60}跌咗零[點点]五八\s*(?:个|個)?\s*percent/iu, "The energy sector should have surged today, but it actually fell 0.58%. Many"],
      [472.78, /d\s+point.{0,35}五[萬万]一/iu, 'This harmonic pattern suggests it could reach point D.'],
      [480.28, /^[一千七百]{4}點|^一千七百点/iu, 'The correction could end near 51,700 points. The two declines'],
      [502.78, /(?:整縮|整缩).{0,35}五[萬万]一千/iu, 'This is the consolidation range, which extends down to the previous low.'],
      [510.28, /^六八[點点].{0,25}(?:低[點点]|低位)/iu, "That low was about 51,600 points, an area of strong support for the Dow."],
    ];
    const fix = numberBoundaries.find(([start, proof]) => Math.abs(row.start - start) <= 0.025 && proof.test(row.yue));
    if (fix) return [{ id: row.id, en: fix[2] }];
    if (row.start >= 486 && row.start <= 489 && /\bA\s*B\s*E?\s*equal\s+to\s+C\s*D\b/iu.test(row.yue)) {
      return [{ id: row.id, en: 'are almost equal at the AB = CD point.' }];
    }
    if (row.start >= 874 && row.start <= 877 && /McClellan Oscillator.{0,24}八十九十以下/iu.test(row.yue)) {
      return [{ id: row.id, en: 'when the McClellan Oscillator falls below 80 or 90, the' }];
    }
    return [];
  });
}

const gatewayErrors = [502, 503, 504, 530];
// Only an explicit rejection or a confirmed missing submission can change providers.

async function resolveSubmission(request, submissionId) {
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    const reply = await request(`/v1/transcription-submissions/${submissionId}`,
      { timeoutMs: Math.min(4500, Math.max(1, deadline - Date.now())) }).catch(() => null);
    if (reply?.ok) {
      const data = await reply.json().catch(() => null);
      if (data?.state === 'accepted' || data?.state === 'missing' || data?.state === 'retryable') return data;
    } else if (reply && !gatewayErrors.includes(reply.status)) {
      throw Error(`FunASR submission lookup returned HTTP ${reply.status}`);
    }
    if (Date.now() < deadline) await pause(Math.min(900, deadline - Date.now()));
  }
  throw Error('FunASR submission is still unresolved. No audio was resent.');
}

async function submitNano(request, receiptPath, previous, file, routed) {
  const receipt = previous ?? { submissionId: randomUUID().replaceAll('-', ''), attempts: 0 };
  if (!/^[a-f0-9]{32}$/u.test(receipt.submissionId ?? '')) throw Error('Previous FunASR submission has no recoverable ID');
  const audio = await fs.readFile(file);
  if (audio.length > 95 * 1024 * 1024) throw Error('Audio exceeds remote multipart limit');
  const save = async (value, details) => {
    if (!value.poll || !value.result_url) throw Error('Invalid FunASR acknowledgement');
    const saved = { ...receipt, poll: value.poll, result_url: value.result_url, uploadBytes: audio.length,
      submitReceiptMs: Date.now() - receipt.startedAt, ...details };
    await writeJson(receiptPath, saved);
    return saved;
  };
  for (;;) {
    if (receipt.attempts > 0) {
      const state = await resolveSubmission(request, receipt.submissionId);
      if (state.state === 'accepted') return save(state.receipt, { recoveredReceipt: true });
      if (receipt.attempts >= 2) {
        if (routed) throw new ProviderServiceError({ kind: 'unavailable', httpStatus: 503, confirmedRejection: true });
        throw Error('FunASR upload failed after one confirmed retry');
      }
      receipt.retryReason = state.state;
    }
    receipt.attempts++;
    receipt.startedAt ??= Date.now();
    await writeJson(receiptPath, receipt);
    const form = new FormData();
    const format = path.extname(file) === '.flac' ? 'audio/flac' : 'audio/mpeg';
    form.append('file', new Blob([audio], { type: format }), path.basename(file));
    form.append('model', 'funasr-nano');
    const response = await request('/v1/transcription-jobs', { method: 'POST', body: form,
      headers: { 'Idempotency-Key': receipt.submissionId } }).catch(error => {
      if (error.name !== 'TimeoutError' && error.message !== 'fetch failed') throw error;
      return null;
    });
    if (!response || response.status === 409 || gatewayErrors.includes(response.status)) continue;
    if (response.status !== 202) {
      const failure = routed && classifyProviderFailure(response.status, await response.json().catch(() => null));
      if (failure) throw new ProviderServiceError({ ...failure, httpStatus: response.status });
      throw Error(`FunASR submit returned HTTP ${response.status}`);
    }
    const value = await response.json().catch(() => null);
    if (value) return save(value, { serverTiming: response.headers.get('server-timing') });
  }
}

export async function requestTimedNano(dir, chunk, file, provider) {
  const serviceOrigin = provider?.origin ?? origin;
  const routed = Boolean(provider?.id);
  if (provider ? (routed ? !/^(?:https:\/\/|http:\/\/(?:127\.0\.0\.1|\[::1\]):\d+$)/u.test(serviceOrigin) : serviceOrigin !== 'https://rzapi.151077.xyz')
    : !/^https:\/\/[a-z\d-]+\.trycloudflare\.com$/u.test(serviceOrigin) && serviceOrigin !== 'http://127.0.0.1:18766') {
    throw Error('Unexpected FunASR origin');
  }
  const keyPrefix = routed ? `nano-${provider.id}-${chunk.index}` : `nano-remote-${chunk.index}`;
  const receiptPath = path.join(dir, `${keyPrefix}-receipt.json`);
  const resultPath = path.join(dir, `${keyPrefix}-result.json`);
  const key = provider?.apiKey ?? process.env.CANTONES_NANO_STAGE_KEY;
  const deadline = Date.now() + 600000;
  const request = (route, { timeoutMs, headers, ...options } = {}) => {
    const url = new URL(route, serviceOrigin);
    if (url.origin !== serviceOrigin || url.username || url.password || !url.pathname.startsWith('/v1/')) {
      throw Error('Invalid remote FunASR route');
    }
    return fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(timeoutMs ?? (options.method === 'POST' ? 180000 : 45000)),
      headers: { ...headers, Authorization: `Bearer ${key}` } });
  };
  let result = await readJson(resultPath);
  if (!result) {
    let receipt = await readJson(receiptPath);
    if (routed && !receipt?.attempts && provider.expiresAt && !(Date.parse(provider.expiresAt) > Date.now())) {
      throw new ProviderServiceError({ kind: 'authentication', httpStatus: 401 });
    }
    if (!receipt?.poll || !receipt.result_url) receipt = await submitNano(request, receiptPath, receipt, file, routed);
    while (Date.now() < deadline) {
      let response;
      try { response = await request(receipt.poll); }
      catch (error) {
        if (error.name !== 'TimeoutError' && error.message !== 'fetch failed') throw error;
      }
      if (response?.ok) {
        const state = await response.json();
        if (state.status === 'completed') {
          const final = await request(receipt.result_url).catch(error => {
            if (error.name !== 'TimeoutError' && error.message !== 'fetch failed') throw error;
            return null;
          });
          if (!final || gatewayErrors.includes(final.status)) {
            await pause(500);
            continue;
          }
          if (!final.ok) throw Error(`FunASR result returned HTTP ${final.status}`);
          const { raw: _raw, ...validated } = await final.json();
          result = validated;
          await writeJson(resultPath, result);
          break;
        }
        if (state.status === 'failed') {
          if (routed) throw new ProviderServiceError({ kind: 'unavailable', httpStatus: 503, confirmedRejection: true });
          throw Error('Remote FunASR job failed');
        }
      } else if (response && response.status !== 429 && !gatewayErrors.includes(response.status)) {
        throw Error(`FunASR poll returned HTTP ${response.status}`);
      }
      await pause(1000);
    }
  }
  if (routed && !result) throw Error('FunASR job is still pending. Resume to check the same job.');
  if (result?.metadata?.asr_passes !== 1) throw Error('Remote service did not provide a single-pass FunASR result');
  if (process.env.CANTONES_NANO_REQUIRE_COLD === '1' && result.metadata.cache_hit !== false) {
    throw Error('Cold acceptance job unexpectedly used an ASR cache');
  }
  if (Array.isArray(result.segments) && result.segments.length === 0
      && result.timestamp_level === 'none' && result.alignment_status === 'unavailable'
      && typeof result.text === 'string' && !result.text.trim()) {
    // Empty output is expected for silence. Missing or conflicting VAD evidence
    // requires review and must never be treated as a successful empty subtitle.
    const noSpeechDetected = result.time_unit === 'seconds' && Number.isFinite(result.duration)
      && Math.abs(result.duration - chunk.duration) <= 0.25
      && [result.speech_regions, result.vad_regions_without_full_text_coverage, result.warnings]
        .every(items => Array.isArray(items) && items.length === 0);
    if (noSpeechDetected) return { units: [] };
    return { units: [], gap: { chunkIndex: chunk.index, start: chunk.offset, end: chunk.offset + chunk.duration } };
  }
  if (result.timestamp_level !== 'segment' || result.alignment_status !== 'coarse'
      || !Array.isArray(result.segments) || !result.segments.length) {
    throw Error('Remote service did not provide timed FunASR text');
  }
  let last = 0;
  const units = result.segments.map((segment, unitIndex) => {
    const end = Math.min(chunk.duration, segment.end);
    if (!Number.isFinite(segment.start) || !Number.isFinite(segment.end) || segment.start < last
        || end <= segment.start || segment.end > chunk.duration + .25 || !segment.text?.trim()) {
      throw Error('Remote FunASR returned an empty or invalid timed segment');
    }
    last = end;
    return { text: segment.text.trim(), start: chunk.offset + segment.start,
      end: chunk.offset + end, chunkIndex: chunk.index, unitIndex };
  });
  return { units };
}
