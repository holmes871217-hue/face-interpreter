// GPT review on b635be1: stop('abort') while getUserMedia is still pending, then a late permission answer.
// The turn must end, a late microphone must be closed at once and no audio graph may be built.
// GPT review MIC-STOP-PENDING on 0d7e2e8: the stop must end the turn even if the permission prompt (or the audio
// context's resume) is never answered, and the screen must go back to 대기 without recognition, translation or playback.
// Fake devices only: fake getUserMedia (answers held by the test), fake tracks, fake AudioContext/AudioWorkletNode.
// No real microphone, no user data.
import { beforeEach, describe, expect, it } from 'vitest';

interface FakeTrack { stopped: boolean; stops: number; stop(): void }
const graph = { sources: 0, nodes: 0, connects: 0, disconnects: 0 };
let lastNode: { port: { onmessage: ((e: { data: Float32Array }) => void) | null; close(): void } } | null = null;

/** Live connections of the fake graph (every connect adds one, a node's disconnect() removes all of its outgoing
 *  ones), open worklet ports and created nodes, so a test can check that a capture leaves nothing connected. */
const live = new Set<{ from: unknown; to: unknown }>();
const created: { kind: 'source' | 'worklet' | 'gain'; disconnects: number }[] = [];
let openPorts = 0;
/** One-shot failure injected into graph building after the permission was granted. */
let failAt: null | 'source-connect' | 'gain' | 'worklet-connect' | 'gain-to-destination' = null;
const fail = (where: typeof failAt) => {
  if (failAt !== where) return;
  failAt = null;
  throw Object.assign(new Error(`${where} failed`), { name: 'InvalidStateError' });
};
function fakeNode(kind: 'source' | 'worklet' | 'gain', failWhen?: (to: unknown) => typeof failAt) {
  const rec = { kind, disconnects: 0 };
  created.push(rec);
  const n = {
    connect(to: unknown) { fail(failWhen?.(to) ?? null); graph.connects++; live.add({ from: n, to }); return to; },
    disconnect() { graph.disconnects++; rec.disconnects++; for (const e of [...live]) if (e.from === n) live.delete(e); },
  };
  return n;
}

let fakeCtx: FakeAudioContext | null = null;
/** resume() answers the test releases (only asked when the context is not running). */
const resumes: { ok: () => void; fail: () => void }[] = [];
class FakeAudioContext {
  state = 'running';
  constructor() { fakeCtx = this; }
  resume() {
    return new Promise<void>((res, rej) => resumes.push({
      ok: () => { this.state = 'running'; res(); },
      fail: () => rej(Object.assign(new Error('resume failed'), { name: 'InvalidStateError' })),
    }));
  }
  sampleRate = 16000;
  currentTime = 0;
  destination = { destination: true };
  audioWorklet = { addModule: async () => {} };
  createMediaStreamSource() { graph.sources++; return fakeNode('source', () => 'source-connect'); }
  createGain() { fail('gain'); return Object.assign(fakeNode('gain', to => (to === this.destination ? 'gain-to-destination' : null)), { gain: { value: 1 } }); }
}
/** When set, the next AudioWorkletNode constructor throws (initialisation failure after the permission was granted). */
let nodeThrows = false;
class FakeAudioWorkletNode {
  port = { onmessage: null as ((e: { data: Float32Array }) => void) | null, closed: false, close() { if (!this.closed) { this.closed = true; openPorts--; } } };
  private n = fakeNode('worklet', () => 'worklet-connect');
  constructor() {
    if (nodeThrows) { nodeThrows = false; created.pop(); throw Object.assign(new Error('worklet node failed'), { name: 'InvalidStateError' }); }
    graph.nodes++; lastNode = this; openPorts++;
  }
  connect(x: unknown) { return this.n.connect.call(this, x); }
  disconnect() { this.n.disconnect.call(this); }
}

/** getUserMedia whose answers the test releases: grant() gives a stream with one fake track, deny() refuses. */
const pending: { grant: (tracks?: number) => FakeTrack[]; deny: () => void }[] = [];
let calls = 0;
const g = globalThis as unknown as Record<string, unknown>;
g.AudioContext = FakeAudioContext;
g.AudioWorkletNode = FakeAudioWorkletNode;
g.document = { baseURI: 'http://localhost/' };
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
  mediaDevices: {
    getUserMedia: () => {
      calls++;
      return new Promise((res, rej) => {
        pending.push({
          grant: (n = 1) => {
            const ts = Array.from({ length: n }, () => { const t: FakeTrack = { stopped: false, stops: 0, stop() { t.stopped = true; t.stops++; } }; return t; });
            res({ getTracks: () => ts });
            return ts;
          },
          deny: () => rej(Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' })),
        });
      });
    },
  },
} });

const { MicCapture } = await import('./audio');
const { runTurn } = await import('./turn');
type Phase = import('./turn').Phase;
let unhandled = 0;
process.on('unhandledRejection', () => { unhandled++; });
const tick = () => new Promise(r => setTimeout(r, 0));
const opts = { vad: false, hangoverMs: 500, maxMs: 20000 };
/** start() with a watchdog: a capture that never ends fails the test instead of hanging. */
const settle = <T>(p: Promise<T>, ms = 100) => Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`still pending after ${ms} ms`)), ms))]);

beforeEach(() => { nodeThrows = false; failAt = null; live.clear(); created.length = 0; openPorts = 0; pending.length = 0; resumes.length = 0; unhandled = 0; calls = 0; lastNode = null; Object.assign(graph, { sources: 0, nodes: 0, connects: 0, disconnects: 0 }); });

describe('MicCapture stopped while the permission prompt is open', () => {
  it('late grant after stop: the turn ends with stoppedBy abort, the late track is stopped, no graph is built', async () => {
    const cap = new MicCapture(opts);
    const p = cap.start();
    await tick();
    expect(pending.length).toBe(1);
    cap.stop('abort');
    const tracks = pending[0].grant();               // the user allows the microphone too late
    const r = await settle(p);
    expect(r.stoppedBy).toBe('abort');
    expect(r.pcm.length).toBe(0);
    expect(tracks.every(t => t.stopped)).toBe(true);
    expect(graph.sources).toBe(0);
    expect(graph.nodes).toBe(0);
    expect(graph.connects).toBe(0);
  });

  it('late refusal after stop: the turn ends quietly (no error), nothing is built', async () => {
    const cap = new MicCapture(opts);
    const p = cap.start();
    await tick();
    cap.stop('abort');
    pending[0].deny();
    const r = await settle(p);
    expect(r.stoppedBy).toBe('abort');
    expect(graph.sources + graph.nodes + graph.connects).toBe(0);
  });

  it('stop before start: the turn ends at once without asking for the microphone', async () => {
    const cap = new MicCapture(opts);
    cap.stop('abort');
    const r = await settle(cap.start());
    expect(r.stoppedBy).toBe('abort');
    expect(calls).toBe(0);
  });

  it('refusal without a stop is still reported as an error', async () => {
    const cap = new MicCapture(opts);
    const p = cap.start();
    await tick();
    pending[0].deny();
    await expect(settle(p)).rejects.toMatchObject({ name: 'NotAllowedError' });
    expect(graph.nodes).toBe(0);
  });

  it('after an aborted turn, a new normal turn records, stops and releases its own track', async () => {
    const first = new MicCapture(opts);
    const p1 = first.start();
    await tick();
    first.stop('abort');
    const oldTracks = pending[0].grant();
    await settle(p1);

    const cap = new MicCapture(opts);
    const p2 = cap.start();
    await tick();
    const tracks = pending[1].grant();
    await tick();
    expect(graph.sources).toBe(1);
    expect(graph.nodes).toBe(1);
    expect(tracks[0].stopped).toBe(false);          // microphone open while recording
    lastNode!.port.onmessage!({ data: new Float32Array(1600).fill(0.05) });   // 100 ms of synthetic signal
    cap.stop('manual');
    const r = await settle(p2);
    expect(r.stoppedBy).toBe('manual');
    expect(r.pcm.length).toBe(1600);
    expect(tracks[0].stopped).toBe(true);
    expect(graph.disconnects).toBeGreaterThan(0);
    expect(oldTracks[0].stopped).toBe(true);       // the aborted turn's late track stayed closed
  });
});

describe('MicCapture stopped while a setup step is never answered (MIC-STOP-PENDING)', () => {
  it('permission never answered: the stop ends the turn within 100 ms; a later grant closes only that turn\'s tracks', async () => {
    const cap = new MicCapture(opts);
    const p = cap.start();
    await tick();
    expect(pending.length).toBe(1);
    cap.stop('abort');                              // the prompt stays open
    const r = await settle(p);
    expect(r.stoppedBy).toBe('abort');
    expect(graph.sources + graph.nodes + graph.connects).toBe(0);
    const late = pending[0].grant();                // answered long after the turn ended
    await tick();
    expect(late.every(t => t.stopped)).toBe(true);
    expect(graph.sources + graph.nodes + graph.connects).toBe(0);
    expect(unhandled).toBe(0);
  });

  it('permission never answered, refused later: no error surfaces anywhere', async () => {
    const cap = new MicCapture(opts);
    const p = cap.start();
    await tick();
    cap.stop('abort');
    expect((await settle(p)).stoppedBy).toBe('abort');
    pending[0].deny();
    await tick(); await tick();
    expect(unhandled).toBe(0);
  });

  it('audio context resume never answered: the stop ends the turn, the microphone is never asked, a later resume failure is swallowed', async () => {
    fakeCtx!.state = 'suspended';
    const cap = new MicCapture(opts);
    const p = cap.start();
    await tick();
    expect(resumes.length).toBe(1);
    cap.stop('abort');
    expect((await settle(p)).stoppedBy).toBe('abort');
    resumes[0].fail();                              // fails after the stop
    await tick(); await tick();
    expect(unhandled).toBe(0);
    expect(calls).toBe(0);
    fakeCtx!.state = 'running';
  });

  it('audio context resume answered late (success): still no permission prompt for the stopped turn', async () => {
    fakeCtx!.state = 'suspended';
    const cap = new MicCapture(opts);
    const p = cap.start();
    await tick();
    cap.stop('abort');
    expect((await settle(p)).stoppedBy).toBe('abort');
    resumes[0].ok();
    await tick(); await tick();
    expect(calls).toBe(0);
    expect(graph.nodes).toBe(0);
  });
});

describe('interpreting turn (runTurn) stopped while the permission prompt is open', () => {
  function steps(capture: () => InstanceType<typeof MicCapture>, ac: AbortController) {
    const st = { phases: [] as Phase[], asr: 0, mt: 0, tts: 0, errors: [] as string[], wrapUps: 0, recorded: [] as number[] };
    const turn = runTurn({
      signal: ac.signal,
      setPhase: ph => st.phases.push(ph),
      newCapture: capture,
      afterCapture: async (r, stopped) => {          // fake recognition → translation → playback
        st.asr++; st.recorded.push(r.pcm.length); stopped();
        st.mt++; stopped();
        st.tts++;
      },
      onError: e => st.errors.push(e instanceof Error ? e.message : String(e)),
      wrapUp: async () => { st.wrapUps++; },
    });
    return { st, turn };
  }

  it('the screen returns to 대기 with no recognition, translation or playback; the next turn works; the old late grant does not touch it', async () => {
    // Turn 1: the prompt stays open, the user presses "통역 중단" (stopAll: capture stop, then the turn signal).
    let cap1!: InstanceType<typeof MicCapture>;
    const ac1 = new AbortController();
    const t1 = steps(() => (cap1 = new MicCapture(opts)), ac1);
    await tick();
    expect(t1.st.phases).toEqual(['listening']);
    cap1.stop('abort'); ac1.abort();
    await settle(t1.turn);
    expect(t1.st.phases.at(-1)).toBe('idle');
    expect([t1.st.asr, t1.st.mt, t1.st.tts]).toEqual([0, 0, 0]);
    expect(t1.st.errors).toEqual(['중단됨']);         // shown as a stop, not as an error box
    expect(t1.st.wrapUps).toBe(1);

    // Turn 2 starts while turn 1's prompt is still unanswered.
    let cap2!: InstanceType<typeof MicCapture>;
    const t2 = steps(() => (cap2 = new MicCapture(opts)), new AbortController());
    await tick();
    expect(pending.length).toBe(2);
    const newTracks = pending[1].grant();
    await tick();
    expect(graph.sources).toBe(1);

    // Turn 1's prompt is answered now: only turn 1's tracks are closed.
    const oldTracks = pending[0].grant();
    await tick();
    expect(oldTracks.every(t => t.stopped)).toBe(true);
    expect(newTracks[0].stopped).toBe(false);
    expect(graph.sources).toBe(1);
    expect(graph.nodes).toBe(1);

    lastNode!.port.onmessage!({ data: new Float32Array(1600).fill(0.05) });
    cap2.stop('manual');
    await settle(t2.turn);
    expect(t2.st.recorded).toEqual([1600]);         // turn 2's own recording, untouched by turn 1
    expect([t2.st.asr, t2.st.mt, t2.st.tts]).toEqual([1, 1, 1]);
    expect(t2.st.errors).toEqual([]);
    expect(t2.st.phases.at(-1)).toBe('idle');
    expect(newTracks[0].stopped).toBe(true);
    expect([t1.st.asr, t1.st.mt, t1.st.tts]).toEqual([0, 0, 0]);
    expect(unhandled).toBe(0);
  });

  it('turn stopped while the prompt is open and refused later: 대기, no pipeline calls, no error', async () => {
    let cap!: InstanceType<typeof MicCapture>;
    const ac = new AbortController();
    const t = steps(() => (cap = new MicCapture(opts)), ac);
    await tick();
    cap.stop('abort'); ac.abort();
    await settle(t.turn);
    pending[0].deny();
    await tick(); await tick();
    expect(t.st.phases).toEqual(['listening', 'idle']);
    expect(t.st.asr + t.st.mt + t.st.tts).toBe(0);
    expect(t.st.errors).toEqual(['중단됨']);
    expect(unhandled).toBe(0);
  });
});

describe('permission granted and stop pressed at almost the same moment (a0a6540 review)', () => {
  // GPT review on a0a6540: grant, then 3 microtask turns, then stop('abort') gave stoppedBy 'abort' with a graph built
  // and the track never stopped. Sweep the stop across every microtask boundary after the grant, so whichever step the
  // stop lands on, the stream is closed exactly once and nothing stays connected.
  it.each(Array.from({ length: 13 }, (_, n) => n))('stop %i microtask turns after the grant: the track is stopped exactly once, no live graph', async n => {
    const cap = new MicCapture(opts);
    const p = cap.start();
    await tick();
    const tracks = pending[0].grant();
    for (let i = 0; i < n; i++) await Promise.resolve();
    cap.stop('abort');
    const r = await settle(p);
    await tick();
    expect(r.stoppedBy).toBe('abort');
    expect(tracks[0].stops).toBe(1);
    // Either the graph was never built, or it was built before the stop and the stop took it down again.
    if (graph.sources > 0) expect(graph.disconnects).toBeGreaterThan(0);
    expect(unhandled).toBe(0);
  });

  it('the exact case from the review (3 turns): no graph, the track stopped once', async () => {
    const cap = new MicCapture(opts);
    const p = cap.start();
    await tick();
    const tracks = pending[0].grant();
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    cap.stop('abort');
    const r = await settle(p);
    expect(r.stoppedBy).toBe('abort');
    expect(tracks[0].stops).toBe(1);
    expect(graph.sources + graph.nodes).toBe(0);
  });

  it('after such a stop, the next normal turn records with its own track', async () => {
    const first = new MicCapture(opts);
    const p1 = first.start();
    await tick();
    const old = pending[0].grant();
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    first.stop('abort');
    await settle(p1);
    const cap = new MicCapture(opts);
    const p2 = cap.start();
    await tick();
    const tracks = pending[1].grant();
    await tick();
    expect(graph.sources).toBe(1);
    lastNode!.port.onmessage!({ data: new Float32Array(1600).fill(0.05) });
    cap.stop('manual');
    const r = await settle(p2);
    expect(r.pcm.length).toBe(1600);
    expect(tracks[0].stops).toBe(1);
    expect(old[0].stops).toBe(1);
  });
});

describe('MIC-TRACK-CLEANUP (PR #5 review on a0a6540): every track of a stopped or failed capture is closed', () => {
  it('(1) a two-track stream granted, then stop after 3 queueMicrotask turns: abort, both tracks stopped once, no live graph', async () => {
    const cap = new MicCapture(opts);
    const p = cap.start();
    await tick();
    const tracks = pending[0].grant(2);
    await new Promise<void>(r => queueMicrotask(() => queueMicrotask(() => queueMicrotask(r))));
    cap.stop('abort');
    const r = await settle(p);
    expect(r.stoppedBy).toBe('abort');
    expect(tracks.map(t => t.stops)).toEqual([1, 1]);
    // At this timing the graph may already be built when the stop comes; then the stop must take it down again.
    if (graph.sources > 0) expect(graph.disconnects).toBeGreaterThan(0);
  });

  it.each(Array.from({ length: 13 }, (_, n) => n))('(1) two tracks, stop %i microtask turns after the grant: each track stopped exactly once, no live graph', async n => {
    const cap = new MicCapture(opts);
    const p = cap.start();
    await tick();
    const tracks = pending[0].grant(2);
    for (let i = 0; i < n; i++) await Promise.resolve();
    cap.stop('abort');
    expect((await settle(p)).stoppedBy).toBe('abort');
    await tick();
    expect(tracks.map(t => t.stops)).toEqual([1, 1]);
    if (graph.sources > 0) expect(graph.disconnects).toBeGreaterThan(0);
  });

  it('(2) the worklet node fails after the grant: the original error reaches the caller, both tracks are closed, the source is disconnected', async () => {
    nodeThrows = true;
    const cap = new MicCapture(opts);
    const p = cap.start();
    await tick();
    const tracks = pending[0].grant(2);
    await expect(settle(p)).rejects.toMatchObject({ name: 'InvalidStateError', message: 'worklet node failed' });
    expect(tracks.map(t => t.stops)).toEqual([1, 1]);
    expect(graph.sources).toBe(1);                  // the source had been created…
    expect(graph.disconnects).toBeGreaterThan(0);   // …and is taken down again
    cap.stop('abort');                              // a later stop changes nothing and closes nothing twice
    await tick();
    expect(tracks.map(t => t.stops)).toEqual([1, 1]);
    expect(unhandled).toBe(0);
  });

  it('(2) in a turn: the failure is shown as an error, the screen returns to 대기, no recognition/translation/playback', async () => {
    nodeThrows = true;
    const st = { phases: [] as Phase[], calls: 0, errors: [] as string[] };
    const turn = runTurn({
      signal: new AbortController().signal,
      setPhase: ph => st.phases.push(ph),
      newCapture: () => new MicCapture(opts),
      afterCapture: async () => { st.calls++; },
      onError: e => st.errors.push(e instanceof Error ? e.message : String(e)),
    });
    await tick();
    const tracks = pending[0].grant(2);
    await settle(turn);
    expect(st.errors).toEqual(['worklet node failed']);
    expect(st.phases).toEqual(['listening', 'idle']);
    expect(st.calls).toBe(0);
    expect(tracks.every(t => t.stops === 1)).toBe(true);
  });

  it('after both failures, the next normal turn records with its own tracks and closes them once', async () => {
    const a = new MicCapture(opts);
    const pa = a.start();
    await tick();
    const ta = pending[0].grant(2);
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    a.stop('abort');
    await settle(pa);
    nodeThrows = true;
    const b = new MicCapture(opts);
    const pb = b.start();
    await tick();
    const tb = pending[1].grant(2);
    await settle(pb).catch(() => {});
    const c = new MicCapture(opts);
    const pc = c.start();
    await tick();
    const tc = pending[2].grant(2);
    await tick();
    expect(graph.nodes).toBe(1);                    // only the normal turn's node exists
    expect(tc.map(t => t.stops)).toEqual([0, 0]);   // open while recording
    lastNode!.port.onmessage!({ data: new Float32Array(1600).fill(0.05) });
    c.stop('manual');
    const r = await settle(pc);
    expect(r.pcm.length).toBe(1600);
    expect([...ta, ...tb, ...tc].map(t => t.stops)).toEqual([1, 1, 1, 1, 1, 1]);
  });
});

describe('MIC-GRAPH-CLEANUP (PR #5 review on cc8a714): a capture leaves no connection of its graph behind', () => {
  async function recording() {
    const cap = new MicCapture(opts);
    const p = cap.start();
    await tick();
    const tracks = pending[pending.length - 1].grant(2);
    await tick();
    return { cap, p, tracks };
  }
  const expectAllTakenDown = () => {
    expect([...live]).toEqual([]);                          // no source→worklet, worklet→gain or gain→destination left
    expect(openPorts).toBe(0);
    for (const n of created) expect(n.disconnects).toBe(1); // every node this capture created, disconnected once
  };

  it('normal stop after recording: the mute gain → destination link is gone too, tracks stopped once', async () => {
    const { cap, p, tracks } = await recording();
    expect(created.map(n => n.kind)).toEqual(['source', 'worklet', 'gain']);
    expect(live.size).toBe(3);                              // source→worklet→gain→destination while recording
    lastNode!.port.onmessage!({ data: new Float32Array(1600).fill(0.05) });
    cap.stop('manual');
    const r = await settle(p);
    expect(r.pcm.length).toBe(1600);
    expectAllTakenDown();
    expect(tracks.map(t => t.stops)).toEqual([1, 1]);
  });

  it('"통역 중단" while recording: everything taken down, a second stop changes nothing', async () => {
    const { cap, p, tracks } = await recording();
    cap.stop('abort');
    expect((await settle(p)).stoppedBy).toBe('abort');
    cap.stop('abort');
    expectAllTakenDown();
    expect(tracks.map(t => t.stops)).toEqual([1, 1]);
  });

  it.each(['source-connect', 'gain', 'worklet-connect', 'gain-to-destination'] as const)(
    'initialisation fails at %s after the grant: the original error is kept, every node already made is taken down', async where => {
      failAt = where;
      const cap = new MicCapture(opts);
      const p = cap.start();
      await tick();
      const tracks = pending[0].grant(2);
      await expect(settle(p)).rejects.toMatchObject({ message: `${where} failed`, name: 'InvalidStateError' });
      cap.stop('abort');                                    // a later stop closes nothing twice
      await tick();
      expectAllTakenDown();
      expect(tracks.map(t => t.stops)).toEqual([1, 1]);
      expect(unhandled).toBe(0);
    });

  it('worklet node constructor fails: the source made before it is taken down, the original error is kept', async () => {
    nodeThrows = true;
    const cap = new MicCapture(opts);
    const p = cap.start();
    await tick();
    const tracks = pending[0].grant(2);
    await expect(settle(p)).rejects.toMatchObject({ message: 'worklet node failed' });
    expect(created.map(n => n.kind)).toEqual(['source']);
    expectAllTakenDown();
    expect(tracks.map(t => t.stops)).toEqual([1, 1]);
  });

  it('after a failed and a stopped capture, the next normal turn records and also leaves nothing connected', async () => {
    failAt = 'gain-to-destination';
    const a = new MicCapture(opts);
    const pa = a.start();
    await tick();
    const ta = pending[0].grant(2);
    await settle(pa).catch(() => {});
    const b = await recording();
    b.cap.stop('abort');
    await settle(b.p);
    created.length = 0;                                     // look at the next turn's own nodes only
    const c = await recording();
    expect(live.size).toBe(3);
    lastNode!.port.onmessage!({ data: new Float32Array(1600).fill(0.05) });
    c.cap.stop('manual');
    expect((await settle(c.p)).pcm.length).toBe(1600);
    expectAllTakenDown();
    expect([...ta, ...b.tracks, ...c.tracks].map(t => t.stops)).toEqual([1, 1, 1, 1, 1, 1]);
  });
});
