import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { runProcess } from '../pipeline.mjs';
import { recordedRequest } from '../model-client.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function freePort() {
  const socket = net.createServer(); socket.listen(0, '127.0.0.1'); await once(socket, 'listening');
  const port = socket.address().port; await new Promise(resolve => socket.close(resolve)); return port;
}
async function stop(child) {
  if (child && child.exitCode === null) { const ended = once(child, 'exit'); child.kill(); await ended; }
}

test('HTTP upload reaches English SRT with real media tools, only a loopback model, and cached resume', { timeout: 240000 }, async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'cantones-http-'));
  const calls = [], failures = [];
  let child, broken, fallbackChild, declinePrimary = false, declineAsr = false;
  const mock = http.createServer(async (req, res) => {
    try {
      const parts = []; for await (const chunk of req) parts.push(chunk);
      res.setHeader('content-type', 'application/json');
      if (req.url === '/speech_to_text') {
        assert.equal(req.headers.language, 'yue');
        if (declineAsr) {
          calls.push('asr-declined'); res.statusCode = 429;
          res.end(JSON.stringify({ error: { type: 'rate_limit_error' } })); return;
        }
        calls.push('asr');
        const multipart = await new Response(Buffer.concat(parts), { headers: { 'content-type': req.headers['content-type'] } }).formData();
        const audio = multipart.get('file');
        assert.equal(audio.type, 'audio/mpeg'); assert.equal(audio.name, 'chunk-0.mp3');
        const received = path.join(folder, 'received.mp3');
        await fs.writeFile(received, Buffer.from(await audio.arrayBuffer()));
        const probe = JSON.parse(await runProcess(process.env.FFPROBE_PATH || 'ffprobe', ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', received]));
        assert.equal(probe.streams[0].codec_name, 'mp3');
        assert.equal(probe.streams[0].channels, 1); assert.equal(Number(probe.streams[0].sample_rate), 16000);
        assert.ok(Math.abs(Number(probe.format.duration) - 2) < .25);
        res.end(JSON.stringify({ text: '今日市場上升。', segments: [{ start: .1, end: 1.5, text: '今日市場上升。' }] })); return;
      }
      if (req.url === '/v1/transcription-jobs') {
        assert.equal(req.headers.authorization, 'Bearer synthetic-nano-key');
        assert.ok(req.headers['idempotency-key']); calls.push('nano-asr');
        const multipart = await new Response(Buffer.concat(parts), { headers: { 'content-type': req.headers['content-type'] } }).formData();
        assert.equal(multipart.get('model'), 'funasr-nano'); assert.equal(multipart.get('file').name, 'chunk-0.mp3');
        res.statusCode = 202;
        res.end(JSON.stringify({ poll: '/v1/transcription-jobs/test', result_url: '/v1/transcription-jobs/test/result' })); return;
      }
      if (req.url === '/v1/transcription-jobs/test') {
        res.end(JSON.stringify({ status: 'completed' })); return;
      }
      if (req.url === '/v1/transcription-jobs/test/result') {
        res.end(JSON.stringify({ text: '今日市場上升。', duration: 2, timestamp_level: 'segment', alignment_status: 'coarse',
          metadata: { asr_passes: 1 }, segments: [{ start: .1, end: 1.5, text: '今日市場上升。' }] })); return;
      }
      if (req.url === '/v1/responses') {
        assert.equal(req.headers.authorization, 'Bearer synthetic-fallback-key');
        const body = JSON.parse(Buffer.concat(parts).toString());
        assert.equal(body.model, 'test-responses');
        assert.equal(body.store, false);
        assert.equal(body.stream, true);
        assert.equal(req.headers.accept, 'text/event-stream');
        const tool = body.tools[0].name;
        calls.push('responses:' + tool);
        const input = JSON.parse(body.input);
        let payload;
        if (tool === 'submit_service_check') payload = { ok: true };
        else {
          assert.equal(tool, 'submit_english');
          payload = { translations: input.targetRows.map(row => ({ id: row.id, en: 'The market rose today.' })) };
        }
        res.setHeader('content-type', 'text/event-stream; charset=utf-8');
        res.write('event: response.created\ndata: {"type":"response.created"}\n\n');
        const completed = { type: 'response.completed', response: { status: 'completed', output: [
          { type: 'function_call', name: tool, arguments: JSON.stringify(payload) },
        ] } };
        res.end(`event: response.completed\ndata: ${JSON.stringify(completed)}\n\n`);
        return;
      }
      assert.equal(req.url, '/anthropic/v1/messages');
      if (declinePrimary) {
        calls.push('primary-declined');
        res.statusCode = 429;
        res.end(JSON.stringify({ error: { type: 'rate_limit_error' } }));
        return;
      }
      const body = JSON.parse(Buffer.concat(parts).toString()), tool = body.tools[0].name;
      const input = JSON.parse(body.messages[0].content[0].text); calls.push(tool);
      let payload;
      if (tool === 'submit_service_check') payload = { ok: true };
      else if (tool === 'submit_inventory') payload = { frames: input.frames.map(f => ({ frameId: f.frameId, title: '', terms: [], unclear: [],hasReadableText:false,sceneType:'other' })) };
      else if (tool === 'submit_review') {
        assert.ok(input.sourceReviewGuidance.some(g=>g.id==='chart-quantity-scale'));
        payload = { rows: input.targetRows.map(r => ({ id: r.id, changes: [], issues: [] })), visualTerms: [] };
      }
      else if (tool === 'submit_english') payload = { translations: input.targetRows.map(r => ({ id: r.id, en: 'The market rose today.' })), protectedFacts: [], notes: [] };
      else if (tool === 'submit_english_review') payload = { checkedIds: input.targetRows.map(r => r.id), patches: [], issues: [] };
      else if (tool === 'submit_track_audit') {
        assert.equal(input.generalTranslationRules.version,'2026-10-28.general.2');
        assert.ok(input.generalTranslationRules.rules.some(r=>r.id==='retest-conditionality'));
        payload = { checkedIds: input.targetRows.map(r => r.id), issues: [] };
      }
      else throw Error('Unexpected model tool ' + tool);
      res.end(JSON.stringify({ content: [{ type: 'tool_use', name: tool, input: payload }] }));
    } catch (error) { failures.push(error.message); res.statusCode = 500; res.end(JSON.stringify({ error: 'mock validation failed' })); }
  });
  mock.listen(0, '127.0.0.1'); await once(mock, 'listening');
  const mockOrigin = `http://127.0.0.1:${mock.address().port}`;
  const configDir = path.join(folder, 'config'); await fs.mkdir(configDir);
  const baseEnv = { ...process.env, CANTONES_BIND: '127.0.0.1', CANTONES_ONLY: '1', VIDEO2TEXT_CONFIG_DIR: configDir,
    MINIMAX_ASR_API_KEY: 'synthetic-asr-key', TRANSLATION_API_KEY: 'synthetic-text-key',
    MINIMAX_ASR_ENDPOINT: mockOrigin + '/speech_to_text', TRANSLATION_BASE_URL: mockOrigin + '/v1',
    MINIMAX_ASR_MODEL: 'asr-1.0', MINIMAX_ASR_TIMEOUT_MS: '480000', TRANSLATION_MODEL: 'MiniMax-M3' };
  async function start(extra = {}) {
    const port = await freePort(), origin = `http://127.0.0.1:${port}`;
    const proc = spawn(process.execPath, ['server.mjs'], { cwd: root, windowsHide: true, env: { ...baseEnv, DEMO_PORT: String(port), CANTONES_PUBLIC_ORIGIN: origin, CANTONES_DATA_DIR: path.join(folder, 'jobs-' + port), ...extra }, stdio: ['ignore', 'ignore', 'pipe'] });
    let errors = ''; proc.stderr.on('data', bytes => { errors = (errors + bytes).slice(-4000); });
    try {
      for (let i = 0; i < 100; i++) {
        if (proc.exitCode !== null) throw Error('Server exited: ' + errors);
        try { const r = await fetch(origin + '/cantones/api/config'); if (r.ok) return { proc, origin, data: path.join(folder, 'jobs-' + port), config: await r.json() }; } catch {}
        await pause(50);
      }
      throw Error('Local server did not start: ' + errors);
    } catch (error) { await stop(proc); throw error; }
  }
  try {
    const app = await start(); child = app.proc;
    assert.equal(app.config.configured, true); assert.equal(app.config.mediaTools, true);
    assert.deepEqual(app.config.mediaStatus.ffprobe, { ready: true, reason: null });
    const video = path.join(folder, 'source.mp4');
    await runProcess(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:d=2', '-f', 'lavfi', '-i', 'sine=frequency=400:duration=2', '-c:v', 'libx264', '-c:a', 'aac', '-shortest', video]);
    const upload = await fetch(app.origin + '/cantones/api/jobs', { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-filename': 'Synthetic.mp4', 'x-recognition-mode': 'yue', 'x-workflow-profile': 'cantones', 'x-visual-review': 'on' }, body: await fs.readFile(video) });
    assert.equal(upload.status, 201); const { id } = await upload.json();
    async function complete() {
      const deadline = Date.now() + 90000;
      let stage;
      while (Date.now() < deadline) {
        const state = await (await fetch(app.origin + '/cantones/api/jobs/' + id)).json();
        stage = state.stage;
        assert.notEqual(state.stage, 'error', state.message + ' ' + failures.join(' '));
        if (!state.running) assert.notEqual(state.stage, 'source-review', 'Synthetic clear speech unexpectedly required review');
        if (state.stage === 'done' && !state.running) return;
        await pause(50);
      }
      assert.fail(`Synthetic job did not finish within 90s (last stage: ${stage})`);
    }
    await complete();
    const download = await fetch(app.origin + '/cantones/api/jobs/' + id + '/export');
    assert.equal(download.status, 200); const srt = await download.text();
    assert.match(srt, /The market rose today\./); assert.match(srt, /00:00:00,100 --> 00:00:01,500/);
    const asrIntent = JSON.parse(await fs.readFile(path.join(app.data, id, 'requests/asr-minimax-0-0-intent.json'), 'utf8'));
    assert.equal(asrIntent.timeoutMs, 480000);
    const checkpoint = JSON.parse(await fs.readFile(path.join(app.data, id, 'workflow-checkpoint.json'), 'utf8'));
    assert.equal(checkpoint.media.asrUpload, 'mp3-64k-mono16k-v1');
    assert.equal(checkpoint.settings.segmentationPolicy, 'semantic-boundaries-v1');
    assert.equal(checkpoint.settings.evidenceReviewPolicy,'typed-evidence-review-v1');
    assert.equal(checkpoint.settings.focusedEvidencePolicy,'focused-source-evidence-v4-context-choices');
    assert.equal(checkpoint.settings.sourceReviewMetadataPolicy,'legacy-strict-v1');
    assert.equal(checkpoint.settings.audioReviewPolicy,'bounded-source-audio-v4-visual-fallback24');
    assert.equal(checkpoint.audioReview.results.length,0);
    const packet = await (await fetch(app.origin + '/cantones/api/jobs/' + id + '/result')).json();
    assert.equal(packet.review.englishDisplayPolicy, 'source-boundaries-v1');
    assert.equal(packet.review.sourceWarningPolicy,'source-uncertainty-v1');
    const sourceRules=JSON.parse(await fs.readFile(path.join(app.data,id,'lexicon-snapshot.json'),'utf8'));
    const translationRules=JSON.parse(await fs.readFile(path.join(app.data,id,'cantones-rules-snapshot.json'),'utf8'));
    assert.equal(translationRules.paragraphGuardPolicy,undefined,'Candidate paragraph guard must not become the web default');
    const shippedLexicon = JSON.parse(await fs.readFile(path.join(root, 'financial-error-lexicon.json'), 'utf8'));
    assert.equal(sourceRules.version, `${shippedLexicon.version}.general`);
    assert.ok(sourceRules.reviewGuidance.some(g=>g.id==='chart-quantity-scale'));
    assert.equal(translationRules.rules.version,'2026-10-28.general.2');
    const before = calls.length;
    const finished = await fetch(app.origin + '/cantones/api/jobs/' + id + '/resume', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(finished.status, 400); assert.equal(calls.length, before);
    // Recreate a persisted interrupted status after successful requests; resume
    // must use the existing checkpoints rather than resubmit model work.
    await fs.writeFile(path.join(app.data, id, 'status.json'), JSON.stringify({ id, stage: 'error', message: 'simulated status interruption', progress: 99 }));
    const resume = await fetch(app.origin + '/cantones/api/jobs/' + id + '/resume', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(resume.status, 200); await complete(); assert.equal(calls.length, before);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(app.data,id,'lexicon-snapshot.json'),'utf8')),sourceRules);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(app.data,id,'cantones-rules-snapshot.json'),'utf8')),translationRules);
    assert.equal(calls.filter(x => x === 'asr').length, 1); assert.deepEqual(failures, []);
    assert.equal(app.config.maxBytes, null); assert.equal(app.config.maxMinutes, null);
    const mediaPolicy = await fetch(app.origin + '/cantones/media-policy.mjs');
    assert.equal(mediaPolicy.status, 200); await mediaPolicy.text();
    const displayModule = await fetch(app.origin + '/cantones/english-display.mjs');
    assert.equal(displayModule.status, 200); assert.match(await displayModule.text(), /export function englishDisplayRows/);
    // A large declared original must enter streaming upload instead of being
    // rejected at 512 MB. Send one byte, prove the worker reserved that upload,
    // then abort: no giant allocation, full disk write or provider call.
    let earlyStatus = null;
    const large = http.request(app.origin + '/cantones/api/jobs', { method: 'POST', headers: {
      'content-type': 'application/octet-stream', 'content-length': String(512*1024*1024+1),
      'x-filename': 'Large.mp4', 'x-recognition-mode': 'yue', 'x-workflow-profile': 'cantones',
    } });
    large.on('error', () => {}); large.on('response', response => { earlyStatus = response.statusCode; response.resume(); });
    try {
      large.write('x'); await pause(150); assert.equal(earlyStatus, null);
      const reserved = await fetch(app.origin + '/cantones/api/jobs', { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-filename': 'Another.mp4', 'x-workflow-profile': 'cantones' }, body: Buffer.alloc(0) });
      assert.equal(reserved.status, 400); assert.match((await reserved.json()).error, /已有任务正在运行/);
      assert.equal(calls.length, before);
    } finally { large.destroy(); }
    // A later source concern must stay visible on an existing completed job,
    // in the report and export header, without contaminating SRT spoken text.
    const reviewFile=path.join(app.data,id,'review.json');
    const withIssue=JSON.parse(await fs.readFile(reviewFile,'utf8'));
    withIssue.rows[0].sourceIssues=[{text:'市場',suggestion:'unverified candidate',reason:'Synthetic source ambiguity for review',frameIds:[]}];
    await fs.writeFile(reviewFile,JSON.stringify(withIssue));
    const pending=await (await fetch(app.origin+'/cantones/api/jobs/'+id+'/result')).json();
    assert.equal(pending.sourceQuestions.length,1);assert.ok(pending.englishWarnings.some(w=>w.code==='source-uncertainty'));
    const flagged=await fetch(app.origin+'/cantones/api/jobs/'+id+'/export');assert.equal(flagged.headers.get('x-subtitle-source-review-count'),'1');
    const flaggedText=await flagged.text();assert.equal(flaggedText,srt);assert.ok(!flaggedText.includes('Synthetic source ambiguity'));
    const reportResponse=await fetch(app.origin+'/cantones/api/jobs/'+id+'/source-review-report');assert.equal(reportResponse.status,200);
    const report=await reportResponse.json();assert.equal(report.manifest.sourceUncertainty.warnings.length,1);
    assert.equal(report.manifest.sourceUncertainty.warningStateChangedSinceTranslation,true);
    const sourceReview=await fetch(app.origin+'/cantones/api/jobs/'+id+'/confirm-source',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({revision:pending.revision,
      rows:[{id:withIssue.rows[0].id,yue:withIssue.rows[0].yue,resolution:'confirmed',note:'Checked original audio and same-time frame'}]})});
    assert.equal(sourceReview.status,200);assert.equal(calls.length,before,'Unchanged source confirmation must not call model preflight or translation');
    const clear=await (await fetch(app.origin+'/cantones/api/jobs/'+id+'/result')).json();assert.equal(clear.sourceQuestions.length,0);
    const unchanged=await fetch(app.origin+'/cantones/api/jobs/'+id+'/export');assert.equal(unchanged.headers.get('x-subtitle-source-review-count'),'0');assert.equal(await unchanged.text(),srt);
    const evidenceId='a001-0123456789ab',clipName=`audio-evidence-${evidenceId}-normal.mp3`,clipBytes=await fs.readFile(path.join(folder,'received.mp3'));
    await fs.writeFile(path.join(app.data,id,clipName),clipBytes);
    const storedJob=JSON.parse(await fs.readFile(path.join(app.data,id,'job.json'),'utf8'));
    await fs.writeFile(path.join(app.data,id,'targeted-audio-review.json'),JSON.stringify({sourceVideoSha256:storedJob.sourceHash,results:[{id:evidenceId,recognitions:[{variant:'normal',file:clipName,audioSha256:createHash('sha256').update(clipBytes).digest('hex')}]}]}));
    const clip=await fetch(app.origin+`/cantones/api/jobs/${id}/audio-evidence?id=${evidenceId}&variant=normal`);
    assert.equal(clip.status,200);assert.ok(Buffer.from(await clip.arrayBuffer()).equals(clipBytes));
    const fastBefore = calls.length;
    const fastUpload = await fetch(app.origin + '/cantones/api/jobs', { method: 'POST', headers: {
      'content-type': 'application/octet-stream', 'x-filename': 'Fast.mp4', 'x-workflow-profile': 'cantones',
    }, body: await fs.readFile(video) });
    assert.equal(fastUpload.status, 201);
    const { id: fastId } = await fastUpload.json();
    let fastState;
    const fastDeadline = Date.now() + 90000;
    while (Date.now() < fastDeadline) {
      fastState = await (await fetch(app.origin + '/cantones/api/jobs/' + fastId)).json();
      if (!fastState.running) break;
      await pause(50);
    }
    assert.equal(fastState.stage, 'done', fastState.message);
    const fastPacket = await (await fetch(app.origin + '/cantones/api/jobs/' + fastId + '/result')).json();
    assert.equal(fastPacket.review.visualReview, false);
    assert.equal(fastPacket.review.sourceDecision.mode, 'dictionary-only');
    assert.deepEqual(calls.slice(fastBefore), ['asr', 'submit_english']);
    await assert.rejects(fs.access(path.join(app.data, fastId, 'frames')), { code: 'ENOENT' });
    const fastSrt = await fetch(app.origin + '/cantones/api/jobs/' + fastId + '/export');
    assert.equal(fastSrt.status, 200);
    assert.equal(await fastSrt.text(), srt);
    await fs.writeFile(path.join(configDir, 'providers.json'), JSON.stringify({
      providers: {
        responses: { endpoint: mockOrigin + '/v1/responses', model: 'test-responses', api_key: 'synthetic-fallback-key' },
        funasr: { endpoint: mockOrigin, api_key: 'synthetic-nano-key', expires_at: '2099-01-01T00:00:00Z' },
      },
    }));
    declinePrimary = true;
    const fallbackApp = await start(); fallbackChild = fallbackApp.proc;
    const fallbackBefore = calls.length;
    const probe = visualReview => fetch(fallbackApp.origin + '/cantones/api/preflight', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ profile: 'cantones', visualReview }),
    });
    const visualProbe = await probe(true);
    assert.equal(visualProbe.status, 503);
    assert.equal((await visualProbe.json()).errorCode, 'PROVIDER_RATE_LIMIT');
    const textProbe = await probe(false);
    assert.equal(textProbe.status, 200);
    assert.equal((await textProbe.json()).model, 'test-responses');
    const alternate = await fetch(fallbackApp.origin + '/cantones/api/jobs', { method: 'POST', headers: {
      'content-type': 'application/octet-stream', 'x-filename': 'Fallback.mp4', 'x-workflow-profile': 'cantones',
    }, body: await fs.readFile(video) });
    assert.equal(alternate.status, 201);
    const { id: fallbackId } = await alternate.json();
    let fallbackState;
    const fallbackDeadline = Date.now() + 90000;
    while (Date.now() < fallbackDeadline) {
      fallbackState = await (await fetch(fallbackApp.origin + '/cantones/api/jobs/' + fallbackId)).json();
      if (!fallbackState.running) break;
      await pause(50);
    }
    assert.equal(fallbackState.stage, 'done', fallbackState.message);
    const alternateResult = await (await fetch(fallbackApp.origin + '/cantones/api/jobs/' + fallbackId + '/result')).json();
    assert.deepEqual(alternateResult.review.models.translationUsed, ['test-responses']);
    const alternateSrt = await fetch(fallbackApp.origin + '/cantones/api/jobs/' + fallbackId + '/export');
    assert.equal(alternateSrt.status, 200);
    assert.equal(await alternateSrt.text(), srt);
    assert.deepEqual(calls.slice(fallbackBefore), ['primary-declined', 'responses:submit_service_check', 'asr', 'responses:submit_english']);
    assert.equal(fallbackApp.config.recognitionModel, 'asr-1.0');
    assert.deepEqual(fallbackApp.config.providerChoices.recognition.options.map(choice => choice.id), ['minimax', 'funasr']);
    assert.deepEqual(fallbackApp.config.providerChoices.translation.options.map(choice => choice.id), ['minimax', 'chatgpt']);
    assert.doesNotMatch(JSON.stringify(fallbackApp.config), /synthetic-/u);
    declineAsr = true;
    async function runWith(headers, expectedCalls) {
      const before = calls.length;
      const uploaded = await fetch(fallbackApp.origin + '/cantones/api/jobs', { method: 'POST', headers: {
        'content-type': 'application/octet-stream', 'x-filename': 'Route.mp4', 'x-workflow-profile': 'cantones', ...headers,
      }, body: await fs.readFile(video) });
      assert.equal(uploaded.status, 201);
      const { id } = await uploaded.json();
      const jobUrl = fallbackApp.origin + '/cantones/api/jobs/' + id;
      let status;
      const deadline = Date.now() + 90000;
      while (Date.now() < deadline) {
        status = await (await fetch(jobUrl)).json();
        if (!status.running) break;
        await pause(50);
      }
      assert.equal(status.stage, 'done', status.message);
      const packet = await (await fetch(jobUrl + '/result')).json();
      assert.deepEqual(packet.review.models.recognitionUsed, ['funasr-nano']);
      assert.deepEqual(packet.review.models.translationUsed, ['test-responses']);
      assert.equal(await (await fetch(jobUrl + '/export')).text(), srt);
      assert.deepEqual(calls.slice(before), expectedCalls);
    }
    await runWith({}, ['asr-declined', 'nano-asr', 'responses:submit_english']);
    await runWith({ 'x-asr-provider': 'funasr', 'x-translation-provider': 'chatgpt', 'x-provider-fallback': 'off' }, ['nano-asr', 'responses:submit_english']);
    const invalid = await fetch(fallbackApp.origin + '/cantones/api/jobs', { method: 'POST', headers: {
      'content-type': 'application/octet-stream', 'x-filename': 'Route.mp4', 'x-workflow-profile': 'cantones', 'x-asr-provider': 'unknown',
    }, body: await fs.readFile(video) });
    assert.equal(invalid.status, 400);
    await fs.writeFile(path.join(app.data,id,clipName),'changed evidence');
    const tampered=await fetch(app.origin+`/cantones/api/jobs/${id}/audio-evidence?id=${evidenceId}&variant=normal`);assert.equal(tampered.status,400);
    const traversal=await fetch(app.origin+`/cantones/api/jobs/${id}/audio-evidence?id=..%2Fsource&variant=normal`);assert.equal(traversal.status,400);
    const evidenceFrames=await fs.readdir(path.join(app.data,id,'frames')),fullFrame=evidenceFrames.find(f=>/^f\d+\.jpg$/u.test(f));
    const imageBytes=await fs.readFile(path.join(app.data,id,'frames',fullFrame)),cropId=fullFrame.replace('.jpg','-left0');
    await fs.writeFile(path.join(app.data,id,'frames',cropId+'.jpg'),imageBytes);
    await fs.writeFile(path.join(app.data,id,'focused-source-evidence.json'),JSON.stringify({sourceVideoSha256:storedJob.sourceHash,proposals:[{frames:[{id:cropId,sha256:createHash('sha256').update(imageBytes).digest('hex')}]}]}));
    const cropResponse=await fetch(app.origin+`/cantones/api/jobs/${id}/frame?id=${cropId}`);assert.equal(cropResponse.status,200);assert.ok(Buffer.from(await cropResponse.arrayBuffer()).equals(imageBytes));
    await fs.writeFile(path.join(app.data,id,'frames',cropId+'.jpg'),'changed crop');
    assert.equal((await fetch(app.origin+`/cantones/api/jobs/${id}/frame?id=${cropId}`)).status,400);
    assert.equal((await fetch(app.origin+`/cantones/api/jobs/${id}/frame?id=..%2Fsource`)).status,400);
    const failed = await start({ FFPROBE_PATH: path.join(folder, 'missing-ffprobe') }); broken = failed.proc;
    assert.equal(failed.config.asr, true); assert.equal(failed.config.translation, true);
    assert.equal(failed.config.configured, false); assert.equal(failed.config.mediaStatus.ffprobe.reason, 'not-found');
    assert.ok(!JSON.stringify(failed.config).includes(folder));
  } finally {
    await stop(child); await stop(broken); await stop(fallbackChild); await new Promise(resolve => mock.close(resolve));
    if (path.dirname(path.resolve(folder)) !== path.resolve(os.tmpdir())) throw Error('Refusing cleanup outside the temporary directory');
    await fs.rm(folder, { recursive: true, force: true });
  }
});

test('a disconnected Responses stream does not become a completed request or trigger replay', async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'cantones-stream-'));
  let calls = 0;
  try {
    const options = {
      url: 'https://gateway.invalid/v1/responses', apiKey: 'synthetic-test-key', body: { model: 'test-responses' },
      responsesStream: true, runtime: { healthDir: path.join(folder, 'health') },
      fetchImpl: async () => {
        calls++;
        return new Response('data: {"type":"response.created"}\n\n', { headers: { 'content-type': 'text/event-stream' } });
      },
    };
    await assert.rejects(recordedRequest(folder, 'lost', options), /结果未知/u);
    await assert.rejects(fs.access(path.join(folder, 'requests', 'lost-0-response.json')), { code: 'ENOENT' });
    await assert.rejects(recordedRequest(folder, 'lost', options), /结果未知/u);
    assert.equal(calls, 1);
  } finally {
    if (path.dirname(path.resolve(folder)) !== path.resolve(os.tmpdir())) throw Error('Refusing cleanup outside the temporary directory');
    await fs.rm(folder, { recursive: true, force: true });
  }
});
