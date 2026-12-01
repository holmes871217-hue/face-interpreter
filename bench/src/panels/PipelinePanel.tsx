import { LANG_LABEL, LANGS, type Lang } from '../data/languages';
import type { Phase } from '../lib/turn';
import { fmtMs, setState } from '../store';
import { ErrorBox, Section } from '../ui';
import type { Interpreter } from './useInterpreter';

export function PipelinePanel({ it }: { it: Interpreter }) {
  const {
    langA, langB, hangoverMs, asr, mt, mtPivot, asrReady, mtReady, ttsLoaded, ready,
    voiceAB, setVoiceAB, voiceBA, setVoiceBA, voiceOptions,
    phase, side, turns, setTurns, err, level, turn, finishListening, stopAll,
  } = it;
  const busy = phase !== 'idle';
  const phaseLabel: Record<Phase, string> = { idle: '대기', listening: '🎤 듣는 중', asr: '인식 중', mt: '번역 중', tts: '합성 중', speaking: '🔊 재생 중(마이크 꺼짐)' };

  return (
    <>
      <Section title="통합 통역 테스트 (교대 발화)" note="ASR·번역·TTS 탭에서 각 모델을 먼저 로드하세요. 이 화면의 측정값이 Phase 0 지연 시간 기록입니다. 기록에는 시간·상태만 저장되고, 말한 내용과 번역문은 저장되지 않습니다(화면에만 잠시 보임).">
        <div className="row">
          A <select value={langA} onChange={e => setState({ langA: e.target.value as Lang })} disabled={busy}>{LANGS.map(l => <option key={l} value={l}>{LANG_LABEL[l]}</option>)}</select>
          <button className="chip" disabled={busy} onClick={() => setState({ langA: langB, langB: langA })}>⇄</button>
          B <select value={langB} onChange={e => setState({ langB: e.target.value as Lang })} disabled={busy}>{LANGS.map(l => <option key={l} value={l}>{LANG_LABEL[l]}</option>)}</select>
        </div>
        <div className="row">
          <label>A→B 목소리 <select value={voiceAB} onChange={e => setVoiceAB(e.target.value)}>{voiceOptions.map(o => <option key={o.v} value={o.v}>{o.l}</option>)}</select></label>
          <label>B→A 목소리 <select value={voiceBA} onChange={e => setVoiceBA(e.target.value)}>{voiceOptions.map(o => <option key={o.v} value={o.v}>{o.l}</option>)}</select></label>
        </div>
        <div className="row">
          종료 감지 대기 <select value={hangoverMs} onChange={e => setState({ hangoverMs: Number(e.target.value) })}>{[400, 550, 700, 900, 1200].map(v => <option key={v} value={v}>{v} ms</option>)}</select>
          <span className="note">ASR {asr.id} · 번역 {mt.id}{mtPivot ? '(영어 경유)' : ''}</span>
        </div>
        {!ready && <p className="error">준비 안 됨: {!asrReady && `ASR(${asr.kind === 'moonshine' ? `${langA}, ${langB} 각각` : '1개'}) `}{!mtReady && '번역 '}{!ttsLoaded && 'TTS'}</p>}
        <div className="status">상태: <b>{phaseLabel[phase]}</b>{side && ` (${side} 측)`} <div className="meter inline"><div style={{ width: `${Math.min(100, level * 600)}%` }} /></div></div>
        <div className="ab">
          <button className={`side a ${side === 'A' && phase === 'listening' ? 'live' : ''}`} disabled={!ready || (busy && !(side === 'A' && phase === 'listening'))}
            onClick={() => phase === 'listening' ? finishListening() : void turn('A')}>
            A 말하기<br /><small>{LANG_LABEL[langA]} → {LANG_LABEL[langB]}</small>
          </button>
          <button className={`side b ${side === 'B' && phase === 'listening' ? 'live' : ''}`} disabled={!ready || (busy && !(side === 'B' && phase === 'listening'))}
            onClick={() => phase === 'listening' ? finishListening() : void turn('B')}>
            B 말하기<br /><small>{LANG_LABEL[langB]} → {LANG_LABEL[langA]}</small>
          </button>
        </div>
        <div className="row">
          <button className="danger" disabled={!busy} onClick={stopAll}>통역 중단</button>
          <button onClick={() => setTurns([])}>대화 내역 삭제</button>
        </div>
        <ErrorBox error={err} />
      </Section>
      <Section title="대화 내역 및 지연 시간">
        {turns.map(r => (
          <div key={r.id} className={`turn ${r.side === 'A' ? 'a' : 'b'}`}>
            <div className="who">{r.side} 측 · {r.src}→{r.tgt} · 목소리: {r.voice === 'embedding' ? '등록 프로필' : '기본'} · {r.status || '진행 중'}</div>
            <div className="src">{r.source}</div>
            <div className="dst">{r.translation}</div>
            <div className="timing">
              종료감지 {fmtMs(r.t.endDetect)} · 전처리 {fmtMs(r.t.prep)} · ASR {fmtMs(r.t.asr)} · 번역 {fmtMs(r.t.mt)} · TTS 첫 음성 {fmtMs(r.t.ttfa)} ·
              <b> 말 끝→첫 소리 {fmtMs(r.t.toFirstAudio != null && r.t.endDetect != null ? r.t.toFirstAudio + r.t.endDetect : r.t.toFirstAudio)}</b>
              {' '}(종료감지 포함) · 재생 끝까지 {fmtMs(r.t.toPlaybackEnd)} · 외부요청 <span className={r.net ? 'bad' : 'ok'}>{r.net}</span>
            </div>
          </div>
        ))}
      </Section>
    </>
  );
}
