// DIAG-OFF-56 (PR #5 review): when the diagnostic switch-off fails or times out, the engine worker may keep tracing.
// Ordinary synthesis must not reach the worker until it confirms the trace is off. A fake worker models the trace
// state; every generate request that arrives while it traces is counted as a violation. Synthetic PCM only.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runDiagCase } from './diag';
import {
  _setEngineModuleForTest, DIAG_ENGINE_TIMEOUT_MS, DIAG_RESET_NEEDED, diagIsActive, diagNeedsReset, engineDiag, synthesize,
  synthesizeVerified, type EngineDiagEvent,
} from './tts';

interface Worker {
  tracing: boolean;
  /** Upcoming switch-offs that fail (the worker keeps tracing). */
  offFails: number;
  /** Switch-offs never answer (the worker keeps tracing). */
  offHangs: boolean;
  /** The next switch-on fails; with onTracesAnyway the worker has turned tracing on before failing. */
  onFails: boolean;
  onTracesAnyway: boolean;
  fetches: number;
  /** Ordinary generate requests that reached the worker while it was tracing (must stay 0). */
  violations: number;
  diagCalls: string[];
  allowDiagRequest: boolean;
}
const silence = () => new Uint8Array(new Float32Array(22050).buffer);

function installWorker(init: Partial<Worker> = {}): Worker {
  const w: Worker = { tracing: false, offFails: 0, offHangs: false, onFails: false, onTracesAnyway: false, fetches: 0,
    violations: 0, diagCalls: [], allowDiagRequest: false, ...init };
  const diag = async (on: boolean): Promise<EngineDiagEvent[]> => {
    if (on) {
      w.diagCalls.push('on');
      if (w.onFails) { w.onFails = false; if (w.onTracesAnyway) w.tracing = true; throw new Error('fake worker: switch-on failed'); }
      w.tracing = true;
      return [];
    }
    w.diagCalls.push('off');
    if (w.offHangs) return new Promise<EngineDiagEvent[]>(() => {});
    if (w.offFails > 0) { w.offFails--; throw new Error('fake worker: switch-off failed'); }
    w.tracing = false;
    return [{ k: 'p', slot: 0, rows: 1, ids: 7, cond: 7 }];
  };
  _setEngineModuleForTest({
    engine: { init: async () => {}, onFatal: () => {}, onEncoderProgress: () => {}, diag },
    localFetch: async () => {
      w.fetches++;
      if (w.tracing && !w.allowDiagRequest) w.violations++;
      return new Response(silence(), { status: 200 });
    },
  });
  return w;
}
const plain = () => synthesize('Good morning.', 'en', { kind: 'auto' }, { play: false });

afterEach(() => { _setEngineModuleForTest(null); vi.useRealTimers(); });

describe('DIAG-OFF-56: no ordinary synthesis until the worker confirms the trace is off', () => {
  it('switch-off fails: ordinary and verified synthesis are refused, nothing reaches the tracing worker', async () => {
    const w = installWorker();
    await engineDiag(true);
    w.offFails = 99;
    await expect(engineDiag(false)).rejects.toThrow('switch-off failed');
    expect(w.tracing).toBe(true);
    expect(diagNeedsReset()).toBe(true);
    await expect(plain()).rejects.toThrow(DIAG_RESET_NEEDED);
    await expect(synthesizeVerified('Good morning.', 'en', { kind: 'auto' }, { play: false, maxAttempts: 1 })).rejects.toThrow(DIAG_RESET_NEEDED);
    expect(w.fetches).toBe(0);
    expect(w.violations).toBe(0);
  });

  it('repeated switch-off failures keep blocking; each request retries the switch-off first', async () => {
    const w = installWorker();
    await engineDiag(true);
    w.offFails = 4;
    await expect(engineDiag(false)).rejects.toThrow();          // failure 1
    await expect(plain()).rejects.toThrow(DIAG_RESET_NEEDED);    // failure 2 (retried by the gate)
    await expect(engineDiag(false)).rejects.toThrow();          // failure 3
    await expect(plain()).rejects.toThrow(DIAG_RESET_NEEDED);    // failure 4
    expect(w.diagCalls).toEqual(['on', 'off', 'off', 'off', 'off']);
    expect(w.tracing).toBe(true);
    expect(w.fetches).toBe(0);
    // the worker answers at last: confirmed off, ordinary synthesis runs normally
    await expect(plain()).resolves.toBeTruthy();
    expect(w.tracing).toBe(false);
    expect(diagIsActive()).toBe(false);
    expect(diagNeedsReset()).toBe(false);
    expect(w.fetches).toBe(1);
    expect(w.violations).toBe(0);
  });

  it('a switch-off that never answers times out and blocks until a later switch-off is confirmed', async () => {
    vi.useFakeTimers();
    const w = installWorker();
    await engineDiag(true);
    w.offHangs = true;
    const off = engineDiag(false);
    const offCheck = expect(off).rejects.toThrow('엔진 응답 없음');
    await vi.advanceTimersByTimeAsync(DIAG_ENGINE_TIMEOUT_MS + 1);
    await offCheck;
    expect(diagNeedsReset()).toBe(true);
    const p = plain();
    const pCheck = expect(p).rejects.toThrow(DIAG_RESET_NEEDED);
    await vi.advanceTimersByTimeAsync(DIAG_ENGINE_TIMEOUT_MS + 1);
    await pCheck;
    expect(w.fetches).toBe(0);
    w.offHangs = false;
    vi.useRealTimers();
    await expect(plain()).resolves.toBeTruthy();
    expect(w.violations).toBe(0);
  });

  it('switch-on fails after the worker started tracing, and the clean-up switch-off fails too: blocked, then recovers', async () => {
    const w = installWorker({ onFails: true, onTracesAnyway: true, offFails: 1 });
    await expect(engineDiag(true)).rejects.toThrow('switch-on failed');
    expect(w.diagCalls).toEqual(['on', 'off']);                 // clean-up attempted at once
    expect(w.tracing).toBe(true);
    expect(diagNeedsReset()).toBe(true);
    // the diagnostic itself cannot start again either until the worker confirms off
    w.offFails = 1;
    await expect(engineDiag(true)).rejects.toThrow(DIAG_RESET_NEEDED);
    expect(w.fetches).toBe(0);
    // recovery: the next request's retry is answered
    await expect(plain()).resolves.toBeTruthy();
    expect(w.tracing).toBe(false);
    expect(w.violations).toBe(0);
  });

  it('switch-on fails but the clean-up switch-off is confirmed: ordinary synthesis works at once', async () => {
    const w = installWorker({ onFails: true, onTracesAnyway: true });
    await expect(engineDiag(true)).rejects.toThrow('switch-on failed');
    expect(w.tracing).toBe(false);
    expect(diagIsActive()).toBe(false);
    await expect(plain()).resolves.toBeTruthy();
    expect(w.violations).toBe(0);
  });

  it('runDiagCase whose switch-off fails leaves synthesis blocked until the worker confirms', async () => {
    const w = installWorker({ allowDiagRequest: true });
    w.offFails = 2;   // the switch-off after the diagnostic request and runDiagCase's own retry both fail
    await expect(runDiagCase('en-savannah')).rejects.toThrow('switch-off failed');
    expect(w.tracing).toBe(true);
    w.allowDiagRequest = false;
    const before = w.fetches;
    w.offFails = 1;
    await expect(plain()).rejects.toThrow(DIAG_RESET_NEEDED);
    expect(w.fetches).toBe(before);
    await expect(plain()).resolves.toBeTruthy();
    expect(w.violations).toBe(0);
  });

  it('normal path still works: on, diagnostic request, confirmed off, then ordinary synthesis', async () => {
    const w = installWorker({ allowDiagRequest: true });
    const t = await runDiagCase('ko-seoyeon');
    expect(t.events.length).toBe(1);
    expect(w.tracing).toBe(false);
    w.allowDiagRequest = false;
    await expect(plain()).resolves.toBeTruthy();
    expect(w.diagCalls).toEqual(['on', 'off']);
    expect(w.violations).toBe(0);
  });
});
