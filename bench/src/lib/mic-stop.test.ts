// GPT review on b635be1: stop('abort') while getUserMedia is still pending, then a late permission answer.
// The turn must end, a late microphone must be closed at once and no audio graph may be built.
// Fake devices only: fake getUserMedia (answers held by the test), fake tracks, fake AudioContext/AudioWorkletNode.
// No real microphone, no user data.
import { beforeEach, describe, expect, it } from 'vitest';

interface FakeTrack { stopped: boolean; stop(): void }
const graph = { sources: 0, nodes: 0, connects: 0, disconnects: 0 };
let lastNode: { port: { onmessage: ((e: { data: Float32Array }) => void) | null; close(): void } } | null = null;

class FakeAudioContext {
  state = 'running';
  sampleRate = 16000;
  currentTime = 0;
  destination = {};
  audioWorklet = { addModule: async () => {} };
  async resume() {}
  createMediaStreamSource() { graph.sources++; return { connect() { graph.connects++; }, disconnect() { graph.disconnects++; } }; }
  createGain() { return { gain: { value: 1 }, connect(x: unknown) { graph.connects++; return x; } }; }
}
class FakeAudioWorkletNode {
  port = { onmessage: null as ((e: { data: Float32Array }) => void) | null, close() {} };
  constructor() { graph.nodes++; lastNode = this; }
  connect(x: unknown) { graph.connects++; return x; }
  disconnect() { graph.disconnects++; }
}

/** getUserMedia whose answers the test releases: grant() gives a stream with one fake track, deny() refuses. */
const pending: { grant: () => FakeTrack[]; deny: () => void }[] = [];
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
          grant: () => { const t: FakeTrack = { stopped: false, stop() { t.stopped = true; } }; res({ getTracks: () => [t] }); return [t]; },
          deny: () => rej(Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' })),
        });
      });
    },
  },
} });

const { MicCapture } = await import('./audio');
const tick = () => new Promise(r => setTimeout(r, 0));
const opts = { vad: false, hangoverMs: 500, maxMs: 20000 };
/** start() with a watchdog: a capture that never ends fails the test instead of hanging. */
const settle = <T>(p: Promise<T>, ms = 100) => Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`still pending after ${ms} ms`)), ms))]);

beforeEach(() => { pending.length = 0; calls = 0; lastNode = null; Object.assign(graph, { sources: 0, nodes: 0, connects: 0, disconnects: 0 }); });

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
