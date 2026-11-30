/**
 * Stable-mode take selection, kept free of browser/engine imports so it can be unit-tested in Node with synthetic
 * takes (`npm test`). `tts.ts` wires it to the real ZONOS engine and the speaker.
 *
 * Fail-closed: a take is played only if it passes every check (finite samples, loudness, length, and the optional
 * on-device intelligibility check). If every attempt fails, nothing is played and the result says so; the caller
 * keeps showing the translation text and offers a retry. There is no fallback to any remote service.
 */
import type { Lang } from '../data/languages';

/** The measurements of one generated take that the checks look at. */
export interface TakeStats {
  audioSec: number;
  rmsDb: number;        // loudness of the whole take (dBFS)
  capped: boolean;      // hit the engine's length cap (runaway generation)
  nonFinite: number;    // NaN/Inf samples
  pcm?: Float32Array;
}

/** Speaking rates measured on the Galaxy S22 Ultra with the default voices (chars per second, 2026-11-27). */
const CHARS_PER_SEC: Record<Lang, number> = { ko: 5.5, ja: 7.5, en: 14, zh: 5.5 };

export function expectedSec(text: string, lang: Lang): number {
  return [...text.replace(/\s+/g, ' ')].length / CHARS_PER_SEC[lang];
}

/** Why a take is rejected, or null when it looks like a complete, audible reading of the text. */
export function takeProblem(r: TakeStats, text: string, lang: Lang): string | null {
  const exp = expectedSec(text, lang);
  if (r.nonFinite > 0) return '깨진 값';
  if (!(r.rmsDb >= -40)) return '무음';   // also rejects NaN loudness
  if (r.capped) return '늘어짐(상한 도달)';
  if (!(r.audioSec >= Math.max(0.5, exp * 0.6 - 0.3))) return `잘림(${r.audioSec.toFixed(1)}s, 예상 ${exp.toFixed(1)}s)`;
  if (r.audioSec > exp * 1.8 + 1) return `늘어짐(${r.audioSec.toFixed(1)}s, 예상 ${exp.toFixed(1)}s)`;
  return null;
}

/** A take whose recognition misses more than this share of characters is treated as unintelligible. */
export const MAX_CER = 0.4;
/** Retry bounds: every request makes at least 1 and at most MAX_ATTEMPTS_LIMIT generations. */
export const DEFAULT_ATTEMPTS = 4;
export const MAX_ATTEMPTS_LIMIT = 8;
export const SEED_STEP = 7919;

export function clampAttempts(n: number | undefined): number {
  if (n == null || !Number.isFinite(n)) return DEFAULT_ATTEMPTS;
  return Math.min(MAX_ATTEMPTS_LIMIT, Math.max(1, Math.floor(n)));
}

export type Verifier = (pcm: Float32Array) => Promise<{ text: string; cer: number; ms: number }>;

export interface SelectDeps<T extends TakeStats> {
  /** Generate one complete take (not played). */
  generate: (seed: number, signal?: AbortSignal) => Promise<T>;
  /** Play a take that passed every check. Never called for a failed take. */
  play?: (pcm: Float32Array) => Promise<void>;
  verify?: Verifier;
  now?: () => number;
}

export interface SelectOptions { maxAttempts?: number; seed?: number; signal?: AbortSignal }

export interface Selection<T extends TakeStats> {
  /** The take that passed (played when `play` was given), or null when every attempt failed. */
  take: T | null;
  ok: boolean;
  played: boolean;
  attempts: number;
  rejected: string[];      // why each discarded take was thrown away, in order
  readyMs: number;         // request → passing take ready (or → giving up)
  playEndMs: number | null;
  heard?: string;          // what recognition understood in the chosen take
  heardCer?: number;
  checkMs: number;
  /** Diagnostics only (never played): the failed take recognition understood best, when every attempt failed. */
  bestFailed?: { audioSec: number; rmsDb: number; heard?: string; heardCer?: number };
}

export class CancelledError extends Error {
  constructor() { super('중단됨'); this.name = 'AbortError'; }
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw new CancelledError();
}

/**
 * Generate up to `maxAttempts` takes with different seeds and return the first that passes every check.
 * Fail-closed: if none passes, nothing is played (`ok: false, played: false, take: null`).
 * Cancellation (`signal`) stops further attempts and playback and rejects with an AbortError.
 */
export async function selectTake<T extends TakeStats>(text: string, lang: Lang, deps: SelectDeps<T>, opts: SelectOptions = {}): Promise<Selection<T>> {
  const now = deps.now ?? (() => performance.now());
  const t0 = now();
  const max = clampAttempts(opts.maxAttempts);
  const seed0 = opts.seed ?? 1234;
  const rejected: string[] = [];
  let checkMs = 0;
  let bestFailed: Selection<T>['bestFailed'];
  for (let i = 0; i < max; i++) {
    throwIfAborted(opts.signal);
    const r = await deps.generate(seed0 + i * SEED_STEP, opts.signal);
    throwIfAborted(opts.signal);
    let prob = takeProblem(r, text, lang);
    let heard: { text: string; cer: number } | undefined;
    if (!prob && deps.verify) {
      if (!r.pcm) prob = '내용 검사 불가(음성 없음)';
      else {
        const h = await deps.verify(r.pcm);
        throwIfAborted(opts.signal);
        checkMs += h.ms;
        heard = { text: h.text, cer: h.cer };
        if (!(h.cer <= MAX_CER)) prob = `알아듣기 어려움(${Math.round((1 - h.cer) * 100)}%: "${h.text.slice(0, 30)}")`;
      }
    }
    if (!prob) {
      const readyMs = now() - t0;
      let played = false;
      if (deps.play && r.pcm) { throwIfAborted(opts.signal); await deps.play(r.pcm); played = true; }
      return { take: r, ok: true, played, attempts: i + 1, rejected, readyMs, playEndMs: played ? now() - t0 : null,
        heard: heard?.text, heardCer: heard?.cer, checkMs };
    }
    rejected.push(prob);
    if (heard && (bestFailed?.heardCer == null || heard.cer < bestFailed.heardCer)) {
      bestFailed = { audioSec: r.audioSec, rmsDb: r.rmsDb, heard: heard.text, heardCer: heard.cer };
    }
  }
  return { take: null, ok: false, played: false, attempts: max, rejected, readyMs: now() - t0, playEndMs: null, checkMs, bestFailed };
}

/** Status line for a stable-mode result in the interpretation tab; a failed take is never described as played. */
export function ttsStatus(tr: { ok: boolean; attempts: number; rejected: string[] }): string {
  return tr.ok ? `재생 완료${tr.attempts > 1 ? ` (${tr.attempts}번째 합성 사용)` : ''}`
    : `음성 합성 실패 — 재생 안 함 (${tr.attempts}번 시도: ${tr.rejected.join(', ')}). 번역문은 위에 그대로 있습니다. '음성 다시 시도'를 누르세요.`;
}
