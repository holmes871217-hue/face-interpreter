/** Stable-mode decision logic, free of browser/engine dependencies so it can be regression-tested in Node with
 *  synthetic fixtures (`npm test`). The engine, recognizer and speaker are injected by `synthesizeVerified` (tts.ts).
 *
 *  Fail-closed rule (PR #4): a take is played only when it passed every check. When all bounded attempts fail,
 *  nothing is played and the caller gets `ok: false, played: false` plus an actionable message, so a broken take is
 *  never presented to the listener as a valid translation. */
import type { Lang } from '../data/languages';

/** Measurements of one generated take (a subset of TtsResult). */
export interface TakeStats {
  audioSec: number;
  rmsDb: number;
  nonFinite: number;
  capped: boolean;
}

/** Speaking rates measured on the Galaxy S22 Ultra with the default voices (chars per second, 2026-11-27). */
export const CHARS_PER_SEC: Record<Lang, number> = { ko: 5.5, ja: 7.5, en: 14, zh: 5.5 };

export function expectedSec(text: string, lang: Lang): number {
  return [...text.replace(/\s+/g, ' ')].length / CHARS_PER_SEC[lang];
}

/** Why a take is rejected, or null when it looks like a complete, audible reading of the text. */
export function takeProblem(r: TakeStats, text: string, lang: Lang): string | null {
  const exp = expectedSec(text, lang);
  if (r.nonFinite > 0) return '깨진 값';
  if (r.rmsDb < -40) return '무음';
  if (r.capped) return '늘어짐(상한 도달)';
  if (r.audioSec < Math.max(0.5, exp * 0.6 - 0.3)) return `잘림(${r.audioSec.toFixed(1)}s, 예상 ${exp.toFixed(1)}s)`;
  if (r.audioSec > exp * 1.8 + 1) return `늘어짐(${r.audioSec.toFixed(1)}s, 예상 ${exp.toFixed(1)}s)`;
  return null;
}

/** A take whose recognition misses more than this share of characters is treated as unintelligible. */
export const MAX_CER = 0.4;
/** Retry bounds: at least one try, never more than this many (each try costs seconds on the phone). */
export const MAX_ATTEMPTS_LIMIT = 6;
export const DEFAULT_ATTEMPTS = 4;

export function clampAttempts(n: number | undefined): number {
  if (n == null || !Number.isFinite(n)) return DEFAULT_ATTEMPTS;
  return Math.min(MAX_ATTEMPTS_LIMIT, Math.max(1, Math.floor(n)));
}

/** Character error rate (punctuation and spaces ignored, case-folded). */
export function cer(ref: string, hyp: string): number {
  const norm = (s: string) => s.toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
  const a = [...norm(ref)], b = [...norm(hyp)];
  if (!a.length) return b.length ? 1 : 0;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return Math.min(1, prev[b.length] / a.length);
}

export interface Heard { text: string; cer: number; ms: number }

export interface VerifyDeps<T extends TakeStats & { pcm?: Float32Array }> {
  /** Generate one take (never plays). `attempt` is 0-based. */
  synth(attempt: number): Promise<T>;
  /** Optional on-device recognition check. A throw counts as a failed check for that take (fail closed). */
  verify?: (pcm: Float32Array) => Promise<Heard>;
  /** Plays a passed take. Never called for a failed one. */
  play?: (pcm: Float32Array) => Promise<void>;
  now?: () => number;
}

export interface Attempt {
  n: number;               // 1-based
  problem: string | null;  // null = passed
  genMs: number;           // generation time of this take
  checkMs: number;         // recognition time of this take
  audioSec: number;
  rmsDb: number;
  cer?: number;            // recognition error rate, when checked
}

export interface VerifyOutcome<T> {
  ok: boolean;
  played: boolean;
  take: T | null;          // passed take (ok) or, for diagnostics only, the best failed take (never played)
  attempts: number;
  rejected: string[];
  trail: Attempt[];
  readyMs: number;         // request → passed take ready, or → giving up
  checkMs: number;
  heard?: string;
  heardCer?: number;
  failure?: string;        // actionable message when !ok
}

export const FAIL_MESSAGE = '합성 검사에 모두 실패해 소리를 재생하지 않았습니다. "다시 시도"를 누르거나 다른 목소리를 고르세요.';

export async function runVerified<T extends TakeStats & { pcm?: Float32Array }>(text: string, lang: Lang, deps: VerifyDeps<T>,
  maxAttempts?: number): Promise<VerifyOutcome<T>> {
  const now = deps.now ?? (() => performance.now());
  const max = clampAttempts(maxAttempts);
  const t0 = now();
  const rejected: string[] = [];
  const trail: Attempt[] = [];
  let checkMs = 0;
  let best: { r: T; heard?: Heard } | null = null;
  for (let i = 0; i < max; i++) {
    const g0 = now();
    const r = await deps.synth(i);
    const genMs = now() - g0;
    let prob = takeProblem(r, text, lang);
    let heard: Heard | undefined;
    let thisCheck = 0;
    if (!prob && deps.verify) {
      if (!r.pcm) prob = '검사할 소리 없음';
      else {
        try {
          heard = await deps.verify(r.pcm);
          thisCheck = heard.ms;
          if (!Number.isFinite(heard.cer) || heard.cer > MAX_CER) prob = `알아듣기 어려움(${Math.round((1 - (heard.cer || 1)) * 100)}%: "${heard.text.slice(0, 30)}")`;
        } catch (e) {
          prob = `내용 검사 오류(${e instanceof Error ? e.message.slice(0, 60) : String(e).slice(0, 60)})`;
        }
      }
    }
    checkMs += thisCheck;
    trail.push({ n: i + 1, problem: prob, genMs, checkMs: thisCheck, audioSec: r.audioSec, rmsDb: r.rmsDb, cer: heard?.cer });
    if (!prob) {
      const readyMs = now() - t0;
      let played = false;
      if (deps.play && r.pcm) { await deps.play(r.pcm); played = true; }
      return { ok: true, played, take: r, attempts: i + 1, rejected, trail, readyMs, checkMs, heard: heard?.text, heardCer: heard?.cer };
    }
    rejected.push(prob);
    if (!best || (heard && (!best.heard || heard.cer < best.heard.cer))) best = { r, heard };
  }
  // Fail closed: nothing is played.
  return { ok: false, played: false, take: best?.r ?? null, attempts: max, rejected, trail, readyMs: now() - t0, checkMs,
    heard: best?.heard?.text, heardCer: best?.heard?.cer, failure: FAIL_MESSAGE };
}

/** Per language+voice aggregate for comparing profiles (e.g. zh/en with Seoyeon vs Meilin/Savannah).
 *  Numbers only: no audio, no recognized text. */
export interface DiagLine { lang: string; voice: string; ok?: boolean; attempts?: number; readyMs?: number; heardCer?: number }
export interface DiagRow { lang: string; voice: string; runs: number; passed: number; tries: number; medianReadyMs: number | null; medianHeardPct: number | null }

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function profileSummary(lines: DiagLine[]): DiagRow[] {
  const groups = new Map<string, DiagLine[]>();
  for (const l of lines) {
    if (l.ok == null) continue;   // streaming runs have no verdict
    const k = `${l.lang}\u0000${l.voice}`;
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(l);
  }
  return [...groups.values()].map(g => ({
    lang: g[0].lang, voice: g[0].voice, runs: g.length, passed: g.filter(x => x.ok).length,
    tries: g.reduce((s, x) => s + (x.attempts ?? 0), 0),
    medianReadyMs: median(g.filter(x => x.readyMs != null).map(x => x.readyMs!)),
    medianHeardPct: median(g.filter(x => x.heardCer != null).map(x => Math.round((1 - x.heardCer!) * 100))),
  })).sort((a, b) => a.lang.localeCompare(b.lang) || a.voice.localeCompare(b.voice));
}
