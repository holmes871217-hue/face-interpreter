/** ZONOS3-Mini through its official in-browser engine (WebGPU, Web Worker). The engine serves its HTTP-shaped API
 *  in-process via `localFetch`: requests to /v2/* never touch the network. */
import { CODES, type Lang } from '../data/languages';
import { audioContext, concat, playbackAborted, playPcm, StreamPlayer } from './audio';
import { ZONOS_BASE } from './models';

interface EngineModule {
  engine: {
    init(progress: (p: { models: string[]; loaded: number; total: number; fetched: number }) => void, opts?: { base?: string; cache?: boolean }): Promise<void>;
    onFatal(cb: (m: string) => void): void;
    onEncoderProgress(cb: (p: { models: string[]; loaded: number; total: number; fetched: number }) => void): void;
    onStage?(cb: (s: string) => void): void;
    /** Patch 0002: diagnostic trace on (fresh) / off (returns the events). See src/lib/diag.ts. */
    diag?(on: boolean): Promise<EngineDiagEvent[]>;
  };
  localFetch(input: string, init?: RequestInit): Promise<Response>;
}

export const SAMPLE_RATE = 44100;
const SESSION = 'bench-' + Math.random().toString(16).slice(2, 10);
let mod: EngineModule | null = null;
let ready: Promise<{ ms: number }> | null = null;
let fatal: string | null = null;

export type EngineProgress = { models: string[]; loaded: number; total: number; fetched: number };

/** Engine start-up modes (query flags understood by the patched engine). Chosen in the TTS tab, kept per device.
 *  Galaxy S22 Ultra history: 'full' lost the GPU device after loading weights; 'q8' started but its audio was
 *  reported as broken. */
export const ENGINE_MODES = {
  tuned: { label: '기본 코덱(속도 시험 O) + 최소 예열', query: '?warm=min' },
  fixed: { label: '기본 코덱(시험 없이 고정) + 최소 예열', query: '?zacplan=gemm_h8_ks4,gemm_h8_r8_8x8&warm=min' },
  q8: { label: 'q8 코덱 + 최소 예열 (갤럭시에서 소리 깨짐 보고)', query: '?zacq8=1&warm=min' },
  full: { label: '엔진 원래 방식(전체 예열)', query: '' },
} as const;
export type EngineMode = keyof typeof ENGINE_MODES;

export function engineMode(): EngineMode {
  const q = new URLSearchParams(location.search).get('engine');
  if (q && q in ENGINE_MODES) return q as EngineMode;
  try { const v = localStorage.getItem('engineMode'); if (v && v in ENGINE_MODES) return v as EngineMode; } catch { /* ignore */ }
  return 'tuned';
}
export function setEngineMode(m: EngineMode) { try { localStorage.setItem('engineMode', m); } catch { /* ignore */ } }

export function loadTts(onProgress: (p: EngineProgress) => void, onEncoder?: (p: EngineProgress) => void,
  onStage?: (s: string) => void): Promise<{ ms: number }> {
  ready ??= (async () => {
    const t0 = performance.now();
    const url = new URL('./zonos3-engine/engine.js', document.baseURI).href;
    mod = (await import(/* @vite-ignore */ url)) as EngineModule;
    mod.engine.onFatal(m => { fatal = m; });
    if (onEncoder) mod.engine.onEncoderProgress(onEncoder);
    if (onStage) mod.engine.onStage?.(onStage);
    const base = ZONOS_BASE + ENGINE_MODES[engineMode()].query;
    await mod.engine.init(onProgress, { base, cache: true });
    return { ms: performance.now() - t0 };
  })().catch(e => { ready = null; throw e; });
  return ready;
}

export function ttsFatal() { return fatal; }

/** One diagnostic event from the patched engine (numbers only): a prefill's input hashes or a sampled frame's ids,
 *  top-2 logits per codebook, per-codebook logit sums and the LACI probe argmax. */
export type EngineDiagEvent =
  | { k: 'p'; slot: number; rows: number; ids: number; cond: number }
  | { k: 'f'; row: number; ids: number[]; top: number[]; sum: number[]; probe: number };

/** Turns the engine's diagnostic trace on (clearing it) or off (returning it). Only src/lib/diag.ts calls this. */
/** Mutual exclusion between the diagnostic trace and ordinary synthesis. The app tracks what it knows about the
 *  engine worker's trace:
 *  - 'off'     confirmed off (the worker answered a switch-off): ordinary synthesis may run;
 *  - 'on'      switched on: only the diagnostic's own requests may run;
 *  - 'unknown' a switch-off failed or timed out, or a failed switch-on could not be confirmed off: the worker may
 *              still be tracing, so NOTHING may run until a switch-off is confirmed (retried before each request) or
 *              the page (and with it the worker) is reloaded.
 *  While ordinary synthesis runs (synthActive > 0) the trace cannot be switched on. */
type TraceState = 'off' | 'on' | 'unknown';
let trace: TraceState = 'off';
let synthActive = 0;
/** Set synchronously when a diagnostic start is admitted and held until it has finished starting (or failed), so
 *  nothing else can start in the gaps while it waits for the worker (recovery confirmation, switch-on). */
let diagStarting = false;
/** How long the engine may take to acknowledge diag on/off (it answers after requests already queued in the worker). */
export const DIAG_ENGINE_TIMEOUT_MS = 60_000;
export const DIAG_RESET_NEEDED = '계산 비교 진단을 끄지 못해 엔진이 아직 기록 중일 수 있습니다. 페이지를 새로고침해 엔진을 다시 시작하세요.';

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, rej) => { t = setTimeout(() => rej(new Error(`${what}: 엔진 응답 없음(${ms / 1000}초)`)), ms); });
  return Promise.race([p, timeout]).finally(() => clearTimeout(t));
}

/** True while ordinary synthesis is blocked by the diagnostic (trace on, or not confirmed off). */
export function diagIsActive(): boolean { return trace !== 'off' || diagStarting; }
/** True when a switch-off could not be confirmed: retried automatically, otherwise reload the page. */
export function diagNeedsReset(): boolean { return trace === 'unknown'; }

/** Asks the worker to stop tracing and waits for its answer (the answer is the confirmation). */
async function confirmOff(eng: EngineModule['engine']): Promise<EngineDiagEvent[]> {
  try {
    const ev = await withTimeout(eng.diag!(false), DIAG_ENGINE_TIMEOUT_MS, '진단 끄기');
    trace = 'off';
    return ev;
  } catch (e) {
    trace = 'unknown';
    throw e;
  }
}

export async function engineDiag(on: boolean): Promise<EngineDiagEvent[]> {
  if (!mod) throw new Error('TTS engine not loaded');
  const eng = mod.engine;
  if (!eng.diag) throw new Error('이 엔진 빌드에는 진단 기능이 없습니다');
  if (!on) return confirmOff(eng);
  // Admission is checked and reserved in one synchronous step, before any await: a second start or an ordinary
  // synthesis arriving while this one waits for the worker is refused (no check-then-await gap).
  if (trace === 'on' || diagStarting) throw new Error('이미 계산 비교 진단이 진행 중입니다.');
  if (synthActive > 0) throw new Error('다른 합성이 진행 중이라 진단을 시작할 수 없습니다. 합성이 끝난 뒤 다시 시도하세요.');
  diagStarting = true;
  try {
    if (trace === 'unknown') {
      try { await confirmOff(eng); } catch { throw new Error(DIAG_RESET_NEEDED); }
    }
    trace = 'on';
    try {
      return await withTimeout(eng.diag(true), DIAG_ENGINE_TIMEOUT_MS, '진단 켜기');
    } catch (e) {
      // The worker may or may not be tracing now: confirm it is off before anything else may run.
      await confirmOff(eng).catch(() => {});   // on failure trace stays 'unknown'
      throw e;
    }
  } finally {
    diagStarting = false;
  }
}

/** Entry check of every synthesis: refuses while tracing; when the trace state is unknown, first tries to confirm
 *  the switch-off and refuses if the worker still does not answer. */
async function diagGate(diagCase: boolean | undefined): Promise<void> {
  if ((trace === 'on' || diagStarting) && !diagCase) throw new Error(DIAG_BUSY);
  if (trace === 'unknown') {
    if (!mod?.engine.diag) throw new Error(DIAG_RESET_NEEDED);
    try { await confirmOff(mod.engine); } catch { throw new Error(DIAG_RESET_NEEDED); }
    // a diagnostic cannot start while this request counts in synthActive, but check again after the wait anyway
    // (the cast: TypeScript does not see that the await may have changed `trace`)
    if (((trace as TraceState) === 'on' || diagStarting) && !diagCase) throw new Error(DIAG_BUSY);
  }
}

/** Tests only: install a fake engine module and clear the diagnostic/synthesis state. */
export function _setEngineModuleForTest(m: EngineModule | null): void { mod = m; trace = 'off'; synthActive = 0; diagStarting = false; }

async function api(path: string, init: RequestInit = {}): Promise<Response> {
  if (!mod) throw new Error('TTS engine not loaded');
  const headers = new Headers(init.headers);
  headers.set('x-tts-session-id', SESSION);
  if (init.body) headers.set('content-type', 'application/json');
  return mod.localFetch(path, { ...init, headers });
}

async function apiJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const r = await api(path, init);
  const body = await r.text();
  if (!r.ok) throw new Error(`${path} ${r.status}: ${body.slice(0, 300)}`);
  return JSON.parse(body) as T;
}

export interface DefaultVoice { id: string; label: string; language?: string; [k: string]: unknown }

export async function listVoices(): Promise<DefaultVoice[]> {
  const j = await apiJson<{ speakers: DefaultVoice[] }>('/v2/speakers');
  return j.speakers;
}

export async function capabilities(): Promise<Record<string, unknown>> {
  return apiJson('/v2/capabilities');
}

/** Build a float32 .npy (v1.0) from an embedding vector, as the API's speaker_embedding_base64 expects. */
export function npyBase64(vec: number[]): string {
  const header = `{'descr': '<f4', 'fortran_order': False, 'shape': (${vec.length},), }`;
  const pad = 64 - ((10 + header.length + 1) % 64);
  const h = header + ' '.repeat(pad % 64) + '\n';
  const buf = new Uint8Array(10 + h.length + vec.length * 4);
  buf.set([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59, 1, 0], 0);
  new DataView(buf.buffer).setUint16(8, h.length, true);
  for (let i = 0; i < h.length; i++) buf[10 + i] = h.charCodeAt(i);
  new Float32Array(buf.buffer, 10 + h.length, vec.length).set(vec);
  let s = '';
  for (let i = 0; i < buf.length; i++) s += String.fromCharCode(buf[i]);
  return btoa(s);
}

function b64(bytes: ArrayBuffer): string {
  const u = new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Enrol a voice: the clip goes to the in-process engine (speaker encoder, 43 MB), we keep only the 192-d embedding. */
export async function embedVoice(wav: ArrayBuffer, label: string): Promise<{ embedding: number[]; ms: number }> {
  const t0 = performance.now();
  const v = await apiJson<{ id: string }>('/v2/speakers', {
    method: 'POST',
    body: JSON.stringify({ speaker_audio_base64: b64(wav), speaker_audio_name: `${label}.wav`, label }),
  });
  const e = await apiJson<{ embedding: number[] }>(`/v2/speakers/${encodeURIComponent(v.id)}/embedding`);
  return { embedding: e.embedding, ms: performance.now() - t0 };
}

export type VoiceRef = { kind: 'default'; id: string } | { kind: 'auto' } | { kind: 'embedding'; embedding: number[] };

export interface TtsResult {
  ttfaMs: number;          // request → first PCM bytes from the engine
  firstPlayMs: number | null; // request → first audio scheduled on the speaker
  totalMs: number;         // request → last PCM bytes
  audioSec: number;
  rtf: number;             // totalMs / audio duration
  playbackEndMs: number | null;
  underruns: number;       // times playback ran dry mid-sentence (audible gaps)
  gapSec: number;          // total silence inserted by those gaps
  laci: boolean;           // alignment-guarded decoding was used
  capped: boolean;         // hit the length cap (runaway generation)
  rmsDb: number;           // loudness of the whole take (dBFS); speech is typically -30..-15, silence below -50
  peak: number;            // max |sample|
  nonFinite: number;       // NaN/Inf samples replaced by 0
  pcm?: Float32Array;      // whole take, when keepPcm
}

/** Default voice per language (ZONOS3-Mini ships no Japanese voice; a Korean female voice is used for ja). */
export const AUTO_VOICE: Record<Lang, string> = {
  ko: 'default_b7a257a5b1478493', // Seoyeon ko F
  ja: 'default_b7a257a5b1478493', // (no ja voice) Seoyeon ko F
  en: 'default_de4d191ca7574982', // Savannah en American F
  zh: 'default_eaee7325255d4783', // Meilin zh F
};

export const VOICE_NAME: Record<string, string> = {
  default_b7a257a5b1478493: 'Seoyeon', default_de4d191ca7574982: 'Savannah', default_eaee7325255d4783: 'Meilin', default_d8a9b688b64e638d: 'Haoran',
};

/** Upper bound on generated frames (15 Hz) from the text length, so a take that fails to stop cannot run for a minute. */
export function frameCap(text: string, lang: Lang): number {
  const charsPerSec = lang === 'en' ? 9 : 3.5;   // deliberately slow speaking rates: the cap must not cut real speech
  return Math.ceil(15 * (2 + text.length / charsPerSec));
}

export interface SynthOptions {
  play: boolean; seed?: number; signal?: AbortSignal; laci?: boolean; prebufferSec?: number; keepPcm?: boolean;
  /** Set only by src/lib/diag.ts: the one request allowed while the engine trace is on. */
  diagCase?: true;
}

const DIAG_BUSY = '계산 비교 진단 중에는 다른 합성을 할 수 없습니다. 진단이 끝난 뒤 다시 시도하세요.';

export async function synthesize(text: string, lang: Lang, voice: VoiceRef, opts: SynthOptions = { play: true }): Promise<TtsResult> {
  // While the diagnostic trace is on, nothing but its fixed examples may be synthesized (no real conversation in a trace).
  if ((trace === 'on' || diagStarting) && !opts.diagCase) throw new Error(DIAG_BUSY);
  synthActive++;   // counted before the gate's await, so the trace cannot be switched on meanwhile
  try {
    await diagGate(opts.diagCase);
    return await synthesizeOnce(text, lang, voice, opts);
  } finally { synthActive--; }
}

async function synthesizeOnce(text: string, lang: Lang, voice: VoiceRef, opts: SynthOptions): Promise<TtsResult> {
  const cap = frameCap(text, lang);
  const body: Record<string, unknown> = {
    text, language: CODES.zonos[lang], stream: true, format: 'pcm', seed: opts.seed ?? 1234,
    speaker_mode: 'embedding',   // embedding mode needs only the 43 MB speaker encoder, not the 2.6 GB reference encoder
    max_tokens: cap,
  };
  // LACI: the engine tracks the reading position and rolls back skipped text, hallucinated audio and early stops.
  let laci = opts.laci ?? true;
  if (laci) body.laci = true;
  if (voice.kind === 'default') body.speaker_embedding_id = voice.id;
  else if (voice.kind === 'auto') body.speaker_embedding_id = AUTO_VOICE[lang];
  else { body.speaker_embedding_base64 = npyBase64(voice.embedding); body.speaker_embedding_name = 'profile.npy'; }

  if (opts.signal?.aborted) throw playbackAborted();
  const ctx = opts.play ? await audioContext() : null;
  if (opts.signal?.aborted) throw playbackAborted();
  const player = ctx ? new StreamPlayer(ctx, SAMPLE_RATE, opts.prebufferSec ?? 0.4) : null;
  // "Stop interpreting" (abort) cuts off what is already playing, not only the generation.
  const onAbort = () => player?.stop();
  opts.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    return await streamTake(body, cap, laci, player, opts);
  } catch (e) {
    player?.stop();
    throw e;
  } finally {
    opts.signal?.removeEventListener('abort', onAbort);
  }
}

/** Requests one take from the engine, streams it into `player` (if any) and measures it. */
async function streamTake(body: Record<string, unknown>, cap: number, laci: boolean, player: StreamPlayer | null,
    opts: SynthOptions): Promise<TtsResult> {
  const t0 = performance.now();
  let r = await api('/v2/generate', { method: 'POST', body: JSON.stringify(body), signal: opts.signal });
  if (r.status === 400 && laci) {
    // Engine without LACI heads for this language: fall back to plain decoding and say so in the result.
    const msg = await r.text();
    if (!/laci/i.test(msg)) throw new Error(`/v2/generate 400: ${msg.slice(0, 300)}`);
    laci = false;
    delete body.laci;
    r = await api('/v2/generate', { method: 'POST', body: JSON.stringify(body), signal: opts.signal });
  }
  if (!r.ok || !r.body) throw new Error(`/v2/generate ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const reader = r.body.getReader();
  let ttfa = -1;
  let carry = new Uint8Array(0);
  let samples = 0;
  let sumSq = 0, peak = 0, nonFinite = 0;
  const kept: Float32Array[] = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (!value?.length) continue;
    if (ttfa < 0) ttfa = performance.now() - t0;
    const joined = new Uint8Array(carry.length + value.length);
    joined.set(carry); joined.set(value, carry.length);
    const usable = joined.length - (joined.length % 4);
    const f = new Float32Array(joined.slice(0, usable).buffer);
    carry = joined.slice(usable);
    samples += f.length;
    for (let i = 0; i < f.length; i++) {
      const x = f[i];
      // A broken GPU computation can yield NaN/Inf samples, which the speaker plays as silence or clicks.
      if (!Number.isFinite(x)) { nonFinite++; f[i] = 0; continue; }
      sumSq += x * x; const a = Math.abs(x); if (a > peak) peak = a;
    }
    if (opts.keepPcm) kept.push(f);
    player?.push(f);
  }
  player?.end();
  const totalMs = performance.now() - t0;
  const audioSec = samples / SAMPLE_RATE;
  let playbackEndMs: number | null = null;
  if (player) {
    await player.ended();
    if (player.stopped || opts.signal?.aborted) throw playbackAborted();
    playbackEndMs = performance.now() - t0;
  }
  return {
    ttfaMs: ttfa, firstPlayMs: player?.firstPlayAt ? player.firstPlayAt - t0 : null,
    totalMs, audioSec, rtf: audioSec > 0 ? totalMs / 1000 / audioSec : NaN, playbackEndMs,
    underruns: player?.underruns ?? 0, gapSec: player?.gapSec ?? 0, laci, capped: audioSec * 15 >= cap - 2,
    rmsDb: samples ? 10 * Math.log10(sumSq / samples + 1e-12) : -120, peak, nonFinite,
    pcm: opts.keepPcm ? concat(kept) : undefined,
  };
}

/** Speaking rates measured on the Galaxy S22 Ultra with the default voices (chars per second, 2026-11-27). */
const CHARS_PER_SEC: Record<Lang, number> = { ko: 5.5, ja: 7.5, en: 14, zh: 5.5 };

export function expectedSec(text: string, lang: Lang): number {
  return [...text.replace(/\s+/g, ' ')].length / CHARS_PER_SEC[lang];
}

/** Why a take is rejected, or null when it looks like a complete, audible reading of the text. */
export function takeProblem(r: TtsResult, text: string, lang: Lang): string | null {
  const exp = expectedSec(text, lang);
  if (r.nonFinite > 0) return '깨진 값';
  if (r.rmsDb < -40) return '무음';
  if (r.capped) return '늘어짐(상한 도달)';
  if (r.audioSec < Math.max(0.5, exp * 0.6 - 0.3)) return `잘림(${r.audioSec.toFixed(1)}s, 예상 ${exp.toFixed(1)}s)`;
  if (r.audioSec > exp * 1.8 + 1) return `늘어짐(${r.audioSec.toFixed(1)}s, 예상 ${exp.toFixed(1)}s)`;
  return null;
}

export interface VerifiedResult extends TtsResult {
  attempts: number;
  rejected: string[];       // why earlier takes were thrown away
  ok: boolean;              // false when every attempt failed (the last take is played anyway)
  readyMs: number;          // request → verified take ready to play (all attempts)
  heard?: string;           // what on-device speech recognition understood in the played take
  heardCer?: number;        // its character error rate against the text (0 = every character right)
  checkMs?: number;         // time spent on recognition checks
}

export type Verifier = (pcm: Float32Array) => Promise<{ text: string; cer: number; ms: number }>;
/** A take whose recognition misses more than this share of characters is treated as unintelligible. */
export const MAX_CER = 0.4;

/**
 * "Stable mode": generate the whole take without playing it, check length/loudness, retry with a new seed when
 * it is truncated, runaway or silent, then play the first good take. Costs latency (no streaming) but the
 * listener never hears a broken take. Workaround for unstable generation on some phone GPUs.
 */
type VerifiedOptions = { laci?: boolean; maxAttempts?: number; seed?: number; signal?: AbortSignal; play?: boolean; verify?: Verifier;
  /** Called right before the chosen take starts playing (after generation and checks), e.g. to show "playing". */
  onPlayStart?: () => void };

/** Counts as ordinary synthesis for its whole run (attempts and the checks between them), so the diagnostic cannot
 *  switch its trace on between two attempts. */
export async function synthesizeVerified(text: string, lang: Lang, voice: VoiceRef, opts: VerifiedOptions = {}): Promise<VerifiedResult> {
  if (trace === 'on' || diagStarting) throw new Error(DIAG_BUSY);
  synthActive++;
  try {
    await diagGate(false);
    return await synthesizeVerifiedOnce(text, lang, voice, opts);
  } finally { synthActive--; }
}

async function synthesizeVerifiedOnce(text: string, lang: Lang, voice: VoiceRef, opts: VerifiedOptions): Promise<VerifiedResult> {
  // Unlock audio now, while we are still inside the tap that started this: Android Chrome only lets audio start
  // from a user gesture, and the take is played seconds later, after generation and checks.
  if (opts.play !== false) await audioContext();
  const t0 = performance.now();
  const rejected: string[] = [];
  const max = opts.maxAttempts ?? 4;
  let last: TtsResult | null = null;
  // Best take so far when every attempt fails: the one recognition understood best.
  let best: { r: TtsResult; heard?: { text: string; cer: number } } | null = null;
  let checkMs = 0;
  for (let i = 0; i < max; i++) {
    const r = await synthesize(text, lang, voice, { play: false, keepPcm: true, laci: opts.laci, seed: (opts.seed ?? 1234) + i * 7919, signal: opts.signal });
    last = r;
    let prob = takeProblem(r, text, lang);
    let heard: { text: string; cer: number } | undefined;
    if (!prob && opts.verify && r.pcm) {
      const h = await opts.verify(r.pcm);
      checkMs += h.ms;
      heard = { text: h.text, cer: h.cer };
      if (h.cer > MAX_CER) prob = `알아듣기 어려움(${Math.round((1 - h.cer) * 100)}%: "${h.text.slice(0, 30)}")`;
    }
    if (!prob) {
      const readyMs = performance.now() - t0;
      if (opts.play !== false && r.pcm) { if (!opts.signal?.aborted) opts.onPlayStart?.(); await playPcm(r.pcm, SAMPLE_RATE, opts.signal); }
      return { ...r, attempts: i + 1, rejected, ok: true, readyMs, firstPlayMs: readyMs, playbackEndMs: performance.now() - t0, pcm: undefined,
        heard: heard?.text, heardCer: heard?.cer, checkMs };
    }
    rejected.push(prob);
    if (heard && (!best?.heard || heard.cer < best.heard.cer)) best = { r, heard };
  }
  const pick = best ?? { r: last! };
  const readyMs = performance.now() - t0;
  if (opts.play !== false && pick.r.pcm) { if (!opts.signal?.aborted) opts.onPlayStart?.(); await playPcm(pick.r.pcm, SAMPLE_RATE, opts.signal); }
  return { ...pick.r, attempts: max, rejected, ok: false, readyMs, firstPlayMs: readyMs, playbackEndMs: performance.now() - t0, pcm: undefined,
    heard: pick.heard?.text, heardCer: pick.heard?.cer, checkMs };
}
