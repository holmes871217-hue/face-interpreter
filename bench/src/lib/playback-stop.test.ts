// "통역 중단" (SPEC 7: the user can stop interpreting) during playback: the current translation voice stops at once and
// nothing of it sounds in the next turn. Fake AudioContext (records started/stopped sources), fake engine, synthetic
// PCM only.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

interface FakeSource { buffer: unknown; started: boolean; stopped: boolean; at: number; onended: (() => void) | null;
  connect(): void; disconnect(): void; start(at: number): void; stop(): void }
const sources: FakeSource[] = [];
class FakeAudioContext {
  state = 'running';
  currentTime = 0;
  destination = {};
  async resume() {}
  createBuffer(_ch: number, len: number, sr: number) { return { duration: len / sr, copyToChannel() {} }; }
  createBufferSource(): FakeSource {
    const s: FakeSource = {
      buffer: null, started: false, stopped: false, at: -1, onended: null,
      connect() {}, disconnect() {},
      start(at: number) { s.started = true; s.at = at; },
      stop() { if (!s.stopped) { s.stopped = true; s.onended?.(); } },   // browsers fire 'ended' on stop
    };
    sources.push(s);
    return s;
  }
}
(globalThis as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
/** Lets every started, unstopped source finish naturally. */
const finishAll = () => { for (const s of sources) if (s.started && !s.stopped) { s.stopped = true; s.onended?.(); } };
const sounding = () => sources.filter(s => s.started && !s.stopped).length;

const { activePlaybackCount, playPcm, stopAllPlayback, StreamPlayer } = await import('./audio');
const { _setEngineModuleForTest, synthesize, synthesizeVerified } = await import('./tts');
type Verifier = import('./tts').Verifier;

const tone = (n = 44100) => { const f = new Float32Array(n); for (let i = 0; i < n; i++) f[i] = 0.1 * Math.sin(i / 7); return f; };
const tick = () => new Promise(r => setTimeout(r, 0));

/** Fake engine: each generate returns a whole take, or (stream mode) the take in two chunks with a gate in between. */
function install(opts: { stream?: boolean; ignoreAbort?: boolean; empty?: boolean } = {}) {
  const st = { generates: 0, releaseSecond: null as null | (() => void) };
  _setEngineModuleForTest({
    engine: { init: async () => {}, onFatal: () => {}, onEncoderProgress: () => {}, diag: async () => [] },
    localFetch: async (_p: string, init?: RequestInit) => {
      st.generates++;
      const pcm = tone(44100);
      const bytes = new Uint8Array(pcm.buffer as ArrayBuffer);
      if (opts.empty) return new Response(new ReadableStream<Uint8Array>({ start(c) { c.close(); } }), { status: 200 });
      if (!opts.stream) return new Response(bytes, { status: 200 });
      const half = bytes.length / 2;
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(bytes.slice(0, half));
          st.releaseSecond = () => { try { c.enqueue(bytes.slice(half)); c.close(); } catch { /* cancelled */ } };
          if (!opts.ignoreAbort) init?.signal?.addEventListener('abort', () => { try { c.error(Object.assign(new Error('aborted'), { name: 'AbortError' })); } catch { /* closed */ } });
        },
      });
      return new Response(body, { status: 200 });
    },
  });
  return st;
}

beforeEach(() => { sources.length = 0; });
afterEach(() => { stopAllPlayback(); _setEngineModuleForTest(null); });

describe('stop interpreting during playback', () => {
  it('playPcm: an abort during playback cuts the take off at once and rejects', async () => {
    const ac = new AbortController();
    const p = playPcm(tone(), 44100, ac.signal);
    await tick();
    expect(sounding()).toBe(1);
    ac.abort();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(sounding()).toBe(0);
    expect(sources[0].stopped).toBe(true);
    expect(activePlaybackCount()).toBe(0);
  });

  it('playPcm: an already-aborted signal plays nothing', async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(playPcm(tone(), 44100, ac.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(sources.length).toBe(0);
  });

  it('stable mode: stopped during the content check (after generation, before playback) never starts playback', async () => {
    install();
    const ac = new AbortController();
    const verify: Verifier = async () => { ac.abort(); return { text: 'good morning', cer: 0, ms: 1 }; };
    await expect(synthesizeVerified('Good morning.', 'en', { kind: 'auto' }, { play: true, signal: ac.signal, verify, maxAttempts: 1 }))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(sources.filter(s => s.started).length).toBe(0);
  });

  it('stable mode: stopped while playing → cut off; the next turn plays only its own take', async () => {
    install();
    const ac1 = new AbortController();
    const turn1 = synthesizeVerified('Good morning.', 'en', { kind: 'auto' }, { play: true, signal: ac1.signal, maxAttempts: 1 });
    for (let i = 0; i < 20 && sounding() === 0; i++) await tick();
    expect(sounding()).toBe(1);
    ac1.abort();
    await expect(turn1).rejects.toMatchObject({ name: 'AbortError' });
    expect(sounding()).toBe(0);
    expect(activePlaybackCount()).toBe(0);
    // next turn
    const turn2 = synthesizeVerified('Good morning.', 'en', { kind: 'auto' }, { play: true, signal: new AbortController().signal, maxAttempts: 1 });
    for (let i = 0; i < 20 && sounding() === 0; i++) await tick();
    expect(sounding()).toBe(1);                       // only the new take
    expect(sources[0].stopped).toBe(true);            // the old one stays silent
    finishAll();
    const r = await turn2;
    expect(r.ok).toBe(true);
    expect(sources.filter(s => s.started).length).toBe(2);
  });

  it('streaming playback: abort after the first chunk stops it, and the late second chunk is never scheduled', async () => {
    const st = install({ stream: true });
    const ac = new AbortController();
    const p = synthesize('Good morning.', 'en', { kind: 'auto' }, { play: true, prebufferSec: 0, signal: ac.signal });
    for (let i = 0; i < 20 && sounding() === 0; i++) await tick();
    expect(sounding()).toBe(1);
    ac.abort();
    st.releaseSecond?.();                             // arrives after the stop
    await expect(p).rejects.toBeTruthy();
    await tick();
    expect(sounding()).toBe(0);
    expect(sources.length).toBe(1);                   // the late chunk was not scheduled
    expect(activePlaybackCount()).toBe(0);
  });

  it('streaming playback when the engine keeps streaming after the abort: playback still stops at once', async () => {
    const st = install({ stream: true, ignoreAbort: true });
    const ac = new AbortController();
    const p = synthesize('Good morning.', 'en', { kind: 'auto' }, { play: true, prebufferSec: 0, signal: ac.signal });
    for (let i = 0; i < 20 && sounding() === 0; i++) await tick();
    expect(sounding()).toBe(1);
    ac.abort();
    expect(sounding()).toBe(0);                       // cut off before the engine has even finished
    st.releaseSecond?.();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(sources.length).toBe(1);
    expect(activePlaybackCount()).toBe(0);
  });

  it("the stop button's stopAllPlayback() silences a stream with no signal and ignores its late chunks", async () => {
    const st = install({ stream: true });
    const p = synthesize('Good morning.', 'en', { kind: 'auto' }, { play: true, prebufferSec: 0 });
    for (let i = 0; i < 20 && sounding() === 0; i++) await tick();
    expect(stopAllPlayback()).toBe(1);
    expect(sounding()).toBe(0);
    st.releaseSecond?.();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(sources.length).toBe(1);
    expect(activePlaybackCount()).toBe(0);
  });

  it('normal playback is unchanged: a full take plays once and finishes', async () => {
    const p = playPcm(tone(), 44100);
    await tick();
    expect(sounding()).toBe(1);
    finishAll();
    await expect(p).resolves.toBeUndefined();
    expect(activePlaybackCount()).toBe(0);
  });
});

// Codex review on 1cb09b2 (P2): a streaming player whose stream ends after its audio has already finished, or that
// never got any audio, stayed registered for stop-all forever.
describe('streaming players are released when the stream ends after playback has finished', () => {
  const ctx = () => new (globalThis as unknown as { AudioContext: new () => AudioContext }).AudioContext();

  it('empty stream: end() releases the player and ended() resolves', async () => {
    const p = new StreamPlayer(ctx(), 44100, 0);
    expect(activePlaybackCount()).toBe(1);
    p.end();
    await p.ended();
    expect(activePlaybackCount()).toBe(0);
  });

  it('last piece already played when the end of the stream arrives: released at end()', async () => {
    const p = new StreamPlayer(ctx(), 44100, 0);
    p.push(tone(4410));
    expect(sounding()).toBe(1);
    finishAll();                                     // the audio ran out before EOF
    expect(activePlaybackCount()).toBe(1);           // more audio may still come: not released yet
    p.end();
    await p.ended();
    expect(activePlaybackCount()).toBe(0);
  });

  it('end() while still playing: released only when the last piece has played', async () => {
    const p = new StreamPlayer(ctx(), 44100, 0);
    p.push(tone(4410));
    p.end();
    expect(activePlaybackCount()).toBe(1);
    finishAll();
    await p.ended();
    expect(activePlaybackCount()).toBe(0);
  });

  it('underrun mid-stream then more audio: kept while the stream is open, released after the last piece', async () => {
    const p = new StreamPlayer(ctx(), 44100, 0);
    p.push(tone(4410));
    finishAll();                                     // ran dry mid-stream
    p.push(tone(4410));
    expect(activePlaybackCount()).toBe(1);
    p.end();
    finishAll();
    await p.ended();
    expect(activePlaybackCount()).toBe(0);
    expect(sources.length).toBe(2);
  });

  it('streaming synthesis of an empty response leaves no player registered', async () => {
    install({ empty: true });
    const r = await synthesize('Good morning.', 'en', { kind: 'auto' }, { play: true, prebufferSec: 0 });
    expect(r.audioSec).toBe(0);
    expect(activePlaybackCount()).toBe(0);
  });

  it('streaming synthesis whose audio finished before EOF leaves no player registered', async () => {
    const st = install({ stream: true });
    const p = synthesize('Good morning.', 'en', { kind: 'auto' }, { play: true, prebufferSec: 0 });
    for (let i = 0; i < 20 && sounding() === 0; i++) await tick();
    finishAll();                                     // first half played out before the rest arrived
    st.releaseSecond?.();
    for (let i = 0; i < 20 && sounding() === 0; i++) await tick();
    finishAll();
    await p;
    expect(activePlaybackCount()).toBe(0);
  });
});

describe('stable mode tells the screen when playback really starts', () => {
  it('onPlayStart fires once, after generation and checks, right before the take starts playing', async () => {
    install();
    let startedAtCall = -1, calls = 0;
    const verify: Verifier = async () => { expect(calls).toBe(0); return { text: 'good morning', cer: 0, ms: 1 }; };
    const p = synthesizeVerified('Good morning.', 'en', { kind: 'auto' }, { play: true, maxAttempts: 1, verify,
      onPlayStart: () => { calls++; startedAtCall = sources.filter(s => s.started).length; } });
    for (let i = 0; i < 20 && sounding() === 0; i++) await tick();
    expect(calls).toBe(1);
    expect(startedAtCall).toBe(0);                    // nothing was playing yet when it fired
    expect(sounding()).toBe(1);
    finishAll();
    await p;
    expect(calls).toBe(1);
  });

  it('a run stopped before playback never reports playback', async () => {
    install();
    const ac = new AbortController();
    let calls = 0;
    const verify: Verifier = async () => { ac.abort(); return { text: 'good morning', cer: 0, ms: 1 }; };
    await expect(synthesizeVerified('Good morning.', 'en', { kind: 'auto' }, { play: true, signal: ac.signal, verify, maxAttempts: 1, onPlayStart: () => { calls++; } }))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(calls).toBe(0);
  });
});
