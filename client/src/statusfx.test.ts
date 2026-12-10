import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three/webgpu';
import { type CubeSpawn, FxPools } from './fxpool';
import { STATUS_REFRESH_MS, StatusFx } from './statusfx';
import { FXT } from './master';

const colours = (pool: { mesh: THREE.InstancedMesh; live: number }) => {
  const c = new THREE.Color(), out = new Set<string>();
  for (let i = 0; i < pool.mesh.count; i++) { pool.mesh.getColorAt(i, c); out.add('#' + c.getHexString()); }
  return out;
};

describe('StatusFx', () => {
  const pos = () => [0, 0, 0] as [number, number, number];
  it('toggles on and off, and ignores other statuses', () => {
    const S = new StatusFx(new FxPools());
    S.set(1, 'poison', true, 0); S.set(1, 'poison', true, 10); // idempotent
    S.set(1, 'rally', true, 0);
    expect(S.count(1)).toBe(1);
    S.set(1, 'poison', false, 20);
    expect(S.count(1)).toBe(0);
  });
  it('snare turns to vines when it came from slow_arrow (絡め矢)', () => {
    const a = new FxPools(), b = new FxPools();
    const A = new StatusFx(a), B = new StatusFx(b);
    A.set(1, 'snare', true, 0, 'ice_spear'); B.set(1, 'snare', true, 0, 'slow_arrow');
    A.update(600, pos); B.update(600, pos); // past the pop
    expect(colours(a.lit).has('#a8ecff')).toBe(true);
    expect([...colours(b.lit)].some((h) => h === '#6b4a2a' || h === '#4f6b2a')).toBe(true);
    expect(colours(b.lit).has('#a8ecff')).toBe(false);
  });
  it('snare off scatters crystals; drop(id) frees everything', () => {
    const P = new FxPools(), S = new StatusFx(P);
    S.set(1, 'snare', true, 0); S.update(0, pos);
    const shell = P.lit.live;
    expect(shell).toBe(72 + FXT.status.pop.lit); // the shell + the pop's lit cubes
    expect(P.add.live).toBe(10 + 1 + FXT.status.pop.n); // glints + the apply pop
    S.set(1, 'snare', false, 50);
    expect(P.lit.live).toBe(shell + 24);
    S.set(2, 'stun', true, 0); S.set(2, 'mark', true, 0); S.update(0, pos);
    S.drop(2);
    expect(S.count(2)).toBe(0);
    // preflight T31b: nothing is spawned for 2 after drop (body 1 has no active status either)
    const lit = vi.spyOn(P.lit, 'spawn'), add = vi.spyOn(P.add, 'spawn');
    S.update(STATUS_REFRESH_MS * 3, pos);
    expect(lit).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
  });
  it('mark shards last 3 s', () => {
    const P = new FxPools(), S = new StatusFx(P);
    S.set(1, 'mark', true, 0);
    S.update(2900, pos); expect(P.lit.live).toBeGreaterThan(0);
    P.clear(); S.update(3100, pos); expect(P.lit.live).toBe(0);
  });
  // preflight T31a
  it('a repeated set keeps start and src; set off on an inactive status does nothing', () => {
    const P = new FxPools(), S = new StatusFx(P);
    S.set(1, 'snare', true, 0, 'slow_arrow');
    S.set(1, 'snare', true, 50); // the per-frame statusBits call, no src
    S.update(600, pos); // past the pop
    expect(colours(P.lit).has('#a8ecff')).toBe(false);
    S.set(1, 'mark', true, 0);
    S.set(1, 'mark', true, 2000);
    P.clear(); S.update(3100, pos);
    expect([...colours(P.lit)].some((h) => h === '#d8e0e8' || h === '#a9b3bf')).toBe(false);
    const lit = vi.spyOn(P.lit, 'spawn');
    S.set(4, 'snare', false, 0);
    expect(lit).not.toHaveBeenCalled();
  });
  it('a still look never has a frame without cubes, at 60 Hz with jitter or at 9 Hz', () => {
    for (const frames of [[16, 17, 16, 18, 15, 17, 16, 16, 19, 14, 16, 17, 33, 9], [110, 95, 120, 105, 111]]) {
      const P = new FxPools(), S = new StatusFx(P);
      S.set(1, 'snare', true, 0);
      let now = 0;
      for (let r = 0; r < 6; r++) for (const ms of frames) {
        now += ms;
        S.update(now, pos);
        P.step(now, Math.min(0.1, ms / 1000), () => -10);
        expect(P.lit.live).toBeGreaterThanOrEqual(28);
      }
    }
  });

  // Task 35
  it('a status turning on pops once (additive core + pop.n, pop.lit lit), at its first drawn frame only', () => {
    const P = new FxPools(), S = new StatusFx(P);
    // the pop's cubes are the moving ones (the look's are held); counted at spawn (the spawn record is reused)
    let moved = 0;
    const add = vi.spyOn(P.add, 'spawn').mockImplementation((s) => { if (!s.hold) moved++; });
    const pops = () => { const n = moved; moved = 0; return n; };
    S.set(1, 'snare', true, 0);
    const lit = vi.spyOn(P.lit, 'spawn');
    S.update(0, pos);
    const B = FXT.status.snare;
    expect(add).toHaveBeenCalledTimes(1 + FXT.status.pop.n + B.glints);
    expect(lit).toHaveBeenCalledTimes(FXT.status.pop.lit + B.n);
    expect(pops()).toBe(1 + FXT.status.pop.n);
    S.set(1, 'snare', true, 50); // the per-frame statusBits call: no second pop
    for (let t = 16; t < 1000; t += 16) S.update(t, pos);
    expect(pops()).toBe(0);
    // off and on again pops again
    add.mockClear();
    S.set(1, 'snare', false, 1000); S.set(1, 'snare', true, 1010); S.update(1016, pos);
    expect(pops()).toBe(1 + FXT.status.pop.n);
    // a status first drawn long after it turned on does not pop
    add.mockClear();
    S.set(2, 'snare', true, 0); S.update(2000, pos);
    expect(pops()).toBe(0);
  });
  it('mark on: a burst of shards flies out (lit, moving), then the held shards', () => {
    const P = new FxPools(), S = new StatusFx(P);
    const moving: number[] = [];
    vi.spyOn(P.lit, 'spawn').mockImplementation((s) => { if (!s.hold) moving.push(Math.hypot(...s.vel)); });
    S.set(1, 'mark', true, 0); S.update(0, pos);
    expect(moving.length).toBe(FXT.status.mark.burst + FXT.status.pop.lit);
    expect(Math.min(...moving)).toBeGreaterThan(2);
  });
  it('each look meets its tuned count and size (stun: star + white core; poison: n bubbles per every_ms)', () => {
    const T = FXT.status;
    const run = (st: string, t = 600) => {
      const P = new FxPools(), S = new StatusFx(P);
      S.set(1, st, true, 0); S.update(0, pos); // the pop
      const lit: number[] = [], add: number[] = [];
      vi.spyOn(P.lit, 'spawn').mockImplementation((s) => { lit.push(s.size); });
      vi.spyOn(P.add, 'spawn').mockImplementation((s) => { add.push(s.size); });
      S.update(t, pos);
      return { lit, add };
    };
    const stun = run('stun');
    expect(stun.add.length).toBe(T.stun.n * 2);
    expect(Math.max(...stun.add)).toBeCloseTo(T.stun.size);
    expect(T.stun.size).toBeGreaterThanOrEqual(0.12);
    expect(run('poison').add.length).toBe(T.poison.n);
    expect(run('snare').lit.length).toBe(T.snare.n);
    expect(run('snare').add.length).toBe(T.snare.glints);
    const slow = run('slow');
    expect(slow.lit.length).toBe(T.slow.n);
    expect(Math.min(...slow.lit)).toBeCloseTo(T.slow.size);
    expect(run('mark').lit.length).toBe(T.mark.n);
  });
  it('aegis: a pale-gold additive shell round the whole body; haste: green streaks at the feet only', () => {
    const P = new FxPools(), S = new StatusFx(P);
    const ys: number[] = [];
    vi.spyOn(P.add, 'spawn').mockImplementation((s) => { if (s.hold) ys.push(s.pos[1]); });
    S.set(1, 'aegis', true, 0); S.update(600, pos); // past the pop window: the shell only
    expect(ys.length).toBeGreaterThanOrEqual(40);
    expect(Math.min(...ys)).toBeLessThan(0.3);
    expect(Math.max(...ys)).toBeGreaterThan(1.7);
    const Q = new FxPools(), H = new StatusFx(Q);
    const hs: { y: number; hex: string; speed: number }[] = [];
    vi.spyOn(Q.add, 'spawn').mockImplementation((s) => hs.push({ y: s.pos[1], hex: s.colour.getHexString(), speed: Math.hypot(...s.vel) }));
    H.set(1, 'haste', true, 0); H.update(600, pos);
    expect(hs.length).toBeGreaterThan(0);
    expect(Math.max(...hs.map((h) => h.y))).toBeLessThan(0.5);
    expect(hs.every((h) => h.speed > 0.5)).toBe(true);
    expect(hs.some((h) => h.hex === 'a8f08c')).toBe(true);
    H.update(630, pos); // inside every_ms: nothing new
    const n = hs.length;
    H.update(700, pos);
    expect(hs.length).toBeGreaterThan(n);
  });
  it('the slow ring sits above the grass', () => {
    const P = new FxPools(), S = new StatusFx(P);
    const ys: number[] = [];
    vi.spyOn(P.lit, 'spawn').mockImplementation((s) => { if (s.hold) ys.push(s.pos[1]); }); // the ring, not the pop
    S.set(1, 'slow', true, 0); S.update(0, () => [0, 3, 0]);
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(3 + 0.3);
  });
  it('the apply pop core is small and tinted (never a white card over the body); the size goes into many cubes flying out', () => {
    const T = FXT.status.pop;
    for (const st of ['snare', 'slow', 'stun', 'poison', 'mark', 'aegis', 'haste']) {
      const P = new FxPools(), S = new StatusFx(P);
      const moving: { size: number; speed: number; grow: number; hex: string }[] = [];
      const rec = (s: CubeSpawn) => {
        if (!s.hold) moving.push({ size: s.size, speed: Math.hypot(...s.vel), grow: s.grow ?? 0, hex: s.colour.getHexString() });
      };
      vi.spyOn(P.add, 'spawn').mockImplementation(rec);
      vi.spyOn(P.lit, 'spawn').mockImplementation(rec);
      S.set(1, st, true, 0); S.update(0, pos);
      const core = moving.filter((m) => m.speed === 0);
      expect(core.length).toBe(1);
      expect(core[0].size).toBeLessThanOrEqual(0.2);
      expect(core[0].size * (1 + core[0].grow)).toBeLessThanOrEqual(0.3); // its largest drawn size
      expect(core[0].hex).not.toBe('ffffff');
      const out = moving.filter((m) => m.speed > 1 && m.size <= T.size + 1e-9);
      expect(out.length).toBeGreaterThanOrEqual(30);
    }
  });
});
