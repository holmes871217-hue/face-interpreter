// Regression tests for the lock between the diagnostic trace and ordinary synthesis (fake engine, synthetic PCM only).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runDiagCase } from './diag';
import {
  _setEngineModuleForTest, DIAG_ENGINE_TIMEOUT_MS, DIAG_RESET_NEEDED, diagIsActive, diagNeedsReset, engineDiag, synthesize, synthesizeVerified,
  type EngineDiagEvent,
} from './tts';

type DiagImpl = (on: boolean) => Promise<EngineDiagEvent[]>;
/** 0.5 s of a synthetic 220 Hz tone as raw float32 PCM (what /v2/generate streams). */
const tone = () => { const f = new Float32Array(22050); for (let i = 0; i < f.length; i++) f[i] = 0.1 * Math.sin(i * 2 * Math.PI * 220 / 44100); return f; };

interface Fake { diagCalls: boolean[]; fetches: number; hold: (() => void) | null; failFetch: boolean }
function install(diag: DiagImpl, opts: { holdStream?: boolean } = {}): Fake {
  const st: Fake = { diagCalls: [], fetches: 0, hold: null, failFetch: false };
  _setEngineModuleForTest({
    engine: {
      init: async () => {}, onFatal: () => {}, onEncoderProgress: () => {},
      diag: (on: boolean) => { st.diagCalls.push(on); return diag(on); },
    },
    localFetch: async () => {
      st.fetches++;
      if (st.failFetch) throw new Error('fake engine: generate failed');
      const pcm = new Uint8Array(tone().buffer);
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          const finish = () => { c.enqueue(pcm); c.close(); };
          if (opts.holdStream) st.hold = finish; else finish();
        },
      });
      return new Response(body, { status: 200 });
    },
  });
  return st;
}
const okDiag: DiagImpl = async on => (on ? [] : [{ k: 'p', slot: 0, rows: 1, ids: 1, cond: 1 }]);
const plain = (text = 'Hello.') => synthesize(text, 'en', { kind: 'auto' }, { play: false });
const flush = () => new Promise(r => setTimeout(r, 0));

beforeEach(() => { vi.useRealTimers(); });
afterEach(() => { _setEngineModuleForTest(null); vi.useRealTimers(); });

describe('engineDiag lock', () => {
  it('a rejected switch-on leaves no lock: ordinary synthesis works again', async () => {
    const st = install(async on => { if (on) throw new Error('worker refused'); return []; });
    await expect(engineDiag(true)).rejects.toThrow('worker refused');
    expect(diagIsActive()).toBe(false);
    expect(st.diagCalls).toEqual([true, false]);   // a best-effort switch-off was queued behind the failed switch-on
    const r = await plain();
    expect(r.audioSec).toBeCloseTo(0.5, 3);
  });

  it('a switch-on that never answers times out and leaves no lock', async () => {
    vi.useFakeTimers();
    const st = install(on => (on ? new Promise<EngineDiagEvent[]>(() => {}) : Promise.resolve([])));
    const p = engineDiag(true);
    const check = expect(p).rejects.toThrow('엔진 응답 없음');
    await vi.advanceTimersByTimeAsync(DIAG_ENGINE_TIMEOUT_MS + 1);
    await check;
    expect(diagIsActive()).toBe(false);
    expect(st.diagCalls).toEqual([true, false]);
    vi.useRealTimers();
    await expect(plain()).resolves.toBeTruthy();
  });

  it('a switch-off that fails keeps ordinary synthesis blocked until the worker confirms off (DIAG-OFF-56)', async () => {
    let offWorks = false;
    const st = install(async on => { if (!on && !offWorks) throw new Error('off failed'); return []; });
    await engineDiag(true);
    expect(diagIsActive()).toBe(true);
    await expect(engineDiag(false)).rejects.toThrow('off failed');
    expect(diagIsActive()).toBe(true);
    expect(diagNeedsReset()).toBe(true);
    await expect(plain()).rejects.toThrow(DIAG_RESET_NEEDED);
    expect(st.fetches).toBe(0);
    offWorks = true;
    await expect(plain()).resolves.toBeTruthy();   // the gate retried the switch-off, the worker confirmed
    expect(diagIsActive()).toBe(false);
  });

  it('while tracing, ordinary synthesis is refused and only the diagnostic request runs', async () => {
    const st = install(okDiag);
    await engineDiag(true);
    await expect(plain()).rejects.toThrow('계산 비교 진단 중');
    await expect(synthesizeVerified('Hello.', 'en', { kind: 'auto' }, { play: false, maxAttempts: 1 })).rejects.toThrow('계산 비교 진단 중');
    expect(st.fetches).toBe(0);
    await synthesize('Hello.', 'en', { kind: 'auto' }, { play: false, diagCase: true });
    expect(st.fetches).toBe(1);
    await engineDiag(false);
    await expect(plain()).resolves.toBeTruthy();
  });

  it('tracing cannot start twice', async () => {
    install(okDiag);
    await engineDiag(true);
    await expect(engineDiag(true)).rejects.toThrow('이미 계산 비교 진단');
    expect(diagIsActive()).toBe(true);
    await engineDiag(false);
    expect(diagIsActive()).toBe(false);
  });

  it('tracing cannot start while ordinary synthesis is still running', async () => {
    const st = install(okDiag, { holdStream: true });
    const running = plain();
    await flush();
    expect(st.hold).not.toBeNull();
    await expect(engineDiag(true)).rejects.toThrow('다른 합성이 진행 중');
    expect(st.diagCalls).toEqual([]);   // the engine was never asked to trace
    expect(diagIsActive()).toBe(false);
    st.hold!();
    await running;
    await engineDiag(true);
    expect(diagIsActive()).toBe(true);
    await engineDiag(false);
  });

  it('a verified synthesis holds the lock between its attempts (during the content check)', async () => {
    install(okDiag);
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const verify = async () => { await gate; return { text: 'hello', cer: 0, ms: 1 }; };
    const running = synthesizeVerified('Hello.', 'en', { kind: 'auto' }, { play: false, maxAttempts: 1, verify });
    await flush(); await flush();
    await expect(engineDiag(true)).rejects.toThrow('다른 합성이 진행 중');
    release();
    await running;
    await engineDiag(true);
    await engineDiag(false);
  });

  it('runDiagCase switches the trace off and recovers when its synthesis fails', async () => {
    const st = install(okDiag);
    st.failFetch = true;
    await expect(runDiagCase('en-savannah')).rejects.toThrow('generate failed');
    expect(st.diagCalls).toEqual([true, false]);
    expect(diagIsActive()).toBe(false);
    st.failFetch = false;
    await expect(plain()).resolves.toBeTruthy();
    const t = await runDiagCase('ko-seoyeon');
    expect(t.events.length).toBe(1);
    expect(diagIsActive()).toBe(false);
  });

  it('runDiagCase refuses to start while ordinary synthesis runs, without touching the engine trace', async () => {
    const st = install(okDiag, { holdStream: true });
    const running = plain();
    await flush();
    await expect(runDiagCase('zh-meilin')).rejects.toThrow('다른 합성이 진행 중');
    expect(st.diagCalls).toEqual([]);
    st.hold!();
    await running;
  });
});
