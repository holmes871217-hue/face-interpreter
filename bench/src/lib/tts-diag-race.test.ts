// PR #5 review on b794a2d: while a diagnostic start waits for the worker to confirm the trace is off (recovery from
// the 'unknown' state), neither ordinary synthesis nor a second diagnostic may start. A fake worker holds its
// switch-off answers until the test releases them; ordinary requests that reach it while it traces are violations.
// Synthetic PCM only.
import { afterEach, describe, expect, it } from 'vitest';
import {
  _setEngineModuleForTest, DIAG_RESET_NEEDED, diagIsActive, diagNeedsReset, engineDiag, synthesize, synthesizeVerified,
  type EngineDiagEvent,
} from './tts';

interface Pending { resolve: () => void; reject: (e: Error) => void }
interface Worker { tracing: boolean; held: Pending[]; holdOff: boolean; offFails: number; fetches: number; violations: number; allowDiag: boolean; calls: string[] }
const silence = () => new Uint8Array(new Float32Array(4410).buffer);

function installWorker(): Worker {
  const w: Worker = { tracing: false, held: [], holdOff: false, offFails: 0, fetches: 0, violations: 0, allowDiag: false, calls: [] };
  const diag = (on: boolean): Promise<EngineDiagEvent[]> => {
    w.calls.push(on ? 'on' : 'off');
    if (on) { w.tracing = true; return Promise.resolve([]); }
    const answer = (): EngineDiagEvent[] => { w.tracing = false; return []; };
    if (w.offFails > 0) { w.offFails--; return Promise.reject(new Error('fake worker: switch-off failed')); }
    if (!w.holdOff) return Promise.resolve(answer());
    return new Promise<EngineDiagEvent[]>((res, rej) => w.held.push({ resolve: () => res(answer()), reject: rej }));
  };
  _setEngineModuleForTest({
    engine: { init: async () => {}, onFatal: () => {}, onEncoderProgress: () => {}, diag },
    localFetch: async () => {
      w.fetches++;
      if (w.tracing && !w.allowDiag) w.violations++;
      return new Response(silence(), { status: 200 });
    },
  });
  return w;
}
/** Puts the app into the 'unknown' state: trace on, then a failed switch-off. */
async function intoUnknown(w: Worker) {
  await engineDiag(true);
  w.offFails = 1;
  await expect(engineDiag(false)).rejects.toThrow('switch-off failed');
  expect(diagNeedsReset()).toBe(true);
}
const plain = () => synthesize('Good morning.', 'en', { kind: 'auto' }, { play: false });
const tick = () => new Promise(r => setTimeout(r, 0));

afterEach(() => { _setEngineModuleForTest(null); });

describe('diagnostic start during recovery is exclusive', () => {
  it('while a start waits for the recovery switch-off, ordinary synthesis and a second start are refused', async () => {
    const w = installWorker();
    await intoUnknown(w);
    w.holdOff = true;
    const start = engineDiag(true);          // waits for the worker to confirm off
    await tick();
    expect(w.held.length).toBe(1);
    expect(diagIsActive()).toBe(true);
    await expect(plain()).rejects.toThrow('계산 비교 진단 중');
    await expect(synthesizeVerified('Good morning.', 'en', { kind: 'auto' }, { play: false, maxAttempts: 1 })).rejects.toThrow('계산 비교 진단 중');
    await expect(engineDiag(true)).rejects.toThrow('이미 계산 비교 진단');
    expect(w.fetches).toBe(0);
    expect(w.held.length).toBe(1);           // the refused calls did not ask the worker anything
    w.held[0].resolve();
    await start;                              // recovered, then switched on
    expect(w.tracing).toBe(true);
    await expect(plain()).rejects.toThrow('계산 비교 진단 중');
    w.holdOff = false;
    await engineDiag(false);
    await expect(plain()).resolves.toBeTruthy();
    expect(w.violations).toBe(0);
    expect(w.calls).toEqual(['on', 'off', 'off', 'on', 'off']);
  });

  it('while ordinary synthesis waits for the recovery switch-off, a diagnostic start is refused', async () => {
    const w = installWorker();
    await intoUnknown(w);
    w.holdOff = true;
    const run = plain();                      // its gate waits for the worker to confirm off
    await tick();
    expect(w.held.length).toBe(1);
    await expect(engineDiag(true)).rejects.toThrow('다른 합성이 진행 중');
    w.held[0].resolve();
    await expect(run).resolves.toBeTruthy();
    expect(w.tracing).toBe(false);
    expect(w.violations).toBe(0);
    expect(w.calls).toEqual(['on', 'off', 'off']);   // the refused start never reached the worker
  });

  it('two starts at the same moment from the off state: exactly one is admitted', async () => {
    const w = installWorker();
    const results = await Promise.allSettled([engineDiag(true), engineDiag(true)]);
    expect(results.map(r => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(w.calls).toEqual(['on']);
    await engineDiag(false);
    await expect(plain()).resolves.toBeTruthy();
    expect(w.violations).toBe(0);
  });

  it('a start whose recovery switch-off fails releases its reservation and leaves the unknown state', async () => {
    const w = installWorker();
    await intoUnknown(w);
    w.holdOff = true;
    const start = engineDiag(true);
    await tick();
    w.held[0].reject(new Error('fake worker: switch-off failed'));
    await expect(start).rejects.toThrow(DIAG_RESET_NEEDED);
    expect(diagNeedsReset()).toBe(true);
    w.holdOff = false;
    await expect(plain()).resolves.toBeTruthy();   // the next request recovers
    expect(diagIsActive()).toBe(false);
    expect(w.violations).toBe(0);
  });

  it('many concurrent ordinary requests during recovery all wait for the confirmation, none reaches a tracing worker', async () => {
    const w = installWorker();
    await intoUnknown(w);
    w.holdOff = true;
    const runs = [plain(), plain(), plain()];
    await tick();
    await expect(engineDiag(true)).rejects.toThrow('다른 합성이 진행 중');
    for (const h of w.held) h.resolve();
    await Promise.all(runs);
    expect(w.fetches).toBe(3);
    expect(w.violations).toBe(0);
  });
});
