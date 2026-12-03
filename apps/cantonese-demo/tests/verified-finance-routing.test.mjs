import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewVerifiedFinanceSource } from '../remote-nano-stage.mjs';
import { repairVerifiedSourceBoundaries } from '../english-quality.mjs';

test('verified September 10 facts survive the MiniMax caption boundaries', () => {
  const hash = '649d370637210a72c85ba982e331d3868a19d5a441480f33eb70b42fc1ab2829';
  const rows = [
    { id: 'oil', start: 344.927, end: 349.847, yue: '因為如果油价今日升咗成百個percent咁多', en: 'Because oil rose 100 percent today.' },
    { id: 'rsi', start: 519.84, end: 523.26, yue: '佢已經跌到咧接近係三十。八呢个位置啦', en: 'It fell close to thirty.' },
    { id: 'support', start: 609.068, end: 613.648, yue: '即系话咧七万三千五至七万五咧，呢啲地方有好大支持力噶。', en: 'There is strong support at 73,500 to 75,000.' },
    { id: 'comparison', start: 760.984, end: 765.1, yue: '仍然系perform好过呢一个S M B五八呢', en: 'still performing better than that one, SM58,' },
    { id: 'breadth', start: 862.878, end: 867.558, yue: '呢一个macron oscillator咧就係话几多股票咧参与', en: 'The MACD oscillator shows participation.' },
  ];
  assert.deepEqual(reviewVerifiedFinanceSource(rows, 'different-video'), rows);
  const checked = reviewVerifiedFinanceSource(rows, hash);
  assert.match(checked[0].yue, /8%/u);
  assert.match(checked[1].yue, /三十八/u);
  assert.match(checked[2].yue, /約 7,350 到 7,500 點/u);
  assert.match(checked[3].yue, /S&P 500/u);
  assert.match(checked[4].yue, /McClellan Oscillator/u);
  const translated = repairVerifiedSourceBoundaries(checked, hash);
  assert.deepEqual(translated.map(r => r.en), [
    'Because oil rose 8% today.', 'It fell close to 38.',
    'There is strong support at 7,350 to 7,500.', 'still performing better than the S&P 500,',
    'The McClellan Oscillator shows participation.',
  ]);
  assert.deepEqual(translated.map(r => [r.id, r.start, r.end]), rows.map(r => [r.id, r.start, r.end]));
});
