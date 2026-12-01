/** Microphone capture, a simple energy VAD, resampling and WAV encoding. Everything stays in memory. */

export interface CaptureResult {
  pcm: Float32Array;          // mono, at `sampleRate`
  sampleRate: number;
  /** ms from capture start to first / last voiced frame (VAD), or null when no speech was found. */
  speechStartMs: number | null;
  speechEndMs: number | null;
  /** ms between the last voiced frame and the moment capture stopped (end-of-utterance detection delay). */
  endDetectMs: number | null;
  stoppedBy: 'vad' | 'manual' | 'max' | 'abort';
  durationMs: number;
}

export interface CaptureOptions {
  vad: boolean;
  hangoverMs: number;     // silence needed after speech to end the utterance
  maxMs: number;
  onLevel?: (rms: number, speaking: boolean) => void;
}

let sharedCtx: AudioContext | null = null;
let workletLoading: Promise<void> | null = null;

/** Loads the capture worklet once; captures that start while it is loading share the same load. */
function loadCaptureWorklet(ctx: AudioContext): Promise<void> {
  if (!workletLoading) {
    workletLoading = ctx.audioWorklet.addModule(new URL('./pcm-capture-worklet.js', document.baseURI).href)
      .catch(e => { workletLoading = null; throw e; });
  }
  return workletLoading;
}

/** One AudioContext for capture and playback; must be created/resumed from a user gesture (iOS). */
export async function audioContext(): Promise<AudioContext> {
  if (!sharedCtx) sharedCtx = new AudioContext({ latencyHint: 'interactive' });
  if (sharedCtx.state !== 'running') await sharedCtx.resume();
  return sharedCtx;
}

export class MicCapture {
  private stream: MediaStream | null = null;
  private node: AudioWorkletNode | null = null;
  private src: MediaStreamAudioSourceNode | null = null;
  /** Silent gain to the destination that keeps the graph pulling; kept so it can be disconnected too. */
  private mute: GainNode | null = null;
  private chunks: Float32Array[] = [];
  private resolve: ((r: CaptureResult) => void) | null = null;
  private stopReason: CaptureResult['stoppedBy'] = 'manual';
  private sr = 48000;
  private speechStart: number | null = null;
  private lastVoiced: number | null = null;
  private noiseFloor = 0;
  private framesSeen = 0;
  private samples = 0;
  private done = false;
  /** The result, kept once finished, so a stop that comes before start() has a promise to resolve still ends the turn. */
  private final: CaptureResult | null = null;

  /** Resolves when the capture finishes for any reason; start() races its setup steps against it. */
  private readonly stopped: Promise<void>;
  private signalStopped!: () => void;

  constructor(private opts: CaptureOptions) {
    this.stopped = new Promise<void>(r => { this.signalStopped = r; });
  }

  /** Opens the microphone and resolves with the recording when capture ends (VAD, stop(), max length).
   *  stop() may come at any time, also while the audio context, the worklet load or the permission prompt is still
   *  pending: start() then returns at once (it does not wait for those steps), the turn ends with stoppedBy = the stop
   *  reason, a microphone granted later is closed at once and never connected, and a step that fails after the stop
   *  (permission refused, resume failed) is not reported as an error. Each capture only ever closes its own tracks. */
  async start(): Promise<Promise<CaptureResult>> {
    const result = new Promise<CaptureResult>(r => { this.resolve = r; if (this.final) r(this.final); });
    if (this.done) return result;                       // stopped before it started: no permission prompt at all
    try {
      const c = await this.untilStopped(audioContext());
      // Each check is repeated here: a stop can still come between untilStopped() deciding and this line resuming.
      if (!c || this.done) return result;
      const ctx = c.v;
      if (!(await this.untilStopped(loadCaptureWorklet(ctx))) || this.done) return result;
      const s = await this.untilStopped(
        navigator.mediaDevices.getUserMedia({
          audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        }),
        // Granted after the stop: close this turn's microphone at once and do not connect anything.
        late => late.getTracks().forEach(t => t.stop()),
      );
      if (!s) return result;
      if (this.done) {
        // Stopped while the granted stream was on its way back here: close it (exactly once) and connect nothing.
        s.v.getTracks().forEach(t => t.stop());
        return result;
      }
      // From here to the end the graph is built synchronously, so a later stop() finds this.stream and closes it.
      this.stream = s.v;
      this.sr = ctx.sampleRate;
      this.src = ctx.createMediaStreamSource(this.stream);
      this.node = new AudioWorkletNode(ctx, 'pcm-capture');
      this.node.port.onmessage = e => this.onFrame(e.data as Float32Array);
      this.src.connect(this.node);
      // Keep the graph pulling without sending the mic to the speaker. Every node is stored as soon as it exists, so
      // release() can take down whatever was built even if a later step here throws.
      this.mute = ctx.createGain();
      this.mute.gain.value = 0;
      this.node.connect(this.mute);
      this.mute.connect(ctx.destination);
      return result;
    } catch (e) {
      const stoppedAlready = this.done;
      this.done = true;
      this.signalStopped();
      // Setup failed, possibly with the microphone already granted and the graph partly built (e.g. the worklet node
      // could not be created): close the microphone and take down what exists, so nothing stays open.
      this.release();
      if (stoppedAlready) return result;               // failed after the user had already stopped: just end the turn
      throw e;                                         // otherwise the caller still gets the original error
    }
  }

  /** Closes this capture's microphone and takes down every node it created (source → worklet → mute gain →
   *  destination). Safe to call more than once: each track is stopped once and each node disconnected once. */
  private release() {
    const stream = this.stream, src = this.src, node = this.node, mute = this.mute;
    this.stream = null; this.src = null; this.node = null; this.mute = null;
    stream?.getTracks().forEach(t => t.stop());
    try { node?.port.close(); } catch { /* already closed */ }
    try { src?.disconnect(); } catch { /* not connected */ }
    try { node?.disconnect(); } catch { /* not connected */ }
    try { mute?.disconnect(); } catch { /* not connected */ }
  }

  /** Waits for a setup step unless stop() comes first. On a stop it returns null at once and leaves the step to finish
   *  on its own: `late` receives a value that still arrives (to release it) and a late failure is swallowed. */
  private async untilStopped<T>(step: Promise<T>, late?: (v: T) => void): Promise<{ v: T } | null> {
    const won = await Promise.race([step.then(v => ({ v })), this.stopped.then(() => null)]);
    if (won && !this.done) return won;
    if (won) late?.(won.v);                            // arrived in the same moment as the stop
    else step.then(v => late?.(v), () => { /* failed after the stop: the turn has already ended */ });
    return null;
  }

  private onFrame(buf: Float32Array) {
    if (this.done) return;
    this.chunks.push(buf);
    this.samples += buf.length;
    let s = 0;
    for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
    const rms = Math.sqrt(s / buf.length);
    const nowMs = (this.samples / this.sr) * 1000;
    this.framesSeen++;
    // Noise floor: first ~250 ms, then slow tracking on non-speech frames.
    if (this.framesSeen <= 6) this.noiseFloor = Math.max(this.noiseFloor, rms);
    const thr = Math.max(0.012, this.noiseFloor * 3);
    const speaking = rms > thr;
    if (!speaking && this.framesSeen > 6) this.noiseFloor = this.noiseFloor * 0.95 + rms * 0.05;
    if (speaking) {
      if (this.speechStart === null) this.speechStart = nowMs;
      this.lastVoiced = nowMs;
    }
    this.opts.onLevel?.(rms, speaking);
    if (this.opts.vad && this.lastVoiced !== null && nowMs - this.lastVoiced >= this.opts.hangoverMs) this.finish('vad');
    else if (nowMs >= this.opts.maxMs) this.finish('max');
  }

  stop(reason: CaptureResult['stoppedBy'] = 'manual') { this.finish(reason); }

  private finish(reason: CaptureResult['stoppedBy']) {
    if (this.done) return;
    this.done = true;
    this.signalStopped();
    this.stopReason = reason;
    this.release();
    const pcm = concat(this.chunks);
    const durationMs = (pcm.length / this.sr) * 1000;
    this.final = {
      pcm, sampleRate: this.sr,
      speechStartMs: this.speechStart, speechEndMs: this.lastVoiced,
      endDetectMs: this.lastVoiced !== null ? durationMs - this.lastVoiced : null,
      stoppedBy: this.stopReason, durationMs,
    };
    this.resolve?.(this.final);
    this.chunks = [];
  }
}

export function concat(parts: Float32Array[]): Float32Array {
  const n = parts.reduce((a, p) => a + p.length, 0);
  const out = new Float32Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** Trim to the VAD speech region with some padding (keeps ASR input short). */
export function trimToSpeech(r: CaptureResult, padMs = 250): Float32Array {
  if (r.speechStartMs === null || r.speechEndMs === null) return r.pcm;
  const a = Math.max(0, Math.floor(((r.speechStartMs - padMs) / 1000) * r.sampleRate));
  const b = Math.min(r.pcm.length, Math.ceil(((r.speechEndMs + padMs) / 1000) * r.sampleRate));
  return r.pcm.slice(a, b);
}

export async function resample(pcm: Float32Array, from: number, to: number): Promise<Float32Array> {
  if (from === to || pcm.length === 0) return pcm;
  const len = Math.max(1, Math.round((pcm.length * to) / from));
  const ctx = new OfflineAudioContext(1, len, to);
  const buf = ctx.createBuffer(1, pcm.length, from);
  buf.copyToChannel(new Float32Array(pcm), 0);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(ctx.destination);
  src.start();
  const out = await ctx.startRendering();
  return out.getChannelData(0).slice();
}

export function encodeWav(pcm: Float32Array, sampleRate: number): ArrayBuffer {
  const out = new ArrayBuffer(44 + pcm.length * 2);
  const v = new DataView(out);
  const w = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + pcm.length * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) {
    const x = Math.max(-1, Math.min(1, pcm[i]));
    v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
  }
  return out;
}

export function rmsOf(pcm: Float32Array): number {
  let s = 0;
  for (let i = 0; i < pcm.length; i++) s += pcm[i] * pcm[i];
  return Math.sqrt(s / Math.max(1, pcm.length));
}

/** Every player that may still have audio scheduled; stopAllPlayback() silences them (the "stop interpreting" button). */
const activePlayers = new Set<StreamPlayer>();

/** Error thrown when playback is cut off by a stop request. */
export function playbackAborted(): Error {
  const e = new Error('재생 중단됨');
  e.name = 'AbortError';
  return e;
}

/** Streamed float32 PCM player with a jitter buffer.
 *  Playback starts once `prebufferSec` of audio is queued (or the stream ends). If the queue runs dry mid-sentence
 *  (generation slower than playback for a moment) that is counted as an underrun and the player re-buffers
 *  instead of playing tiny fragments back to back, which is what sounds "choppy".
 *  stop() cuts off everything scheduled, drops what is buffered and ignores later chunks, so a stopped take can never
 *  sound again (e.g. a late chunk after "stop interpreting", or in the next session). */
export class StreamPlayer {
  private next = 0;
  private sources: AudioBufferSourceNode[] = [];
  private pending: Float32Array[] = [];
  private pendingSec = 0;
  private started = false;
  private lastEnd: Promise<void> = Promise.resolve();
  private releaseLast: (() => void) | null = null;
  stopped = false;
  private ending = false;
  /** Scheduled pieces that have not finished yet. */
  private playing = 0;
  firstPlayAt: number | null = null;
  underruns = 0;
  gapSec = 0;

  constructor(private ctx: AudioContext, private sampleRate: number, private prebufferSec = 0.4) {
    activePlayers.add(this);
  }

  push(chunk: Float32Array) {
    if (this.stopped || !chunk.length) return;
    this.pending.push(new Float32Array(chunk));
    this.pendingSec += chunk.length / this.sampleRate;
    const queuedAhead = this.next - this.ctx.currentTime;
    if (this.started && queuedAhead <= 0.02) {
      // Ran dry: everything scheduled has already played.
      this.underruns++;
      this.started = false;
    }
    if (!this.started && this.pendingSec < this.prebufferSec) return;
    this.flush();
  }

  /** Call when the stream is complete: plays whatever is still buffered. If nothing is left to play (an empty stream,
   *  or the last piece finished before the end of the stream arrived), the player is released here, because no later
   *  'ended' event will come to do it. */
  end() {
    this.ending = true;
    this.flush();
    if (this.playing === 0) this.release();
  }

  private flush() {
    if (this.stopped || !this.pending.length) return;
    const n = this.pending.reduce((a, c) => a + c.length, 0);
    const pcm = new Float32Array(n);
    let o = 0;
    for (const c of this.pending) { pcm.set(c, o); o += c.length; }
    this.pending = [];
    this.pendingSec = 0;
    const buf = this.ctx.createBuffer(1, pcm.length, this.sampleRate);
    buf.copyToChannel(pcm, 0);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.ctx.destination);
    const now = this.ctx.currentTime;
    const at = Math.max(now + 0.03, this.next);
    if (this.next > 0 && at > this.next + 0.001) this.gapSec += at - this.next;
    src.start(at);
    if (this.firstPlayAt === null) this.firstPlayAt = performance.now() + (at - now) * 1000;
    this.next = at + buf.duration;
    this.started = true;
    this.sources.push(src);
    this.playing++;
    this.lastEnd = new Promise(r => {
      this.releaseLast = r;
      // leave the stop-all list only when the stream is complete and its last piece has played (an underrun mid-stream
      // must not drop a player that will get more audio)
      src.onended = () => { this.playing--; if (this.ending && this.playing === 0) this.release(); r(); };
    });
  }

  /** Resolves when everything pushed so far has played (or was stopped). */
  ended(): Promise<void> { return this.lastEnd; }

  /** Cuts off all scheduled audio, drops the buffer and refuses later chunks. */
  stop() {
    this.stopped = true;
    for (const s of this.sources) { try { s.stop(); } catch { /* not started */ } try { s.disconnect(); } catch { /* ok */ } }
    this.sources = [];
    this.pending = [];
    this.pendingSec = 0;
    this.release();
    this.releaseLast?.();   // do not rely on 'ended' events for sources that were scheduled in the future
  }

  /** Forget this player (it has finished or was stopped). */
  release() { activePlayers.delete(this); }
}

/** Silences every player that may still sound (the "stop interpreting" button). Returns how many were stopped. */
export function stopAllPlayback(): number {
  const all = [...activePlayers];
  for (const p of all) p.stop();
  return all.length;
}
export function activePlaybackCount(): number { return activePlayers.size; }

/** Plays one complete take. With `signal`: refuses to start when already aborted, and an abort during playback cuts
 *  it off at once; both reject with an AbortError. */
export async function playPcm(pcm: Float32Array, sampleRate: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw playbackAborted();
  const ctx = await audioContext();
  if (signal?.aborted) throw playbackAborted();
  const p = new StreamPlayer(ctx, sampleRate, 0);
  const onAbort = () => p.stop();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    p.push(pcm);
    p.end();
    await p.ended();
  } finally {
    signal?.removeEventListener('abort', onAbort);
    p.release();
  }
  if (signal?.aborted || p.stopped) throw playbackAborted();
}
