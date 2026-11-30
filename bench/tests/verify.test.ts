// Regression tests for stable-mode take selection (fail-closed). Synthetic takes only: no audio, no models, no network.
// Run: npm test   (Node's built-in test runner with type stripping; no extra dependencies)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampAttempts, expectedSec, MAX_ATTEMPTS_LIMIT, SEED_STEP, selectTake, takeProblem, ttsStatus, type TakeStats } from '../src/lib/verify.ts';

const TEXT = '안녕하세요 반갑습니다';            // ko, ~2 s expected
const EXP = expectedSec(TEXT, 'ko');

const good = (): TakeStats => ({ audioSec: EXP, rmsDb: -22, capped: false, nonFinite: 0, pcm: new Float32Array(8) });
const truncated = (): TakeStats => ({ audioSec: 0.3, rmsDb: -22, capped: false, nonFinite: 0, pcm: new Float32Array(8) });
const silent = (): TakeStats => ({ audioSec: EXP, rmsDb: -60, capped: false, nonFinite: 0, pcm: new Float32Array(8) });
const runaway = (): TakeStats => ({ audioSec: EXP * 5 + 5, rmsDb: -22, capped: false, nonFinite: 0, pcm: new Float32Array(8) });
const broken = (): TakeStats => ({ audioSec: EXP, rmsDb: -22, capped: false, nonFinite: 12, pcm: new Float32Array(8) });

/** Fake engine that returns the given takes in order and records seeds; fake speaker that records what it played. */
function rig(takes: (() => TakeStats)[]) {
  const seeds: number[] = [];
  const played: Float32Array[] = [];
  let i = 0;
  return {
    seeds, played,
    deps: {
      generate: async (seed: number) => { seeds.push(seed); const t = takes[Math.min(i, takes.length - 1)](); i++; return t; },
      play: async (pcm: Float32Array) => { played.push(pcm); },
      now: () => 0,
    },
  };
}

test('takeProblem: good take passes; truncated / silent / runaway / NaN / capped are rejected', () => {
  assert.equal(takeProblem(good(), TEXT, 'ko'), null);
  assert.match(takeProblem(truncated(), TEXT, 'ko')!, /잘림/);
  assert.equal(takeProblem(silent(), TEXT, 'ko'), '무음');
  assert.match(takeProblem(runaway(), TEXT, 'ko')!, /늘어짐/);
  assert.equal(takeProblem(broken(), TEXT, 'ko'), '깨진 값');
  assert.match(takeProblem({ ...good(), capped: true }, TEXT, 'ko')!, /상한/);
  assert.equal(takeProblem({ ...good(), rmsDb: NaN }, TEXT, 'ko'), '무음');
  assert.match(takeProblem({ ...good(), audioSec: NaN }, TEXT, 'ko')!, /잘림/);
});

test('pass on first attempt: played once, ok', async () => {
  const r = rig([good]);
  const s = await selectTake(TEXT, 'ko', r.deps);
  assert.equal(s.ok, true);
  assert.equal(s.played, true);
  assert.equal(s.attempts, 1);
  assert.deepEqual(s.rejected, []);
  assert.equal(r.played.length, 1);
  assert.ok(s.take);
});

test('pass after retries: only the passing take is played, seeds differ', async () => {
  const r = rig([truncated, silent, good]);
  const s = await selectTake(TEXT, 'ko', r.deps, { seed: 10 });
  assert.equal(s.ok, true);
  assert.equal(s.attempts, 3);
  assert.equal(s.rejected.length, 2);
  assert.equal(r.played.length, 1);
  assert.deepEqual(r.seeds, [10, 10 + SEED_STEP, 10 + 2 * SEED_STEP]);
});

test('all attempts fail (length/volume): fail-closed, nothing played, not reported as success', async () => {
  const r = rig([truncated, silent, runaway, broken]);
  const s = await selectTake(TEXT, 'ko', r.deps, { maxAttempts: 4 });
  assert.equal(s.ok, false);
  assert.equal(s.played, false);
  assert.equal(s.take, null);
  assert.equal(s.playEndMs, null);
  assert.equal(s.attempts, 4);
  assert.equal(s.rejected.length, 4);
  assert.equal(r.played.length, 0, 'a failed take must never reach the speaker');
  assert.doesNotMatch(ttsStatus(s), /재생 완료/);
  assert.match(ttsStatus(s), /재생 안 함/);
});

test('all attempts fail the content (ASR) check: nothing played, best failed kept for diagnostics only', async () => {
  const r = rig([good]);
  const cers = [0.9, 0.5, 0.7];
  let k = 0;
  const verify = async () => { const c = cers[k++]; return { text: `hyp${c}`, cer: c, ms: 5 }; };
  const s = await selectTake(TEXT, 'ko', { ...r.deps, verify }, { maxAttempts: 3 });
  assert.equal(s.ok, false);
  assert.equal(s.played, false);
  assert.equal(r.played.length, 0);
  assert.equal(s.rejected.length, 3);
  assert.match(s.rejected[0], /알아듣기 어려움/);
  assert.equal(s.bestFailed?.heardCer, 0.5);
  assert.equal(s.heard, undefined, 'no "heard" text is attached to a failed result as if it were played');
  assert.equal(s.checkMs, 15);
});

test('content check passes at the threshold and only then plays', async () => {
  const r = rig([good]);
  const s = await selectTake(TEXT, 'ko', { ...r.deps, verify: async () => ({ text: 'ok', cer: 0.4, ms: 1 }) });
  assert.equal(s.ok, true);
  assert.equal(r.played.length, 1);
  assert.equal(s.heardCer, 0.4);
});

test('content check with NaN error rate is a failure, not a pass', async () => {
  const r = rig([good]);
  const s = await selectTake(TEXT, 'ko', { ...r.deps, verify: async () => ({ text: '', cer: NaN, ms: 1 }) }, { maxAttempts: 2 });
  assert.equal(s.ok, false);
  assert.equal(r.played.length, 0);
});

test('bounded retry: attempts clamped to [1, MAX_ATTEMPTS_LIMIT]', async () => {
  assert.equal(clampAttempts(undefined), 4);
  assert.equal(clampAttempts(0), 1);
  assert.equal(clampAttempts(-3), 1);
  assert.equal(clampAttempts(Infinity), 4);
  assert.equal(clampAttempts(1000), MAX_ATTEMPTS_LIMIT);
  const r = rig([silent]);
  const s = await selectTake(TEXT, 'ko', r.deps, { maxAttempts: 1000 });
  assert.equal(r.seeds.length, MAX_ATTEMPTS_LIMIT);
  assert.equal(s.attempts, MAX_ATTEMPTS_LIMIT);
  assert.equal(r.played.length, 0);
});

test('cancellation before start: no generation, no playback, AbortError', async () => {
  const r = rig([good]);
  const ac = new AbortController(); ac.abort();
  await assert.rejects(selectTake(TEXT, 'ko', r.deps, { signal: ac.signal }), { name: 'AbortError' });
  assert.equal(r.seeds.length, 0);
  assert.equal(r.played.length, 0);
});

test('cancellation during generation: a good take that finishes after abort is not played and no retry follows', async () => {
  const ac = new AbortController();
  const played: Float32Array[] = [];
  let calls = 0;
  const deps = {
    generate: async () => { calls++; ac.abort(); return good(); },
    play: async (p: Float32Array) => { played.push(p); },
  };
  await assert.rejects(selectTake(TEXT, 'ko', deps, { signal: ac.signal }), { name: 'AbortError' });
  assert.equal(calls, 1);
  assert.equal(played.length, 0);
});

test('cancellation during the content check: not played', async () => {
  const ac = new AbortController();
  const r = rig([good]);
  const verify = async () => { ac.abort(); return { text: 'ok', cer: 0, ms: 1 }; };
  await assert.rejects(selectTake(TEXT, 'ko', { ...r.deps, verify }, { signal: ac.signal }), { name: 'AbortError' });
  assert.equal(r.played.length, 0);
});

test('engine error propagates (no silent fallback) and nothing is played', async () => {
  const played: Float32Array[] = [];
  const deps = { generate: async (): Promise<TakeStats> => { throw new Error('GPU device lost'); }, play: async (p: Float32Array) => { played.push(p); } };
  await assert.rejects(selectTake(TEXT, 'ko', deps), /device lost/);
  assert.equal(played.length, 0);
});

test('no player given (play: false): passing take is returned but marked not played', async () => {
  const s = await selectTake(TEXT, 'ko', { generate: async () => good(), now: () => 0 });
  assert.equal(s.ok, true);
  assert.equal(s.played, false);
});
