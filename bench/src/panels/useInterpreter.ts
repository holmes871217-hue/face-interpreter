/** One interpreting session (A ↔ B turns). App holds a single instance and passes it to both the 통합 통역 test screen
 *  and the 마주보기 screen, so a turn started on one is visible (and stoppable) on the other.
 *  Moved out of PipelinePanel unchanged: recognition → translation → stable-mode synthesis/playback, latency
 *  measurements, "통역 중단" (stops the microphone, the running turn and any playback). */
import { useRef, useState } from 'react';
import type { Lang } from '../data/languages';
import { MicCapture, resample, stopAllPlayback, trimToSpeech } from '../lib/audio';
import { ASR_CANDIDATES, MT_CANDIDATES, runAsr, translate } from '../lib/engines';
import { currentSeq, entriesSince } from '../lib/net';
import { synthesizeVerified } from '../lib/tts';
import { textFreeRecord } from '../lib/f2f';
import { runTurn, type Phase } from '../lib/turn';
import { record, useStore } from '../store';
import { useVoiceProfiles, voiceRefOf } from './TtsPanel';

export type Side = 'A' | 'B';
export interface Turn {
  id: number; side: Side; src: Lang; tgt: Lang; source: string; translation: string; voice: string;
  t: { endDetect: number | null; prep: number; asr: number; mt: number; ttfa: number; firstPlay: number | null; toFirstAudio: number | null; toPlaybackEnd: number | null };
  net: number; status: string;
}

/** Message used when recognition found no words; the 마주보기 screen asks that speaker to try again. */
export const NO_SPEECH = '인식된 말이 없습니다';

export function useInterpreter() {
  const { langA, langB, asrId, mtId, mtPivot, mtNoRepeat, asrLoaded, mtLoaded, ttsLoaded, hangoverMs } = useStore(s => s);
  const { list: profiles } = useVoiceProfiles();
  const [voiceAB, setVoiceAB] = useState('auto');
  const [voiceBA, setVoiceBA] = useState('auto');
  const [phase, setPhase] = useState<Phase>('idle');
  const [side, setSide] = useState<Side | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [currentId, setCurrentId] = useState<number | null>(null);
  const [retrySide, setRetrySide] = useState<Side | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [level, setLevel] = useState(0);
  const cap = useRef<MicCapture | null>(null);
  const abort = useRef<AbortController | null>(null);
  const wake = useRef<WakeLockSentinel | null>(null);
  const nextId = useRef(1);
  const upsert = (r: Turn) => setTurns(x => x.some(y => y.id === r.id) ? x.map(y => y.id === r.id ? { ...r, t: { ...r.t } } : y) : [{ ...r, t: { ...r.t } }, ...x]);

  const asr = ASR_CANDIDATES.find(c => c.id === asrId)!;
  const mt = MT_CANDIDATES.find(c => c.id === mtId)!;
  const asrReady = asr.kind === 'whisper' ? (asrLoaded[asrId]?.length ?? 0) > 0 : [langA, langB].every(l => asrLoaded[asrId]?.includes(l));
  const mtReady = mtLoaded.includes(mtId);
  const ready = asrReady && mtReady && ttsLoaded;
  const voiceOptions = [
    ...profiles.map(p => ({ v: p.id, l: `${p.role === 'owner' ? '👤' : '🤝'} ${p.name}` })),
    { v: 'auto', l: '자동: 언어별 기본 음성' },
  ];

  const keepAwake = async () => {
    try { if ('wakeLock' in navigator && !wake.current) wake.current = await navigator.wakeLock.request('screen'); } catch { /* denied */ }
  };

  /** Starts a turn for side `s`. `saveText: false` (the 마주보기 screen, real conversations) keeps the recognised text and
   *  the translation out of the saved measurement record, so the 결과 export carries timings only (AGENTS.md 5장). */
  const turn = async (s: Side, opts: { saveText?: boolean } = {}) => {
    if (phase !== 'idle') return;
    const saveText = opts.saveText !== false;
    setErr(null); setSide(s); setRetrySide(null); void keepAwake();
    const src = s === 'A' ? langA : langB, tgt = s === 'A' ? langB : langA;
    const vsel = s === 'A' ? voiceAB : voiceBA;
    const ref = voiceRefOf(vsel, profiles) ?? { kind: 'auto' as const };
    const seq = currentSeq();
    const t: Turn['t'] = { endDetect: null, prep: 0, asr: 0, mt: 0, ttfa: 0, firstPlay: null, toFirstAudio: null, toPlaybackEnd: null };
    const row: Turn = { id: nextId.current++, side: s, src, tgt, source: '', translation: '', voice: ref.kind, t, net: 0, status: '' };
    setCurrentId(row.id);
    // One signal for the whole turn: "통역 중단" during listening, recognition, translation, synthesis or playback
    // cancels the rest of the turn, so this turn's voice can never start (or keep playing) afterwards.
    const ac = new AbortController();
    abort.current = ac;
    // Listening ends at once on "통역 중단", even while the permission prompt is still open (MicCapture.start), and
    // runTurn then skips recognition/translation/playback and always returns the screen to 대기.
    await runTurn({
      signal: ac.signal,
      setPhase,
      newCapture: () => (cap.current = new MicCapture({ vad: true, hangoverMs, maxMs: 20000, onLevel: r => setLevel(r) })),
      afterCapture: async (r, stopped) => {
        t.endDetect = r.endDetectMs;
        const tEnd = performance.now();   // the moment the utterance end was decided
        setPhase('asr');
        const pcm16 = await resample(trimToSpeech(r), r.sampleRate, 16000);
        t.prep = performance.now() - tEnd;
        const a = await runAsr(asr, src, pcm16);
        t.asr = a.ms; row.source = a.text;
        stopped();
        if (!a.text) throw new Error(NO_SPEECH);
        upsert(row);
        setPhase('mt');
        const m = await translate(mt, a.text, src, tgt, mtPivot, mtNoRepeat);
        t.mt = m.ms; row.translation = m.text;
        upsert(row);
        stopped();
        setPhase('tts');
        const tTts = performance.now();
        // Microphone is closed at this point; nothing records while the translation is played (echo prevention).
        // Stable mode: whole take, checked for truncation/silence/runaway, retried before anything is played.
        // 'speaking' only once the checked take actually starts playing ('tts' covers generation, checks and retries).
        const tr = await synthesizeVerified(m.text, tgt, ref, { signal: ac.signal, onPlayStart: () => setPhase('speaking') });
        t.ttfa = tr.ttfaMs;
        t.firstPlay = tr.firstPlayMs;
        t.toFirstAudio = tr.firstPlayMs != null ? tTts - tEnd + tr.firstPlayMs : null;
        t.toPlaybackEnd = tr.playbackEndMs != null ? tTts - tEnd + tr.playbackEndMs : null;
        row.status = tr.ok ? `재생 완료${tr.attempts > 1 ? ` (${tr.attempts}번째 합성 사용)` : ''}` : `재생(검사 실패: ${tr.rejected.join(', ')})`;
      },
      onError: e => {
        row.status = '실패: ' + (e instanceof Error ? e.message : String(e));
        if (String(e).includes(NO_SPEECH)) setRetrySide(s);
        if (!String(e).includes('중단')) setErr(String(e));
      },
      wrapUp: async () => {
        await new Promise(res => setTimeout(res, 300));
        row.net = entriesSince(seq).filter(x => !x.sameOrigin).length;
        upsert(row);
        const saved = saveText ? row : textFreeRecord(row);
        await record('pipeline', { ...saved, asr: asr.id, mt: mt.id, pivot: mtPivot });
      },
    });
    setSide(null); setCurrentId(null); if (abort.current === ac) abort.current = null;
  };

  /** Lets the screen turn off again (the lock is taken at the first turn). */
  const releaseWake = () => { const w = wake.current; wake.current = null; void w?.release().catch(() => {}); };
  /** The listening side presses its button again: end the utterance now. */
  const finishListening = () => cap.current?.stop('manual');
  // "통역 중단": stop listening, cancel the running turn (generation, checks, playback via the signal) and silence any
  // player that is still sounding, so nothing from this turn can be heard in the next one.
  const stopAll = () => { cap.current?.stop('abort'); abort.current?.abort(); stopAllPlayback(); };
  const current = currentId != null ? turns.find(r => r.id === currentId) ?? null : null;

  return {
    langA, langB, hangoverMs, asr, mt, mtPivot, asrReady, mtReady, ttsLoaded, ready,
    voiceAB, setVoiceAB, voiceBA, setVoiceBA, voiceOptions,
    phase, side, turns, setTurns, current, retrySide, err, level,
    turn, finishListening, stopAll, releaseWake,
  };
}
export type Interpreter = ReturnType<typeof useInterpreter>;
