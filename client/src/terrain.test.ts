import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { Predictor, S, type SimApi, loadSim } from './predict';
import { decodePNG } from './png';
import { Heightfield, propBoxes } from './terrain';
import { TUNING } from './master';

// The client decodes the map exactly like mapdata.Load: a body settled by the
// real sim.wasm stands at the client's heightAt.
let api: SimApi;
let hf: Heightfield;

beforeAll(async () => {
  new Function(readFileSync(new URL('../public/wasm_exec.js', import.meta.url), 'utf8'))();
  api = await loadSim(readFileSync(new URL('../public/sim.wasm', import.meta.url)));
  const dir = new URL('../../maps/twin_river_5/', import.meta.url);
  const meta = JSON.parse(readFileSync(new URL('meta.json', dir), 'utf8'));
  const props = JSON.parse(readFileSync(new URL('props.json', dir), 'utf8'));
  const hb = readFileSync(new URL('height.png', dir));
  const img = await decodePNG(hb.buffer.slice(hb.byteOffset, hb.byteOffset + hb.byteLength));
  const n = meta.grid + 1;
  const h = new Float32Array(n * n);
  for (let i = 0; i < n * n; i++) h[i] = Math.fround(img.data[i] * meta.heightScale);
  hf = new Heightfield(h, n, Math.fround(meta.size / meta.grid), meta.size,
    props.map((p: { kind: string; min: number[]; max: number[] }) => ({ kind: p.kind, min: p.min.map(Math.fround), max: p.max.map(Math.fround) })));
  const cfg = JSON.parse(readFileSync(new URL('./testdata/sim-fixture.json', import.meta.url), 'utf8'));
  expect(api.simInit(h, n, meta.size, hf.cell, JSON.stringify(TUNING), cfg.configJSON)).toBeNull();
  expect(api.simSetBoxes(propBoxes(hf.props))).toBeNull();
});

describe('terrain', () => {
  it('heightAt matches where the Wasm sim puts the feet', () => {
    let checked = 0;
    for (const [x, z] of [[30, 127], [125, 125], [72.3, 140.7], [200, 60], [12.5, 240]]) {
      const p = new Predictor(api);
      p.state.set([x, 40, z, 0, 0, 0, 0, 0, 0, 0, 0]);
      for (let i = 0; i < 90; i++) p.step(0, 0, 0);
      if (!p.state[S.OnGround]) continue; // slid down a cliff face: not a plain sample
      expect(Math.abs(p.state[S.Y] - hf.surfaceAt(p.state[S.X], p.state[S.Z]))).toBeLessThan(1e-3);
      checked++;
    }
    expect(checked).toBeGreaterThanOrEqual(4);
  });

  it('raycasts onto the terrain and onto a bridge deck', () => {
    const hit = hf.raycast([30, 40, 127], [0, -1, 0], 100)!;
    expect(hit[1]).toBeCloseTo(hf.heightAt(30, 127), 3);
    const b = hf.props.find((p) => p.kind === 'bridge')!;
    const cx = (b.min[0] + b.max[0]) / 2, cz = (b.min[2] + b.max[2]) / 2;
    const d = hf.raycast([cx, 30, cz], [0, -1, 0], 100)!;
    expect(d[1]).toBeCloseTo(b.max[1], 4); // the deck, not the river bed under it
    expect(hf.surfaceAt(cx, cz)).toBeCloseTo(b.max[1], 6);
  });

});
