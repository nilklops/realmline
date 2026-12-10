import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { BOX_LEN, Btn, PAGE_M, PAGE_N, Predictor, S, STATE_LEN, type SimApi, loadSim } from './predict';

// Written by `go test ./sim` (TestWriteFixture): the same world, params and
// inputs as the Go determinism test, with the expected body as float32 bits.
interface Fixture {
  buttons: Record<string, number>;
  tuningJSON: string;
  configJSON: string;
  n: number;
  size: number;
  cell: number;
  heightBits: number[];
  boxes: { Min: number[]; Max: number[]; ID: number }[];
  start: number[];
  inputs: [number, number, number][];
  every: number;
  checkpoints: number[][];
  final: number[];
  /** M14: the body then rides with gear mods (bits: speedMul rooted noStep rideSpeed rideAccel rideTurn) */
  ride: { start: number[]; inputs: [number, number, number][]; every: number; checkpoints: number[][]; final: number[]; mods: number[] };
}

const fx: Fixture = JSON.parse(readFileSync(new URL('./testdata/sim-fixture.json', import.meta.url), 'utf8'));

const fromBits = (bits: number[]) => new Float32Array(new Uint32Array(bits).buffer);
const toBits = (f: Float32Array) => [...new Uint32Array(f.buffer.slice(f.byteOffset, f.byteOffset + f.byteLength))];

let api: SimApi;

beforeAll(async () => {
  // wasm_exec.js is a classic script defining globalThis.Go.
  new Function(readFileSync(new URL('../public/wasm_exec.js', import.meta.url), 'utf8'))();
  api = await loadSim(readFileSync(new URL('../public/sim.wasm', import.meta.url)));
});

describe('predict (sim.wasm)', () => {
  it('button bits match Go', () => {
    const ts = Object.fromEntries(Object.entries(Btn).map(([k, v]) => ['Btn' + k, v]));
    expect(ts).toEqual(fx.buttons);
  });

  it('replays the Go fixture bit-exactly', () => {
    expect(api.simInit(fromBits(fx.heightBits), fx.n, fx.size, fx.cell, fx.tuningJSON, fx.configJSON)).toBeNull();
    const boxes = new Float32Array(fx.boxes.length * BOX_LEN);
    fx.boxes.forEach((b, i) => {
      boxes.set(fromBits([...b.Min, ...b.Max]), i * BOX_LEN);
      boxes[i * BOX_LEN + 6] = b.ID;
    });
    expect(api.simSetBoxes(boxes)).toBeNull();

    const p = new Predictor(api);
    expect(fx.start.length).toBe(STATE_LEN);
    p.state.set(fromBits(fx.start));
    const yp = new Float32Array(2);
    fx.inputs.forEach(([buttons, yawBits, pitchBits], i) => {
      yp.set(fromBits([yawBits, pitchBits]));
      p.step(buttons, yp[0], yp[1]);
      if ((i + 1) % fx.every === 0) expect(toBits(p.state), `tick ${i + 1}`).toEqual(fx.checkpoints[(i + 1) / fx.every - 1]);
    });
    expect(toBits(p.state)).toEqual(fx.final);

    // M14: riding with gear multipliers, ending with a press of Mount (off)
    const r = fx.ride, m = fromBits(r.mods);
    const mods = { speedMul: m[0], rooted: false, noStep: false, ride: { speed: m[3], accel: m[4], turn: m[5] } };
    p.state.set(fromBits(r.start));
    expect(p.state[S.Mounted]).toBe(1);
    r.inputs.forEach(([buttons, yawBits, pitchBits], i) => {
      yp.set(fromBits([yawBits, pitchBits]));
      p.step(buttons, yp[0], yp[1], mods);
      if ((i + 1) % r.every === 0) expect(toBits(p.state), `ride tick ${i + 1}`).toEqual(r.checkpoints[(i + 1) / r.every - 1]);
    });
    expect(toBits(p.state)).toEqual(r.final);
    expect(p.state[S.Mounted]).toBe(0);
  });

  it('reports errors as strings', () => {
    expect(api.simInit(new Float32Array(3), 2, 2, 2, '{}', '{}')).toMatch(/n\*n/);
    expect(api.simSetBoxes(new Float32Array(5))).toMatch(/7 floats/);
    expect(api.simSetPage(0, 0, null)).toMatch(/simInitWorld/);
    expect(api.simInitWorld(10, 0, 5, 100, fx.tuningJSON, fx.configJSON)).toMatch(/x0 < x1/);
  });

  // Open world: a 2×2-page world over [0, 512]² steps bit for bit like the same samples as one 513² grid
  // (sim/pages_test.go proves it in Go; this checks the wasm API carries pages and bounds through).
  it('a paged world steps like the big grid', () => {
    const n = 2 * PAGE_M + 1;
    const big = new Float32Array(n * n);
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) big[j * n + i] = 5 * Math.sin(i * 0.05) * Math.cos(j * 0.04) + (i > 256 ? (i - 256) * 0.3 : 0);
    }
    const run = (): number[][] => {
      const p = new Predictor(api);
      p.state.set([250, big[255 * n + 250], 250, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0]);
      const out: number[][] = [];
      for (let t = 0; t < 600; t++) {
        p.step(Btn.Fwd | (t % 50 === 0 ? Btn.Jump : 0), -1.2 - (t >> 7) * 0.9, 0);
        if (t % 20 === 0) out.push(toBits(p.state));
      }
      return out;
    };
    expect(api.simInit(big, n, n - 1, 1, fx.tuningJSON, fx.configJSON)).toBeNull();
    expect(api.simHasPages(10, 10, 5)).toBe(true); // unpaged
    const want = run();

    expect(api.simInitWorld(0, 0, 2 * PAGE_M, 2 * PAGE_M, fx.tuningJSON, fx.configJSON)).toBeNull();
    expect(api.simHasPages(250, 250, 4)).toBe(false);
    for (let pj = 0; pj < 2; pj++) {
      for (let pi = 0; pi < 2; pi++) {
        const h = new Float32Array(PAGE_N * PAGE_N);
        for (let jj = 0; jj < PAGE_N; jj++) for (let ii = 0; ii < PAGE_N; ii++) h[jj * PAGE_N + ii] = big[(pj * PAGE_M + jj) * n + pi * PAGE_M + ii];
        expect(api.simSetPage(pi, pj, h)).toBeNull();
      }
    }
    expect(api.simHasPages(250, 250, 40)).toBe(true);
    expect(api.simSetPage(2, 0, new Float32Array(PAGE_N * PAGE_N))).toMatch(/outside/);
    expect(api.simSetPage(0, 0, new Float32Array(5))).toMatch(/257/);
    expect(run()).toEqual(want);
    expect(api.simSetPage(1, 1, null)).toBeNull();
    expect(api.simHasPages(250, 250, 40)).toBe(false);
    expect(api.simHasPages(100, 100, 40)).toBe(true);
  });
});

import { NORMAL_MODS } from './predict';
import { Reconciler } from './reconcile';
import { ModNoStep, ModRooted, modsFromSnapshot } from './protocol';

// Prediction must follow the snapshot's speedMul/modFlags (a summon's speed, Unsummon rooting).
describe('prediction mods from the snapshot (sim.wasm)', () => {
  const settled = (): Float32Array => {
    expect(api.simInit(fromBits(fx.heightBits), fx.n, fx.size, fx.cell, fx.tuningJSON, fx.configJSON)).toBeNull();
    expect(api.simSetBoxes(new Float32Array(0))).toBeNull();
    const p = new Predictor(api);
    p.state.set(fromBits(fx.start));
    p.step(0, 0, 0);
    return Float32Array.from(p.state);
  };
  const ticks = (rec: Reconciler, buttons: number, n: number) => { for (let i = 0; i < n; i++) rec.push(buttons, 0.3, 0, 0, 0, 0); };
  const moved = (a: Float32Array, b: Float32Array) => Math.hypot(a[S.X] - b[S.X], a[S.Z] - b[S.Z]);

  it('speedMul 2.35 + NoStep: 30 ticks match simStep with the same Mods', () => {
    const start = settled();
    const snapMods = modsFromSnapshot({ modFlags: ModNoStep, speedMul: 2.35 });
    const rec = new Reconciler(api);
    rec.onSnapshot(1, 0, start, snapMods, false);
    ticks(rec, Btn.Fwd, 30);
    const ref = new Predictor(api);
    ref.state.set(start);
    for (let i = 0; i < 30; i++) ref.step(Btn.Fwd, 0.3, 0, { speedMul: 2.35, rooted: false, noStep: true });
    expect(toBits(rec.pred.state)).toEqual(toBits(ref.state));
    // and it is really faster than on foot
    const foot = new Reconciler(api);
    foot.onSnapshot(1, 0, start, NORMAL_MODS, false);
    ticks(foot, Btn.Fwd, 30);
    expect(moved(rec.pred.state, start)).toBeGreaterThan(moved(foot.pred.state, start) * 2);
  });

  it('a step button does not step while NoStep', () => {
    const start = settled();
    const rec = new Reconciler(api);
    rec.onSnapshot(1, 0, start, modsFromSnapshot({ modFlags: ModNoStep, speedMul: 2.35 }), false);
    ticks(rec, Btn.StepL, 30);
    expect(moved(rec.pred.state, start)).toBeLessThan(0.01);
    const free = new Reconciler(api);
    free.onSnapshot(1, 0, start, NORMAL_MODS, false);
    ticks(free, Btn.StepL, 30);
    expect(moved(free.pred.state, start)).toBeGreaterThan(0.5); // control: the step does move without NoStep
  });

  it('an Unsummon snapshot (Rooted) keeps the predicted body in place', () => {
    const start = settled();
    const rec = new Reconciler(api);
    const me = { modFlags: ModRooted, speedMul: 2.35 };
    rec.onSnapshot(1, 0, start, modsFromSnapshot(me), false);
    ticks(rec, Btn.Fwd | Btn.Left, 30);
    expect(moved(rec.pred.state, start)).toBeLessThan(0.01);
  });
});
