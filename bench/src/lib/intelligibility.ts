/** Intelligibility check of a synthesized take with on-device speech recognition (WASM, so the GPU stays free for
 *  the TTS engine). Nothing leaves the device. Recognizers per language follow the container tests of 2026-11-27:
 *  Whisper base was right for ko/en; Moonshine base was right for ja/zh (Whisper writes zh in Traditional characters,
 *  Moonshine's Korean model failed). */
import type { Lang } from '../data/languages';
import { resample } from './audio';
import { ASR_CANDIDATES, loadAsr, runAsr, type LoadProgress } from './engines';

const PICK: Record<Lang, string> = { ko: 'whisper-base', en: 'whisper-base', ja: 'moonshine-base', zh: 'moonshine-base' };
const ready = new Set<string>();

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

export async function ensureChecker(lang: Lang, onProgress?: (p: LoadProgress) => void): Promise<void> {
  const c = ASR_CANDIDATES.find(x => x.id === PICK[lang])!;
  const key = c.repoFor(lang);
  if (ready.has(key)) return;
  await loadAsr(c, lang, 'wasm', false, onProgress);
  ready.add(key);
}

export interface Heard { text: string; cer: number; ms: number }

/** Recognize a 44.1 kHz take and compare it with the text it should say. */
export async function checkTake(pcm44k: Float32Array, text: string, lang: Lang): Promise<Heard> {
  await ensureChecker(lang);
  const t0 = performance.now();
  const pcm16 = await resample(pcm44k, 44100, 16000);
  const c = ASR_CANDIDATES.find(x => x.id === PICK[lang])!;
  const r = await runAsr(c, lang, pcm16);
  return { text: r.text, cer: cer(text, r.text), ms: performance.now() - t0 };
}
