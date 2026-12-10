import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { Btn, NORMAL_MODS, Predictor, S, type SimApi, loadSim } from './predict';
import { Reconciler } from './reconcile';
import { TUNING } from './master';

// The real sim.wasm: a client Reconciler against a "server" Predictor that
// applies the same records later, as the Task 7 game loop does.

let api: SimApi;

beforeAll(async () => {
  new Function(readFileSync(new URL('../public/wasm_exec.js', import.meta.url), 'utf8'))();
  api = await loadSim(readFileSync(new URL('../public/sim.wasm', import.meta.url)));
  // 128 m square, 2 m cells: a gentle hill plus a 1 m crate.
  const n = 65, cell = 2;
  const h = new Float32Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) h[j * n + i] = 3 * Math.sin(i / 9) * Math.cos(j / 11) + 4;
  const cfg = JSON.parse(readFileSync(new URL('./testdata/sim-fixture.json', import.meta.url), 'utf8'));
  expect(api.simInit(h, n, (n - 1) * cell, cell, JSON.stringify(TUNING), cfg.configJSON)).toBeNull();
  expect(api.simSetBoxes(new Float32Array([70, 0, 60, 74, 6, 64, 1]))).toBeNull();
});

const dist = (a: Float32Array, b: Float32Array) => Math.hypot(a[S.X] - b[S.X], a[S.Y] - b[S.Y], a[S.Z] - b[S.Z]);

function script(i: number): [number, number] {
  // walk, turn, jump, step, walk into the crate
  const yaw = 0.4 + 0.01 * i;
  let b = Btn.Fwd;
  if (i % 37 === 5) b |= Btn.Jump;
  if (i % 53 === 20) b = Btn.StepL;
  if (i % 41 === 30) b |= Btn.Right;
  return [b, yaw];
}

describe('predict reconcile (sim.wasm)', () => {
  it('matches the server within 1 cm after an ack that is 3 inputs late', () => {
    const server = new Predictor(api);
    const start = new Float32Array([60, 0, 70, 0, 0, 0, 0, 0, 0, 0, 0]);
    // settle on the ground
    server.state.set(start);
    server.step(0, 0, 0);
    const client = new Reconciler(api);
    client.onSnapshot(1, 0, server.state, NORMAL_MODS, false);

    const slowed = { speedMul: 0.7, rooted: false, noStep: false };
    let applied = 0;
    for (let i = 1; i <= 240; i++) {
      const [b, yaw] = script(i);
      client.push(b, yaw, 0, 0, 0, 0);
      // the server runs 3 records behind the client
      if (i > 3) {
        applied++;
        const [sb, syaw] = script(applied);
        // the server knows things the client could not predict: a slow from
        // record 100 and a dash (EvMove) that moves the body 6 m at record 150
        const mods = applied >= 100 ? slowed : NORMAL_MODS;
        if (applied === 150) server.state[S.X] += 6;
        server.step(sb, syaw, 0, mods);
        if (applied % 2 === 0 || i === 240) {
          const before = client.pred.state.slice();
          // the snapshot carries the mods the server used
          client.onSnapshot(1 + applied, applied, server.state, mods, false);
          if (applied === 150) expect(dist(before, client.pred.state)).toBeGreaterThan(5); // the dash was really unpredicted
        }
      }
    }
    expect(client.pending.length).toBe(3);
    // the server catches up with the last 3 records
    while (applied < 240) {
      applied++;
      const [sb, syaw] = script(applied);
      server.step(sb, syaw, 0, slowed);
    }
    expect(dist(client.pred.state, server.state)).toBeLessThan(0.01);
  });

  it('ignores an older snapshot that arrives late', () => {
    const p = new Predictor(api);
    p.state.set([50, 0, 50, 0, 0, 0, 0, 0, 0, 0, 0]);
    p.step(0, 0, 0);
    const c = new Reconciler(api);
    expect(c.onSnapshot(10, 0, p.state, NORMAL_MODS, false)).toBe(true);
    for (let i = 0; i < 6; i++) c.push(Btn.Fwd, 0, 0, 0, 0, 0);
    const stale = p.state.slice();
    stale[S.X] += 30;
    expect(c.onSnapshot(9, 2, stale, NORMAL_MODS, false)).toBe(false);
    expect(c.pending.length).toBe(6);
    expect(Math.abs(c.pred.state[S.X] - 50)).toBeLessThan(1);
  });

  it('steps a dead body like the server: no buttons, own yaw, rooted', () => {
    const p = new Predictor(api);
    p.state.set([40, 20, 40, 0, 1.2, 0, 0, 0, 0, 0, 0]); // in the air
    const c = new Reconciler(api);
    c.onSnapshot(1, 0, p.state, NORMAL_MODS, true);
    for (let i = 0; i < 30; i++) {
      c.push(Btn.Fwd | Btn.Jump, 2.5, 0, 0, 0, 0);
      p.step(0, p.state[S.Yaw], 0, { speedMul: 0, rooted: true, noStep: true });
    }
    expect(dist(c.pred.state, p.state)).toBe(0);
    expect(c.pred.state[S.Yaw]).toBeCloseTo(1.2, 6);
  });
});

import { advanceTicks } from './reconcile';
describe('input tick clock', () => {
  const tick = 1000 / 30;
  const run = (frameMs: number, frames: number, cap = 8) => {
    let acc = 0, n = 0;
    for (let i = 0; i < frames; i++) {
      const r = advanceTicks(acc, frameMs, tick, cap);
      acc = r.acc;
      n += r.ticks;
    }
    return n;
  };
  it('makes 30 ticks per second at 144, 60 and 30 fps', () => {
    expect(run(1000 / 144, 144 * 10)).toBeGreaterThanOrEqual(299);
    expect(run(1000 / 144, 144 * 10)).toBeLessThanOrEqual(300);
    expect(run(1000 / 60, 600)).toBe(300);
    expect(run(1000 / 30, 300)).toBeGreaterThanOrEqual(299);
  });
  it('a 250 ms frame loses no time; only beyond input_catchup_max ticks is dropped', () => {
    const r = advanceTicks(0, 250, tick, 8);
    expect(r.ticks).toBe(7);
    expect(r.acc).toBeCloseTo(250 - 7 * tick, 9);
    // four 250 ms frames still make one second of ticks
    expect(run(250, 4)).toBeGreaterThanOrEqual(29);
    expect(run(250, 40)).toBeGreaterThanOrEqual(299);
    const big = advanceTicks(0, 1000, tick, 8);
    expect(big.ticks).toBe(8);
    expect(big.acc).toBeLessThan(tick);
  });
});

describe('replay buffer cap', () => {
  it('keeps at most input_pending_max records', () => {
    const c = new Reconciler(api, TUNING.input_pending_max);
    for (let i = 0; i < 200; i++) c.push(0, 0, 0, 0, 0, 0);
    expect(c.pending.length).toBe(TUNING.input_pending_max);
    expect(c.pending[0].seq).toBe(200 - TUNING.input_pending_max + 1);
  });
});
