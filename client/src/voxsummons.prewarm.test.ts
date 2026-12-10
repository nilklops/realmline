import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SUMMON_TYPES } from './master';
import type { IdleScheduler } from './voxsummons';

/** a fresh voxsummons module: its model cache starts empty */
let V: typeof import('./voxsummons');
beforeEach(async () => {
  vi.resetModules();
  V = await import('./voxsummons');
});

/** a hand-run idle scheduler: run() fires the pending callbacks one at a time */
function fakeIdle() {
  let next = 1;
  const pending = new Map<number, () => void>();
  const sched: IdleScheduler = {
    request: (cb) => {
      pending.set(next, cb);
      return next++;
    },
    cancel: (h) => void pending.delete(h),
  };
  const runOne = () => {
    const [h, cb] = pending.entries().next().value!;
    pending.delete(h);
    cb();
  };
  const run = () => {
    let n = 0;
    for (; pending.size; n++) runOne();
    return n;
  };
  return { sched, run, runOne, pending };
}

const keys = SUMMON_TYPES.flatMap((id) => [0, 1].flatMap((team) => [false, true].map((coarse) => ({ id, team, coarse }))));
const cached = () => keys.filter((k) => V.summonModelCached(k.id, k.team, k.coarse));

describe('prewarmSummonModels', { timeout: 60_000 }, () => {
  it('builds every summon × team × fine/coarse, one per idle callback, then reports done; summonModel then returns the cached model', () => {
    const f = fakeIdle();
    let done = 0;
    V.prewarmSummonModels(f.sched, () => done++);
    expect(cached()).toEqual([]);
    f.runOne();
    expect(cached()).toEqual([{ id: SUMMON_TYPES[0], team: 0, coarse: false }]); // fine models first
    expect(f.pending.size).toBe(1);
    expect(f.run()).toBe(keys.length - 1);
    expect(done).toBe(1);
    for (const k of keys) {
      expect(V.summonModelCached(k.id, k.team, k.coarse), `${k.id} ${k.team} ${k.coarse}`).toBe(true);
      const t = performance.now();
      const a = V.summonModel(k.id, k.team, k.coarse);
      expect(performance.now() - t).toBeLessThan(5); // no build
      expect(V.summonModel(k.id, k.team, k.coarse)).toBe(a);
    }
  });

  it('cancel (game over) drops the pending work: nothing more is built and done never comes', () => {
    const f = fakeIdle();
    let done = 0;
    const p = V.prewarmSummonModels(f.sched, () => done++);
    f.runOne();
    p.cancel();
    expect(f.run()).toBe(0);
    expect(cached().length).toBe(1);
    expect(done).toBe(0);
  });

  it('finishNow (a war already Active at join) builds the rest at once, leaves no idle work and reports done once', () => {
    const f = fakeIdle();
    let done = 0;
    const p = V.prewarmSummonModels(f.sched, () => done++);
    f.runOne();
    p.finishNow();
    p.finishNow();
    expect(f.pending.size).toBe(0);
    expect(cached().length).toBe(keys.length);
    expect(done).toBe(1);
  });
});
