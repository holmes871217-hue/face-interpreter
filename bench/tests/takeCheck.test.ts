// Regression tests for stable-mode TTS verification (fail closed). Synthetic fixtures only: no model, no audio
// files, no recordings. Run: npm test (Node 22, built-in test runner with type stripping).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cer, clampAttempts, expectedSec, FAIL_MESSAGE, MAX_ATTEMPTS_LIMIT, profileSummary, runVerified, takeProblem,
  type Heard, type TakeStats,
} from '../src/lib/takeCheck.ts';

// The fixed test sentence the bench uses (SENTENCES[4]); lengths drive the expected duration.
const ZH = '我对花生过敏，所以不能吃含有花生的食物。';
const EN = 'I am allergic to peanuts, so I cannot eat food that contains peanuts.';
const KO = '저는 땅콩 알레르기가 있어서 땅콩이 들어간 음식은 못 먹어요.';

type Take = TakeStats & { pcm?: Float32Array; tag: string };
const pcm = () => new Float32Array(16);
const good = (lang: 'zh' | 'en' | 'ko', text: string, tag = 'good'): Take =>
  ({ audioSec: expectedSec(text, lang), rmsDb: -25, nonFinite: 0, capped: false, pcm: pcm(), tag });
// Shapes measured on the Galaxy S22 Ultra (STATUS.md): truncated zh 0.9 s, silent -46 dB, runaway en 68.6 s, NaN.
const truncated: Take = { audioSec: 0.9, rmsDb: -20, nonFinite: 0, capped: false, pcm: pcm(), tag: 'cut' };
const silent: Take = { audioSec: 3.5, rmsDb: -46, nonFinite: 0, capped: false, pcm: pcm(), tag: 'silent' };
const runaway: Take = { audioSec: 68.6, rmsDb: -22, nonFinite: 0, capped: true, pcm: pcm(), tag: 'runaway' };
const nan: Take = { audioSec: 3.5, rmsDb: -25, nonFinite: 12, capped: false, pcm: pcm(), tag: 'nan' };

function fakeClock() { let t = 0; return { now: () => (t += 100) }; }

function scripted(takes: Take[], heard?: (Heard | Error)[]) {
  const calls = { synth: 0, verify: 0, played: [] as Float32Array[] };
  const takeAt: Take[] = [];
  return {
    calls,
    deps: {
      synth: async (i: number) => { calls.synth++; const t = takes[Math.min(i, takes.length - 1)]; takeAt.push(t); return { ...t, pcm: t.pcm }; },
      verify: heard ? async () => { const h = heard[Math.min(calls.verify++, heard.length - 1)]; if (h instanceof Error) throw h; return h; } : undefined,
      play: async (p: Float32Array) => { calls.played.push(p); },
      ...fakeClock(),
    },
  };
}

test('takeProblem: Galaxy failure shapes are rejected, normal takes pass', () => {
  assert.match(takeProblem(truncated, ZH, 'zh')!, /잘림/);
  assert.equal(takeProblem(silent, ZH, 'zh'), '무음');
  assert.match(takeProblem(runaway, EN, 'en')!, /늘어짐/);
  assert.equal(takeProblem(nan, ZH, 'zh'), '깨진 값');
  assert.equal(takeProblem(good('zh', ZH), ZH, 'zh'), null);
  assert.equal(takeProblem(good('en', EN), EN, 'en'), null);
  assert.equal(takeProblem(good('ko', KO), KO, 'ko'), null);
});

test('cer: identical text 0, punctuation ignored, garbage 1', () => {
  assert.equal(cer(ZH, ZH), 0);
  assert.equal(cer('Hello, world!', 'hello world'), 0);
  assert.equal(cer(ZH, '嗯嗯，嗯嗯。'), 1);
  assert.equal(cer('', ''), 0);
});

test('first passing take is played once and reported ok', async () => {
  const s = scripted([good('ko', KO)], [{ text: KO, cer: 0.08, ms: 5 }]);
  const o = await runVerified(KO, 'ko', s.deps);
  assert.equal(o.ok, true); assert.equal(o.played, true); assert.equal(o.attempts, 1);
  assert.equal(s.calls.played.length, 1);
  assert.equal(o.trail.length, 1); assert.equal(o.trail[0].problem, null);
});

test('retry after rejected takes, then play the passing one only', async () => {
  const s = scripted([truncated, good('zh', ZH, 'g2')], [{ text: ZH, cer: 0, ms: 5 }]);
  const o = await runVerified(ZH, 'zh', s.deps);
  assert.equal(o.ok, true); assert.equal(o.attempts, 2); assert.equal((o.take as Take).tag, 'g2');
  assert.equal(s.calls.played.length, 1);
  assert.equal(o.rejected.length, 1); assert.match(o.rejected[0], /잘림/);
});

test('FAIL CLOSED: every attempt fails the length/loudness check → nothing is played', async () => {
  const s = scripted([truncated, silent, nan, runaway]);
  const o = await runVerified(ZH, 'zh', s.deps, 4);
  assert.equal(o.ok, false); assert.equal(o.played, false);
  assert.equal(s.calls.played.length, 0, 'a failed take must never be played');
  assert.equal(o.attempts, 4); assert.equal(s.calls.synth, 4); assert.equal(o.rejected.length, 4);
  assert.equal(o.failure, FAIL_MESSAGE);
});

test('FAIL CLOSED: audible but unintelligible takes (content check) → nothing is played', async () => {
  // Like en(Savannah) on the Galaxy: normal length/loudness, recognizer hears "Like, subscribe."
  const s = scripted([good('en', EN)], [
    { text: 'Like, subscribe.', cer: 0.84, ms: 5 }, { text: '2.5-3-4-5-6', cer: 0.92, ms: 5 },
    { text: 'I am a form capped', cer: 0.78, ms: 5 }, { text: 'I am allergic to', cer: 0.65, ms: 5 },
  ]);
  const o = await runVerified(EN, 'en', s.deps, 4);
  assert.equal(o.ok, false); assert.equal(o.played, false); assert.equal(s.calls.played.length, 0);
  assert.equal(s.calls.verify, 4);
  assert.equal(o.heardCer, 0.65, 'best failed take kept for diagnostics only');
});

test('recognizer error counts as a failed check (fail closed), not as a pass', async () => {
  const s = scripted([good('zh', ZH)], [new Error('wasm OOM')]);
  const o = await runVerified(ZH, 'zh', s.deps, 2);
  assert.equal(o.ok, false); assert.equal(s.calls.played.length, 0);
  assert.match(o.rejected[0], /내용 검사 오류/);
});

test('NaN error rate from the recognizer is treated as unintelligible', async () => {
  const s = scripted([good('zh', ZH)], [{ text: '', cer: NaN, ms: 1 }]);
  const o = await runVerified(ZH, 'zh', s.deps, 1);
  assert.equal(o.ok, false); assert.equal(s.calls.played.length, 0);
});

test('retries are bounded', async () => {
  assert.equal(clampAttempts(undefined), 4);
  assert.equal(clampAttempts(0), 1);
  assert.equal(clampAttempts(-3), 1);
  assert.equal(clampAttempts(1000), MAX_ATTEMPTS_LIMIT);
  assert.equal(clampAttempts(Number.NaN), 4);
  const s = scripted([silent]);
  const o = await runVerified(ZH, 'zh', s.deps, 1000);
  assert.equal(s.calls.synth, MAX_ATTEMPTS_LIMIT); assert.equal(o.attempts, MAX_ATTEMPTS_LIMIT);
});

test('play:false (measurement) never plays, even a passing take', async () => {
  const s = scripted([good('ko', KO)]);
  const o = await runVerified(KO, 'ko', { ...s.deps, play: undefined });
  assert.equal(o.ok, true); assert.equal(o.played, false); assert.equal(s.calls.played.length, 0);
});

test('profileSummary: numbers only, grouped by language and voice', () => {
  const rows = profileSummary([
    { lang: 'zh', voice: 'Meilin', ok: false, attempts: 4, readyMs: 30000, heardCer: 0.9, heard: '嗯嗯' } as never,
    { lang: 'zh', voice: 'Meilin', ok: true, attempts: 3, readyMs: 12000, heardCer: 0 },
    { lang: 'zh', voice: 'Seoyeon', ok: true, attempts: 1, readyMs: 3000, heardCer: 0.05 },
    { lang: 'en', voice: 'Savannah', ok: undefined, attempts: undefined },   // streaming run: no verdict, skipped
  ]);
  assert.equal(rows.length, 2);
  const m = rows.find(r => r.voice === 'Meilin')!;
  assert.deepEqual({ runs: m.runs, passed: m.passed, tries: m.tries, med: m.medianReadyMs, heard: m.medianHeardPct },
    { runs: 2, passed: 1, tries: 7, med: 21000, heard: 55 });
  assert.ok(!JSON.stringify(rows).includes('嗯'), 'summary must not carry recognized text');
});
