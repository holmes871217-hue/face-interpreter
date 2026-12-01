// 마주보기 screen: which text and button state each half shows, per interpreting state. Example text only.
import { describe, expect, it } from 'vitest';
import { F2F_DEMO, sideView, T, textFreeRecord, type F2FState } from './f2f';

const v = (id: string, side: 'A' | 'B', lang: 'ko' | 'ja' = side === 'A' ? 'ko' : 'ja') => sideView(side, F2F_DEMO[id], lang);

describe('마주보기 screen states', () => {
  it('idle: both buttons on, each half shows the last translation it received with the original under it', () => {
    expect(v('idle', 'A')).toMatchObject({ btn: 'on', big: '밤 9시까지예요.', small: '상대: 夜9時までです。', status: '대기' });
    expect(v('idle', 'B')).toMatchObject({ btn: 'on', big: '何時まで開いていますか？', small: '相手: 몇 시까지 하나요?', status: '待機中' });
  });

  it('idle with no history: an invitation to speak, buttons on', () => {
    const s: F2FState = { ...F2F_DEMO.idle, turns: [] };
    expect(sideView('A', s, 'ko')).toMatchObject({ btn: 'on', dim: true, big: T.ko.tapToSpeak });
  });

  it('A listening: A button live (press to finish), B locked and told the partner is speaking', () => {
    expect(v('a-listen', 'A')).toMatchObject({ btn: 'live', live: true, status: '듣는 중' });
    expect(v('a-listen', 'B')).toMatchObject({ btn: 'off', dim: true, status: '相手が話しています' });
  });

  it('A translating: A sees what was heard, B sees "translating"', () => {
    expect(v('a-translate', 'A')).toMatchObject({ big: '몇 시까지 하나요?', small: T.ko.heard, own: true, btn: 'off' });
    expect(v('a-translate', 'B')).toMatchObject({ big: '翻訳中…', dim: true, btn: 'off' });
  });

  it('recognising A: neither half claims the partner is still speaking or that translation has started', () => {
    const s: F2FState = { ...F2F_DEMO['a-listen'], phase: 'asr' };
    expect(sideView('B', s, 'ja')).toMatchObject({ status: T.ja.recognizing, dim: true, btn: 'off' });
    expect(sideView('A', s, 'ko')).toMatchObject({ status: T.ko.recognizing, btn: 'off' });
  });

  it('generating the voice for B (before playback starts): "preparing", no playing line yet', () => {
    const s: F2FState = { ...F2F_DEMO['a-play'], phase: 'tts' };
    expect(sideView('B', s, 'ja')).toMatchObject({ status: T.ja.preparing, live: false, play: undefined });
  });

  it('playing to B: B sees the big translation with the playing line, A sees what is being played', () => {
    expect(v('a-play', 'B')).toMatchObject({ big: '何時まで開いていますか？', play: '再生中', live: true, btn: 'off' });
    expect(v('a-play', 'A')).toMatchObject({ big: '몇 시까지 하나요?', small: '→ 何時まで開いていますか？', status: '상대에게 재생 중', btn: 'off' });
  });

  it('mirror states for B speaking and A receiving', () => {
    expect(v('b-listen', 'B')).toMatchObject({ btn: 'live' });
    expect(v('b-listen', 'A')).toMatchObject({ btn: 'off' });
    expect(v('b-play', 'A')).toMatchObject({ big: '밤 9시까지예요.', play: '재생 중', live: true });
  });

  it('nothing recognised from B: only B is asked to say it again; both can still start a turn', () => {
    expect(v('b-retry', 'B')).toMatchObject({ big: T.ja.retry, btn: 'on' });
    expect(v('b-retry', 'A')).toMatchObject({ big: '상대가 다시 말할 차례예요', dim: true, btn: 'on' });
  });

  it('models not loaded: both buttons locked with a hint', () => {
    expect(v('not-ready', 'A')).toMatchObject({ btn: 'off', big: T.ko.loadFirst });
    expect(v('not-ready', 'B')).toMatchObject({ btn: 'off', big: T.ja.loadFirst });
  });

  it('a 마주보기 turn is saved without its text: timings kept, source and translation blanked', () => {
    const row = { id: 1, side: 'A', source: '몇 시까지 하나요?', translation: '何時まで開いていますか？', t: { asr: 120, mt: 340 }, status: '재생 완료' };
    const r = textFreeRecord(row);
    expect(r).toMatchObject({ id: 1, side: 'A', source: '', translation: '', t: { asr: 120, mt: 340 }, status: '재생 완료', textSaved: false });
    expect(JSON.stringify(r)).not.toContain('몇 시까지');
    expect(row.source).toBe('몇 시까지 하나요?');   // the on-screen row is not changed
  });

  it('every language has every interface word', () => {
    const keys = Object.keys(T.ko);
    for (const lang of ['ja', 'en', 'zh'] as const) expect(Object.keys(T[lang]).sort()).toEqual([...keys].sort());
    for (const lang of ['ko', 'ja', 'en', 'zh'] as const) for (const k of keys) expect((T[lang] as Record<string, string>)[k]).toBeTruthy();
  });
});
