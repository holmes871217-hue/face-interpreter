/** Intelligibility check of a synthesized take with on-device speech recognition (WASM, so the GPU stays free for
 *  the TTS engine). Nothing leaves the device. Recognizers per language follow the container tests of 2026-11-27:
 *  Whisper base was right for ko/en; Moonshine base was right for ja/zh (Whisper writes zh in Traditional characters,
 *  Moonshine's Korean model failed). */
import type { Lang } from '../data/languages';
import { resample } from './audio';
import { ASR_CANDIDATES, loadAsr, runAsr, type LoadProgress } from './engines';
import { cer, type Heard } from './takeCheck';

export { cer };
export type { Heard };

const PICK: Record<Lang, string> = { ko: 'whisper-base', en: 'whisper-base', ja: 'moonshine-base', zh: 'moonshine-base' };
const ready = new Set<string>();

export async function ensureChecker(lang: Lang, onProgress?: (p: LoadProgress) => void): Promise<void> {
  const c = ASR_CANDIDATES.find(x => x.id === PICK[lang])!;
  const key = c.repoFor(lang);
  if (ready.has(key)) return;
  await loadAsr(c, lang, 'wasm', false, onProgress);
  ready.add(key);
}

/** Recognize a 44.1 kHz take and compare it with the text it should say. */
export async function checkTake(pcm44k: Float32Array, text: string, lang: Lang): Promise<Heard> {
  await ensureChecker(lang);
  const t0 = performance.now();
  const pcm16 = await resample(pcm44k, 44100, 16000);
  const c = ASR_CANDIDATES.find(x => x.id === PICK[lang])!;
  const r = await runAsr(c, lang, pcm16);
  return { text: r.text, cer: cer(text, r.text), ms: performance.now() - t0 };
}
