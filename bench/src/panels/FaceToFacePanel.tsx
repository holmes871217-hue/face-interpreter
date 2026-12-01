/** 마주보기 통역 화면 (사용자가 고른 "크래프트 종이" 디자인). One phone between two people: the top half is turned 180°
 *  for the partner (B), the bottom half is the owner's (A). Each half has its own talk button in its own language;
 *  the middle strip holds voice, camera and settings buttons (and 중단 while a turn is running).
 *  Uses the app's single interpreting session (shared with the 통합 통역 tab). `demo` shows a fixed example state.
 *  Real conversations here are not saved as text (only timings), see useInterpreter `saveText`. */
import { useEffect, useState } from 'react';
import { LANG_LABEL, LANGS, type Lang } from '../data/languages';
import { F2F_DEMO, sideView, T, type F2FState, type Side, type SideView } from '../lib/f2f';
import { setState } from '../store';
import { NO_SPEECH, type Interpreter } from './useInterpreter';

const ICON = {
  wave: '<path d="M3 10v4"/><path d="M7 6v12"/><path d="M11 3v18"/><path d="M15 8v8"/><path d="M19 5v14"/><path d="M23 10v4"/>',
  camera: '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3.5"/>',
  sliders: '<path d="M21 5h-7"/><path d="M10 5H3"/><path d="M21 12h-9"/><path d="M8 12H3"/><path d="M21 19h-5"/><path d="M12 19H3"/><path d="M14 3v4"/><path d="M8 10v4"/><path d="M16 17v4"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
};
function Icon({ name, size = 14, sw = 2.2 }: { name: keyof typeof ICON; size?: number; sw?: number }) {
  return <svg className="f2f-ico" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={sw}
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" dangerouslySetInnerHTML={{ __html: ICON[name] }} />;
}

function Half({ side, lang, otherLang, view, top, onTalk }: {
  side: Side; lang: Lang; otherLang: Lang; view: SideView; top: boolean; onTalk: () => void;
}) {
  const t = T[lang];
  return (
    <div className={`f2f-half ${side === 'A' ? 'a' : 'b'} ${top ? 'top' : ''}`} data-lang={lang} lang={lang}>
      <div className="f2f-who">
        {side} · {t.name} · {side === 'A' ? t.me : t.partner}
        <span className={`f2f-status ${view.live ? 'live' : ''}`}>{view.live && <Icon name="wave" />}{view.status}</span>
      </div>
      <div className="f2f-main">
        <div className={`f2f-big ${view.dim ? 'dim' : ''}`}>{view.big}</div>
        {view.small && <div className="f2f-small" data-lang={view.own ? lang : otherLang} lang={view.own ? lang : otherLang}>{view.small}</div>}
        {view.play && <div className="f2f-play"><Icon name="wave" size={16} />{view.play}</div>}
      </div>
      <button className={`f2f-talk ${view.btn === 'live' ? 'listening' : view.btn}`} disabled={view.btn === 'off'} onClick={onTalk}>
        {view.btn === 'live' ? t.listeningBtn : t.talk}
        <small>{t.name} → {T[otherLang].name}</small>
      </button>
    </div>
  );
}

type Sheet = 'voice' | 'camera' | 'settings' | null;

export function FaceToFacePanel({ it, onExit, demo, onUpdate }: {
  it: Interpreter; onExit: () => void; demo?: string | null;
  /** Set when a newer build is deployed: shows a 새 버전 button (the app's update banner is hidden under this screen). */
  onUpdate?: (() => void) | null;
}) {
  const [sheet, setSheet] = useState<Sheet>(null);
  // Leaving this screen stops a running turn (microphone, generation, playback) and lets the screen turn off again.
  const { stopAll, releaseWake } = it;
  useEffect(() => () => { stopAll(); releaseWake(); }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  const demoState = demo ? F2F_DEMO[demo] ?? F2F_DEMO.idle : null;
  const langA: Lang = demoState ? 'ko' : it.langA, langB: Lang = demoState ? 'ja' : it.langB;
  const state: F2FState = demoState ?? {
    phase: it.phase, side: it.side, ready: it.ready, retrySide: it.retrySide,
    current: it.current ? { side: it.current.side, source: it.current.source, translation: it.current.translation } : (it.side ? { side: it.side, source: '', translation: '' } : null),
    turns: it.turns.filter(r => r.translation).map(r => ({ side: r.side, source: r.source, translation: r.translation })),
  };
  const busy = state.phase !== 'idle';
  const vA = sideView('A', state, langA), vB = sideView('B', state, langB);
  const talk = (s: Side, v: SideView) => () => {
    if (demoState) return;
    if (v.btn === 'live') it.finishListening();
    else if (v.btn === 'on') void it.turn(s, { saveText: false });
  };
  const showErr = !demoState && it.err && !it.err.includes(NO_SPEECH) ? it.err : null;

  return (
    <div className="f2f">
      {demoState && <div className="f2f-ribbon">예시 화면 · 실제 동작 아님</div>}
      <Half side="B" lang={langB} otherLang={langA} view={vB} top onTalk={talk('B', vB)} />
      <div className="f2f-strip">
        {busy && !demoState && <button className="f2f-tool stop" onClick={it.stopAll}><Icon name="stop" size={26} sw={1.8} />중단</button>}
        <button className="f2f-tool" onClick={() => setSheet('voice')}><Icon name="wave" size={26} sw={1.8} />목소리</button>
        <button className="f2f-tool" onClick={() => setSheet('camera')}><Icon name="camera" size={26} sw={1.8} />카메라</button>
        <button className="f2f-tool" onClick={() => setSheet('settings')}><Icon name="sliders" size={26} sw={1.8} />설정</button>
        {onUpdate && !busy && <button className="f2f-tool update" onClick={onUpdate}><Icon name="refresh" size={26} sw={1.8} />새 버전</button>}
      </div>
      <Half side="A" lang={langA} otherLang={langB} view={vA} top={false} onTalk={talk('A', vA)} />
      {showErr && <div className="f2f-err" role="alert">{showErr}</div>}
      {sheet && (
        <div className="f2f-sheet-bg" onClick={() => setSheet(null)}>
          <div className="f2f-sheet" role="dialog" aria-modal="true" onClick={e => e.stopPropagation()}>
            {sheet === 'voice' && <>
              <h2>목소리</h2>
              <p className="note">번역을 어떤 목소리로 재생할지 고릅니다. 내 목소리는 「합성·음성」 탭에서 등록합니다.</p>
              <label>A → B (내 말을 상대에게) <select value={it.voiceAB} onChange={e => it.setVoiceAB(e.target.value)}>{it.voiceOptions.map(o => <option key={o.v} value={o.v}>{o.l}</option>)}</select></label>
              <label>B → A (상대 말을 나에게) <select value={it.voiceBA} onChange={e => it.setVoiceBA(e.target.value)}>{it.voiceOptions.map(o => <option key={o.v} value={o.v}>{o.l}</option>)}</select></label>
            </>}
            {sheet === 'camera' && <>
              <h2>카메라 번역</h2>
              <p>간판·메뉴의 글자를 찍어 원래 글자 자리에 번역을 보여 주는 기능입니다. <b>아직 만들지 않았어요.</b></p>
            </>}
            {sheet === 'settings' && <>
              <h2>설정</h2>
              <label>나 (A) <select value={it.langA} disabled={busy} onChange={e => setState({ langA: e.target.value as Lang })}>{LANGS.map(l => <option key={l} value={l}>{LANG_LABEL[l]}</option>)}</select></label>
              <label>상대 (B) <select value={it.langB} disabled={busy} onChange={e => setState({ langB: e.target.value as Lang })}>{LANGS.map(l => <option key={l} value={l}>{LANG_LABEL[l]}</option>)}</select></label>
              <button disabled={busy} onClick={() => setState({ langA: it.langB, langB: it.langA })}>두 언어 바꾸기</button>
              <label>말 끝 감지 대기 <select value={it.hangoverMs} onChange={e => setState({ hangoverMs: Number(e.target.value) })}>{[400, 550, 700, 900, 1200].map(v => <option key={v} value={v}>{v} ms</option>)}</select></label>
              <p className="note">준비: 음성인식 {it.asrReady ? '됨' : '안 됨'} · 번역 {it.mtReady ? '됨' : '안 됨'} · 음성합성 {it.ttsLoaded ? '됨' : '안 됨'}
                {!it.ready && ' — 모델은 다른 탭(음성인식·번역·합성·음성)에서 불러옵니다.'}</p>
              <button onClick={() => { setSheet(null); onExit(); }}>다른 탭 보기 (모델·측정)</button>
            </>}
            <button className="f2f-close" onClick={() => setSheet(null)}>닫기</button>
          </div>
        </div>
      )}
    </div>
  );
}
