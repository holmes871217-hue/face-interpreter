// Regression tests for the diagnostic comparison (synthetic numbers only).
import { describe, expect, it } from 'vitest';
import { compareTraces, type DiagCompare } from './diag';
import type { EngineDiagEvent } from './tts';

const P = (ids = 11, cond = 22): EngineDiagEvent => ({ k: 'p', slot: 0, rows: 3, ids, cond });
/** A frame with one top-2 entry and one sum per codebook (values derived from the ids so equal ids give equal scores). */
const F = (row: number, ids: number[], probe = -1): EngineDiagEvent => ({
  k: 'f', row, ids, probe,
  top: ids.flatMap(v => [v, 10 + v / 100, v + 1, 9 + v / 100]),
  sum: ids.map(v => v * 0.5),
});
const trace = (): EngineDiagEvent[] => [P(), F(3, [5, 6, 7]), F(4, [8, 9, 10], 2), F(5, [1, 2, 3], 3)];
const clone = (t: EngineDiagEvent[]) => JSON.parse(JSON.stringify(t)) as EngineDiagEvent[];
const key = (c: DiagCompare) => ({ same: c.same, stage: c.stage, kind: c.kind, frame: c.frame, codebook: c.codebook });

describe('compareTraces', () => {
  it('identical traces are the same', () => {
    const c = compareTraces(trace(), trace());
    expect(c.same).toBe(true);
    expect(c.stage).toBeNull();
    expect(c.total).toBe(4);
  });

  // GPT review on PR #5: ids [1] vs [1, 2] was reported as the same.
  it('frame ids of different length differ, in both directions', () => {
    const a = [F(3, [1])], b = [F(3, [1, 2])];
    // the frames' top/sum shapes match their ids, so this also exercises the shape check; force equal shapes too
    const bSameShape: EngineDiagEvent[] = [{ ...(b[0] as Extract<EngineDiagEvent, { k: 'f' }>), top: (a[0] as Extract<EngineDiagEvent, { k: 'f' }>).top, sum: (a[0] as Extract<EngineDiagEvent, { k: 'f' }>).sum }];
    for (const [x, y] of [[a, bSameShape], [bSameShape, a]]) {
      const c = compareTraces(x, y);
      expect(c.same).toBe(false);
      expect(c.kind).toBe('ids');
      expect(c.stage).toBe(1);
      expect(c.codebook).toBe(1);
    }
  });

  it('frames whose summaries have a different number of values differ (shape), in both directions', () => {
    for (const [x, y] of [[[F(3, [1])], [F(3, [1, 2])]], [[F(3, [1, 2])], [F(3, [1])]]]) {
      const c = compareTraces(x, y);
      expect(c.same).toBe(false);
      expect(c.kind).toBe('shape');
      expect(c.stage).toBe(1);
    }
  });

  it('traces of different length differ at the first missing stage, in both directions', () => {
    const a = trace(), b = trace().slice(0, 2);
    for (const [x, y] of [[a, b], [b, a]]) {
      const c = compareTraces(x, y);
      expect(c.same).toBe(false);
      expect(c.kind).toBe('length');
      expect(c.stage).toBe(3);
      expect(c.total).toBe(4);
    }
  });

  it('an empty trace against a non-empty one differs at stage 1', () => {
    for (const [x, y] of [[[], trace()], [trace(), []]] as EngineDiagEvent[][][]) {
      const c = compareTraces(x, y);
      expect(c).toMatchObject({ same: false, stage: 1, kind: 'length' });
    }
    expect(compareTraces([], []).same).toBe(true);
  });

  it('locates a changed id, prefill, probe and event kind', () => {
    let b = clone(trace()); (b[2] as Extract<EngineDiagEvent, { k: 'f' }>).ids[1] = 99;
    expect(key(compareTraces(trace(), b))).toEqual({ same: false, stage: 3, kind: 'ids', frame: 4, codebook: 1 });
    b = clone(trace()); (b[0] as Extract<EngineDiagEvent, { k: 'p' }>).cond = 23;
    expect(compareTraces(trace(), b)).toMatchObject({ same: false, stage: 1, kind: 'prefill' });
    b = clone(trace()); (b[3] as Extract<EngineDiagEvent, { k: 'f' }>).probe = 4;
    expect(compareTraces(trace(), b)).toMatchObject({ same: false, stage: 4, kind: 'probe', frame: 5 });
    b = clone(trace()); b[1] = P();
    expect(compareTraces(trace(), b)).toMatchObject({ same: false, stage: 2, kind: 'length' });
    b = clone(trace()); (b[1] as Extract<EngineDiagEvent, { k: 'f' }>).row = 9;
    expect(compareTraces(trace(), b)).toMatchObject({ same: false, stage: 2, kind: 'ids' });
  });

  it('score drift alone keeps the traces the same but is reported', () => {
    const b = clone(trace()); (b[2] as Extract<EngineDiagEvent, { k: 'f' }>).top[1] += 0.5;
    const c = compareTraces(trace(), b);
    expect(c.same).toBe(true);
    expect(c.driftStage).toBe(3);
    expect(c.maxDrift).toBeCloseTo(0.5, 6);
    // drift below the tolerance (rounding) is not reported
    const d = clone(trace()); (d[2] as Extract<EngineDiagEvent, { k: 'f' }>).top[1] += 0.001;
    expect(compareTraces(trace(), d).driftStage).toBeNull();
  });

  it('is symmetric: swapping the traces finds the same stage and kind', () => {
    const muts: ((t: EngineDiagEvent[]) => void)[] = [
      t => { (t[1] as Extract<EngineDiagEvent, { k: 'f' }>).ids.push(4); },
      t => { (t[1] as Extract<EngineDiagEvent, { k: 'f' }>).ids.pop(); },
      t => { (t[2] as Extract<EngineDiagEvent, { k: 'f' }>).top.push(1, 2, 3, 4); },
      t => { (t[3] as Extract<EngineDiagEvent, { k: 'f' }>).sum.pop(); },
      t => { t.pop(); },
      t => { t.push(F(6, [1, 1, 1])); },
      t => { (t[0] as Extract<EngineDiagEvent, { k: 'p' }>).ids = 12; },
    ];
    for (const m of muts) {
      const b = clone(trace()); m(b);
      const ab = compareTraces(trace(), b), ba = compareTraces(b, trace());
      expect(ab.same).toBe(false);
      expect([ba.stage, ba.kind]).toEqual([ab.stage, ab.kind]);
    }
  });
});
