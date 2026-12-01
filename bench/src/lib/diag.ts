/** Diagnostic: where does the phone's computation first part from the dev-server reference?
 *
 *  Only fixed synthetic examples run here: a sentence built into the app (SENTENCES[4]), a built-in default voice and a
 *  fixed seed. No microphone, no user text, no registered voice profile can enter this path (callers pass a case id).
 *  The engine's trace holds numbers only (hashes, sampled ids, top-2 logits); it is compared inside the device and only
 *  a short summary (stage number, settings) is shown and copied into the report. */
import type { Lang } from '../data/languages';
import { SENTENCES } from '../data/sentences';
import { AUTO_VOICE, engineDiag, synthesize, type EngineDiagEvent } from './tts';

export interface DiagCase { id: string; lang: Lang; voice: string; voiceName: string; seed: number }
export const DIAG_CASES: readonly DiagCase[] = [
  { id: 'en-savannah', lang: 'en', voice: AUTO_VOICE.en, voiceName: 'Savannah', seed: 1234 },   // fails on the Galaxy
  { id: 'zh-meilin', lang: 'zh', voice: AUTO_VOICE.zh, voiceName: 'Meilin', seed: 1234 },       // unstable on the Galaxy
  { id: 'ko-seoyeon', lang: 'ko', voice: AUTO_VOICE.ko, voiceName: 'Seoyeon', seed: 1234 },     // control: matched before
];
export const DIAG_LACI = true;

export interface DiagTrace { caseId: string; events: EngineDiagEvent[]; audioSec: number; laci: boolean; pcm?: Float32Array }

/** Runs one fixed case with the engine trace on. The trace is always switched off again, even on failure.
 *  `test` is for the dev-server checks only (keep the PCM to compare, or a different seed to force a difference);
 *  the app never passes it. */
export async function runDiagCase(caseId: string, test?: { keepPcm?: boolean; seed?: number }): Promise<DiagTrace> {
  const c = DIAG_CASES.find(x => x.id === caseId);
  if (!c) throw new Error(`unknown diagnostic case ${caseId}`);
  await engineDiag(true);   // refuses while other synthesis runs; never leaves the lock set when it fails
  let off = false;
  try {
    const r = await synthesize(SENTENCES[4][c.lang], c.lang, { kind: 'default', id: c.voice },
      { play: false, seed: test?.seed ?? c.seed, laci: DIAG_LACI, keepPcm: test?.keepPcm, diagCase: true });
    const events = await engineDiag(false);
    off = true;
    return { caseId, events, audioSec: r.audioSec, laci: r.laci, pcm: r.pcm };
  } finally {
    if (!off) await engineDiag(false).catch(() => {});
  }
}

/** Reference file shape (bench/public/diag/refs.json), produced on the dev server by buildReference(). */
export interface DiagRefs { made: string; engine: string; where: string; cases: Record<string, { events: EngineDiagEvent[]; audioSec: number }> }

/** 6 significant digits keep the file small; comparisons allow for that rounding (LOGIT_TOL). */
const r6 = (x: number) => (Number.isFinite(x) ? Number(x.toPrecision(6)) : x);
export function compactTrace(events: EngineDiagEvent[]): EngineDiagEvent[] {
  return events.map(e => e.k === 'f' ? { ...e, top: e.top.map((v, i) => (i % 2 ? r6(v) : v)), sum: e.sum.map(r6) } : e);
}

export async function buildReference(where: string, engine: string): Promise<DiagRefs> {
  const cases: DiagRefs['cases'] = {};
  for (const c of DIAG_CASES) {
    const t = await runDiagCase(c.id);
    cases[c.id] = { events: compactTrace(t.events), audioSec: t.audioSec };
  }
  return { made: new Date().toISOString(), engine, where, cases };
}

export async function loadReference(): Promise<DiagRefs> {
  const r = await fetch(new URL('./diag/refs.json', document.baseURI).href, { cache: 'no-cache' });
  if (!r.ok) throw new Error(`기준값 파일을 못 읽음 (${r.status})`);
  return r.json() as Promise<DiagRefs>;
}

/** Logit values differing by more than this count as "drift" (references are rounded to 6 significant digits). */
export const LOGIT_TOL = 0.01;

export interface DiagCompare {
  same: boolean;
  /** 1-based stage (event) number where the two traces first part, or null when they never do. */
  stage: number | null;
  total: number;
  /** What differed first: input rows of a prefill, the sampled ids, the LACI position, or the trace length. */
  kind: 'prefill' | 'ids' | 'probe' | 'shape' | 'length' | null;
  frame: number | null;   // stream row of the differing frame
  codebook: number | null;
  /** top1 - top2 logit margin at that codebook in A and in B (how close the decision was). */
  marginA: number | null;
  marginB: number | null;
  /** First stage whose top logits differ by more than LOGIT_TOL, and the largest such difference before `stage`. */
  driftStage: number | null;
  maxDrift: number;
}

/** First index where two number lists differ, looking past the end of the shorter one (a missing value differs);
 *  -1 when they are equal in length and content. */
function firstDiff(x: readonly number[], y: readonly number[]): number {
  const n = Math.max(x.length, y.length);
  for (let j = 0; j < n; j++) if (j >= x.length || j >= y.length || x[j] !== y[j]) return j;
  return -1;
}

/** Compares two traces event by event (A = reference or first run, B = this run). Every comparison is symmetric:
 *  swapping A and B finds the same stage and kind. */
export function compareTraces(a: EngineDiagEvent[], b: EngineDiagEvent[]): DiagCompare {
  const out: DiagCompare = { same: true, stage: null, total: Math.max(a.length, b.length), kind: null, frame: null,
    codebook: null, marginA: null, marginB: null, driftStage: null, maxDrift: 0 };
  const stop = (i: number, kind: DiagCompare['kind']) => { out.same = false; out.stage = i + 1; out.kind = kind; return out; };
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a[i], y = b[i];
    if (x.k !== y.k) return stop(i, 'length');
    if (x.k === 'p' && y.k === 'p') {
      if (x.slot !== y.slot || x.rows !== y.rows || x.ids !== y.ids || x.cond !== y.cond) return stop(i, 'prefill');
      continue;
    }
    if (x.k !== 'f' || y.k !== 'f') continue;
    // a frame summary with a different number of values (codebooks) is a different trace, whichever side is longer
    if (x.top.length !== y.top.length || x.sum.length !== y.sum.length) { out.frame = x.row; return stop(i, 'shape'); }
    let drift = 0;
    for (let j = 1; j < x.top.length; j += 2) {
      // the same candidate in both traces: how far its score moved (a swapped ranking shows up in ids or later drift)
      if (x.top[j - 1] === y.top[j - 1] && Number.isFinite(x.top[j]) && Number.isFinite(y.top[j])) drift = Math.max(drift, Math.abs(x.top[j] - y.top[j]));
    }
    if (drift > LOGIT_TOL && out.driftStage === null) out.driftStage = i + 1;
    const cb = firstDiff(x.ids, y.ids);
    if (x.row !== y.row || cb >= 0) {
      out.frame = x.row;
      if (cb >= 0) out.codebook = cb;
      if (cb >= 0 && cb * 4 + 3 < x.top.length) {
        out.codebook = cb;
        out.marginA = x.top[cb * 4 + 1] - x.top[cb * 4 + 3];
        out.marginB = y.top[cb * 4 + 1] - y.top[cb * 4 + 3];
      }
      out.maxDrift = Math.max(out.maxDrift, drift);
      return stop(i, 'ids');
    }
    if (x.probe !== y.probe) { out.frame = x.row; return stop(i, 'probe'); }
    out.maxDrift = Math.max(out.maxDrift, drift);
  }
  if (a.length !== b.length) return stop(n, 'length');
  return out;
}

const KIND: Record<NonNullable<DiagCompare['kind']>, string> = {
  prefill: '입력 행(프롬프트·조건) 다름', ids: '뽑은 소리 단위 다름', probe: '읽는 위치(LACI) 다름',
  shape: '기록 모양(값 개수) 다름', length: '길이 다름',
};
/** One short line for the screen and the copied report: stage number and numbers only, no content. */
export function describe(c: DiagCompare): string {
  const drift = `점수차 최대 ${c.maxDrift.toFixed(3)}${c.driftStage ? `(처음 ${c.driftStage}단계)` : ''}`;
  if (c.same) return `일치 (${c.total}단계 모두 같음, ${drift})`;
  const where = c.frame !== null ? ` · 프레임 ${c.frame}${c.codebook !== null ? ` 코드북 ${c.codebook}` : ''}` : '';
  const margin = c.marginA !== null && c.marginB !== null ? ` · 1·2등 차이 ${c.marginA.toFixed(2)}/${c.marginB.toFixed(2)}` : '';
  return `${c.stage}/${c.total}단계에서 ${KIND[c.kind!]}${where}${margin} · 그 전 ${drift}`;
}
