/** The skeleton of one interpreting turn on the 통합 통역 screen: listen → (recognise, translate, speak) → wrap up → idle.
 *  Kept apart from the panel so the stop behaviour can be tested with fake devices: whatever happens (normal end,
 *  "통역 중단" while the permission prompt is still open, a failure), the screen returns to 대기 and the steps after
 *  listening run only for a capture that was not stopped. */
import type { CaptureResult } from './audio';

export type Phase = 'idle' | 'listening' | 'asr' | 'mt' | 'tts' | 'speaking';

export interface TurnCapture {
  start(): Promise<Promise<CaptureResult>>;
}

export interface TurnSteps {
  /** The turn's stop signal ("통역 중단" aborts it after stopping the capture). */
  signal: AbortSignal;
  setPhase(p: Phase): void;
  /** Creates this turn's capture (the panel keeps it so "통역 중단" can stop it). */
  newCapture(): TurnCapture;
  /** Recognition, translation and playback. `stopped()` throws once the turn was stopped. */
  afterCapture(r: CaptureResult, stopped: () => void): Promise<void>;
  /** A failure or a stop (an Error whose message contains '중단'). */
  onError(e: unknown): void;
  /** Logging after the turn; runs on every path. */
  wrapUp?(): Promise<void>;
}

export async function runTurn(t: TurnSteps): Promise<void> {
  const stopped = () => { if (t.signal.aborted) throw new Error('중단됨'); };
  try {
    t.setPhase('listening');
    const r = await (await t.newCapture().start());
    if (r.stoppedBy === 'abort') throw new Error('중단됨');
    stopped();
    await t.afterCapture(r, stopped);
  } catch (e) {
    t.onError(e);
  }
  try {
    await t.wrapUp?.();
  } catch (e) {
    t.onError(e);
  }
  t.setPhase('idle');
}
