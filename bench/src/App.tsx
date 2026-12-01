import { useEffect, useState } from 'react';
import { registerSW } from './lib/net';
import { installGlobalErrorCapture } from './lib/report';
import { ReportBar } from './ReportBar';
import { AsrPanel } from './panels/AsrPanel';
import { DevicePanel } from './panels/DevicePanel';
import { FaceToFacePanel } from './panels/FaceToFacePanel';
import { MtPanel } from './panels/MtPanel';
import { NetworkPanel } from './panels/NetworkPanel';
import { PipelinePanel } from './panels/PipelinePanel';
import { ResultsPanel } from './panels/ResultsPanel';
import { TtsPanel } from './panels/TtsPanel';
import { useInterpreter } from './panels/useInterpreter';
import { useStore } from './store';

const TABS = [
  ['device', '기기'], ['asr', '음성인식'], ['mt', '번역'], ['tts', '합성·음성'], ['f2f', '마주보기'], ['pipe', '통합 통역'], ['net', '네트워크'], ['results', '결과'],
] as const;
type Tab = typeof TABS[number][0];

declare const __BUILD__: string;

/** Shows a banner when the deployed build differs from the running one (GitHub Pages caches the page for 10 min). */
function useUpdateCheck() {
  const [latest, setLatest] = useState<string | null>(null);
  useEffect(() => {
    const check = () => fetch(new URL('./version.json', document.baseURI).href, { cache: 'no-store' })
      .then(r => r.ok ? r.json() : null).then(j => { if (j?.build && j.build !== __BUILD__) setLatest(j.build); }).catch(() => {});
    void check();
    const id = setInterval(check, 60000);
    return () => clearInterval(id);
  }, []);
  return latest;
}

export function App() {
  const latest = useUpdateCheck();
  // ?f2f=<state> opens the 마주보기 screen with a fixed example state (for checking the layout; example text only).
  const [demo] = useState(() => new URLSearchParams(location.search).get('f2f'));
  const [tab, setTab] = useState<Tab>(() => {
    if (demo) return 'f2f';
    try { return (localStorage.getItem('tab') as Tab) || 'device'; } catch { return 'device'; }
  });
  const [sw, setSw] = useState('확인 중');
  // One interpreting session for the 통합 통역 and 마주보기 tabs, so only one turn can run at a time.
  const interp = useInterpreter();
  const ready = {
    asr: useStore(s => Object.keys(s.asrLoaded).length > 0),
    mt: useStore(s => s.mtLoaded.length > 0),
    tts: useStore(s => s.ttsLoaded),
  };

  const update = async () => {
    try { await (await navigator.serviceWorker.getRegistration())?.update(); } catch { /* ignore */ }
    location.replace(new URL(`./?v=${latest}`, document.baseURI).href);
  };

  useEffect(() => { installGlobalErrorCapture(); void registerSW().then(setSw); }, []);
  useEffect(() => { try { localStorage.setItem('tab', tab); } catch { /* private mode */ } }, [tab]);

  return (
    <div className="app">
      <header>
        <div>
          <h1>대면 통역 · Phase 0 기술 검증</h1>
          <div className="sub">모든 추론은 이 기기에서 실행 · 외부 전송 감시 {sw === 'controlled' ? 'ON' : `(${sw})`} · {navigator.onLine ? '온라인' : '오프라인'}</div>
        </div>
        <div className="pills">
          <span className={ready.asr ? 'on' : ''}>ASR</span><span className={ready.mt ? 'on' : ''}>MT</span><span className={ready.tts ? 'on' : ''}>TTS</span>
        </div>
      </header>
      {latest && (
        <button className="update" onClick={update}>새 버전({latest})이 있습니다 · 눌러서 업데이트</button>
      )}
      <ReportBar />
      <nav>{TABS.map(([k, l]) => <button key={k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>{l}</button>)}</nav>
      <main>
        {/* Panels stay mounted so loaded state and running tests survive tab switches. */}
        <div hidden={tab !== 'device'}><DevicePanel /></div>
        <div hidden={tab !== 'asr'}><AsrPanel /></div>
        <div hidden={tab !== 'mt'}><MtPanel /></div>
        <div hidden={tab !== 'tts'}><TtsPanel /></div>
        <div hidden={tab !== 'f2f'}>{tab === 'f2f' && <FaceToFacePanel it={interp} demo={demo} onExit={() => setTab('device')} onUpdate={latest ? update : null} />}</div>
        <div hidden={tab !== 'pipe'}><PipelinePanel it={interp} /></div>
        <div hidden={tab !== 'net'}><NetworkPanel swState={sw} /></div>
        <div hidden={tab !== 'results'}><ResultsPanel /></div>
      </main>
      <footer>통역 중에는 화면을 켜 두세요. 화면이 꺼지거나 다른 앱으로 전환하면 브라우저가 처리를 멈출 수 있습니다.</footer>
    </div>
  );
}
