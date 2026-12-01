/** What each half of the 마주보기 screen shows, worked out from the interpreting state. Pure functions, so the screen
 *  states can be tested without a microphone or models. Each half speaks its own person's language. */
import type { Lang } from '../data/languages';
import type { Phase } from './turn';

export type Side = 'A' | 'B';
export interface F2FTurn { side: Side; source: string; translation: string }
export interface F2FState {
  phase: Phase;
  /** Who is speaking in the running turn (null when idle). */
  side: Side | null;
  /** The running turn's text so far (source after recognition, translation after translation). */
  current: F2FTurn | null;
  /** Finished turns, newest first. */
  turns: F2FTurn[];
  /** The side whose last utterance had no recognisable words. */
  retrySide: Side | null;
  ready: boolean;
}
export interface SideView {
  status: string; live: boolean;
  big: string; dim: boolean;
  /** Small line under the big text; `own` = in this side's language (otherwise the other side's language). */
  small?: string; own?: boolean;
  play?: string;
  btn: 'on' | 'off' | 'live';
}

/** Interface words in each language. Fixed UI text only (no user content). */
export const T: Record<Lang, {
  name: string; me: string; partner: string; talk: string; listeningBtn: string;
  waiting: string; listening: string; speakNow: string; autoStop: string; partnerSpeaking: string; recognizing: string;
  translating: string; heard: string; preparing: string; playing: string; playingToPartner: string; ownerVoice: string;
  partnerSaid: string; again: string; retry: string; partnerAgain: string; tapToSpeak: string; notReady: string; loadFirst: string;
}> = {
  ko: { name: '한국어', me: '나', partner: '상대', talk: '말하기', listeningBtn: '듣는 중… 누르면 끝',
    waiting: '대기', listening: '듣는 중', speakNow: '말씀하세요…', autoStop: '말이 끝나면 자동으로 멈춰요', partnerSpeaking: '상대가 말하는 중', recognizing: '알아듣는 중',
    translating: '번역 중', heard: '이렇게 들었어요 (틀리면 다시 말하기)', preparing: '목소리 만드는 중', playing: '재생 중', playingToPartner: '상대에게 재생 중', ownerVoice: '재생 중',
    partnerSaid: '상대', again: '다시', retry: '잘 못 알아들었어요. 다시 말해 주세요.', partnerAgain: '상대가 다시 말할 차례예요', tapToSpeak: '아래 버튼을 누르고 말하세요', notReady: '준비 안 됨', loadFirst: '모델을 먼저 불러오세요 (설정)' },
  ja: { name: '日本語', me: '自分', partner: '相手', talk: '話す', listeningBtn: '聞いています… 押すと終了',
    waiting: '待機中', listening: '聞いています', speakNow: 'どうぞ話してください…', autoStop: '話し終わると自動で止まります', partnerSpeaking: '相手が話しています', recognizing: '聞き取り中',
    translating: '翻訳中', heard: 'こう聞こえました（違えばもう一度）', preparing: '音声を準備中', playing: '再生中', playingToPartner: '相手に再生中', ownerVoice: '再生中',
    partnerSaid: '相手', again: 'もう一度', retry: 'よく聞き取れませんでした。もう一度話してください。', partnerAgain: '相手がもう一度話します', tapToSpeak: '下のボタンを押して話してください', notReady: '準備中', loadFirst: 'モデルの読み込みが必要です' },
  en: { name: 'English', me: 'me', partner: 'partner', talk: 'Speak', listeningBtn: 'Listening… tap to finish',
    waiting: 'Ready', listening: 'Listening', speakNow: 'Go ahead…', autoStop: 'Stops when you finish speaking', partnerSpeaking: 'Partner is speaking', recognizing: 'Recognizing',
    translating: 'Translating', heard: 'I heard this (speak again if wrong)', preparing: 'Preparing voice', playing: 'Playing', playingToPartner: 'Playing to partner', ownerVoice: 'Playing',
    partnerSaid: 'Partner', again: 'Again', retry: "I didn't catch that. Please say it again.", partnerAgain: "Partner's turn to repeat", tapToSpeak: 'Tap the button below and speak', notReady: 'Not ready', loadFirst: 'Load the models first' },
  zh: { name: '中文', me: '我', partner: '对方', talk: '说话', listeningBtn: '正在听… 点按结束',
    waiting: '待机', listening: '正在听', speakNow: '请说…', autoStop: '说完会自动停止', partnerSpeaking: '对方正在说话', recognizing: '正在识别',
    translating: '翻译中', heard: '听到的是这样（不对请重说）', preparing: '正在生成语音', playing: '播放中', playingToPartner: '正在为对方播放', ownerVoice: '播放中',
    partnerSaid: '对方', again: '再说一次', retry: '没听清楚，请再说一遍。', partnerAgain: '轮到对方重说', tapToSpeak: '请按下方按钮说话', notReady: '未就绪', loadFirst: '请先加载模型' },
};

const other = (s: Side): Side => (s === 'A' ? 'B' : 'A');

/** The view for `me`'s half. `lang` is the language of that half. */
export function sideView(me: Side, s: F2FState, lang: Lang): SideView {
  const t = T[lang];
  if (!s.ready) return { status: t.notReady, live: false, big: t.loadFirst, dim: true, btn: 'off' };
  const speaker = s.side, cur = s.current;
  if (s.phase === 'idle' || !speaker) {
    if (s.retrySide === me) return { status: t.again, live: false, big: t.retry, dim: false, btn: 'on' };
    if (s.retrySide === other(me)) return { status: t.waiting, live: false, big: t.partnerAgain, dim: true, btn: 'on' };
    const last = s.turns.find(x => x.side === other(me) && x.translation);
    return last
      ? { status: t.waiting, live: false, big: last.translation, dim: false, small: `${t.partnerSaid}: ${last.source}`, btn: 'on' }
      : { status: t.waiting, live: false, big: t.tapToSpeak, dim: true, btn: 'on' };
  }
  const speaking = speaker === me;
  switch (s.phase) {
    case 'listening':
      return speaking
        ? { status: t.listening, live: true, big: t.speakNow, dim: true, small: t.autoStop, own: true, btn: 'live' }
        : { status: t.partnerSpeaking, live: false, big: t.partnerSpeaking + '…', dim: true, btn: 'off' };
    case 'asr':
      return speaking
        ? { status: t.recognizing, live: false, big: t.recognizing + '…', dim: true, btn: 'off' }
        : { status: t.recognizing, live: false, big: t.recognizing + '…', dim: true, btn: 'off' };
    case 'mt':
      return speaking
        ? { status: t.translating, live: false, big: cur?.source || t.recognizing + '…', dim: !cur?.source, small: t.heard, own: true, btn: 'off' }
        : { status: t.translating, live: false, big: t.translating + '…', dim: true, btn: 'off' };
    default: { // tts, speaking
      const playing = s.phase === 'speaking';
      if (speaking) return { status: t.playingToPartner, live: false, big: cur?.source ?? '', dim: false, small: cur?.translation ? `→ ${cur.translation}` : undefined, btn: 'off' };
      return { status: playing ? t.playing : t.preparing, live: playing, big: cur?.translation || t.translating + '…', dim: !cur?.translation,
        small: cur?.source ? `${t.partnerSaid}: ${cur.source}` : undefined, play: playing ? t.ownerVoice : undefined, btn: 'off' };
    }
  }
}

/** Fixed example states for the 마주보기 screen's demo view (`?f2f=<id>`): example text only, no user data. */
export const F2F_DEMO: Record<string, F2FState> = (() => {
  const a1: F2FTurn = { side: 'A', source: '몇 시까지 하나요?', translation: '何時まで開いていますか？' };
  const b1: F2FTurn = { side: 'B', source: '夜9時までです。', translation: '밤 9시까지예요.' };
  const base = { turns: [b1, a1], retrySide: null, ready: true, current: null };
  return {
    idle: { ...base, phase: 'idle', side: null },
    'a-listen': { ...base, phase: 'listening', side: 'A' },
    'a-translate': { ...base, phase: 'mt', side: 'A', current: { side: 'A', source: a1.source, translation: '' } },
    'a-play': { ...base, phase: 'speaking', side: 'A', current: a1 },
    'b-listen': { ...base, phase: 'listening', side: 'B' },
    'b-play': { ...base, phase: 'speaking', side: 'B', current: b1 },
    'b-retry': { ...base, phase: 'idle', side: null, retrySide: 'B' },
    'not-ready': { ...base, phase: 'idle', side: null, ready: false },
  };
})();

/** A measurement record without the conversation text (for turns from the 마주보기 screen, i.e. real use): timings and
 *  status stay, the recognised text and the translation are blanked (AGENTS.md 5장: no real text in result exports). */
export function textFreeRecord<R extends { source: string; translation: string }>(row: R): R & { textSaved: false } {
  return { ...row, source: '', translation: '', textSaved: false };
}
