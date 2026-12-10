import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { ElementFx, IMPACT_COUNTS } from './elemfx';
import { FxLayer } from './fx';
import { FxPools } from './fxpool';
import { BIND_TAIL, DRIP_STREAK, HALO_LOOKS, PROJ_CORE_FRAC, ProjectileLayer, TAIL, TAIL_STEP_M, headAcross, headScaleFor, headShape, projVisualRadius } from './projectiles';
import { FXT, PFX, skill } from './master';

const G = 0.022;
const below = () => -100;
/** the head mesh of the one shot in the layer */
const headOf = (L: ProjectileLayer) => L.group.children.find((o) => (o as THREE.Mesh).isMesh && !(o as THREE.InstancedMesh).isInstancedMesh) as THREE.Mesh;
const sizeOf = (geo: THREE.BufferGeometry) => {
  geo.computeBoundingBox();
  return geo.boundingBox!.getSize(new THREE.Vector3());
};

describe('ProjectileLayer looks', () => {
  it('adds no per-shot material', () => {
    const L = new ProjectileLayer(new FxPools());
    for (let k = 0; k < 20; k++) L.add(k, skill('fire_bolt'), [0, 1, 0], [0, 0, -60], 0);
    expect(L.shared.materials).toBe(1);
    for (let k = 20; k < 40; k++) L.add(k, skill('basic_bow'), [0, 1, 0], [0, 0, -60], 0);
    expect(L.shared.materials).toBe(2);
  });
  it('fire shots spawn embers, arrows leave a ribbon streak and no cubes', () => {
    const P1 = new FxPools(), A = new ProjectileLayer(P1);
    A.add(1, skill('fire_bolt'), [0, 1, 0], [0, 0, -60], 0);
    for (let t = 0; t <= 300; t += 16) A.update(t, 0.016);
    expect(P1.add.live).toBeGreaterThanOrEqual(10);
    const P2 = new FxPools(), B = new ProjectileLayer(P2);
    B.add(1, skill('basic_bow'), [0, 1, 0], [0, 0, -60], 0);
    for (let t = 0; t <= 100; t += 16) { B.update(t, 0.016); P2.step(t, 0.016, () => 0); }
    expect(P2.add.live + P2.lit.live).toBe(0);
    expect(P2.ribbons.mesh.geometry.drawRange.count).toBeGreaterThan(0);
  });
  it('basic_magic takes the caster staff colour', () => {
    const L = new ProjectileLayer(new FxPools());
    L.add(1, skill('basic_magic'), [0, 1, 0], [0, 0, -60], 0, undefined, undefined, 'frostbinder');
    L.add(2, skill('basic_magic'), [0, 1, 0], [0, 0, -60], 0, undefined, undefined, 'pyromancer');
    expect(L.shared.materials).toBe(2);
  });
});

describe('projectile looks read at play distance (ruling 2026-11-30, fx.proj)', () => {
  const SHOTS: [string, string][] = [['fire_bolt', 'fireball'], ['ice_bolt', 'crystal'], ['ice_spear', 'spear'], ['static_bind', 'spark'], ['wind_cut', 'crescent'], ['basic_magic', 'orb']];
  it('heads are head_scale × the brief grains per axis: fireball and orb 0.25-0.35 m across', () => {
    expect(PFX.head_scale).toBeGreaterThanOrEqual(3);
    const brief: Record<string, [number, number, number]> = { fireball: [5, 5, 5], crystal: [3, 3, 9], spear: [3, 3, 18], spark: [4, 4, 4], crescent: [13, 2, 3], orb: [4, 4, 4] };
    for (const [id, look] of SHOTS) {
      const L = new ProjectileLayer(new FxPools());
      L.add(1, skill(id), [0, 1, 0], [0, 0, -60], 0);
      const sz = sizeOf(headOf(L).geometry), b = brief[look];
      // the brief's grains × head_scale, give or take a grain (rounding, the 0.1 grain jitter)
      for (const [got, n] of [[sz.x, b[0]], [sz.y, b[1]], [sz.z, b[2]]]) expect(got, `${id} ${n}`).toBeGreaterThan((n * PFX.head_scale - 1.5) * G);
      if (look === 'fireball' || look === 'orb') {
        expect(sz.x).toBeGreaterThanOrEqual(0.25);
        expect(sz.x).toBeLessThanOrEqual(0.36);
      }
    }
  });
  it('k = 1 keeps the brief shapes (the fireball 5³ without its corners)', () => {
    const f = headShape('fireball', 1);
    let n = 0;
    for (let z = 0; z < 5; z++) for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) if (f.fill(x, y, z)) n++;
    expect([f.sx, f.sy, f.sz, n]).toEqual([5, 5, 5, 125 - 8]);
    expect([headShape('spear', 1).sz, headShape('crescent', 1).sx]).toEqual([18, 13]);
  });
  it('glowing heads get an additive halo, one instanced draw per look for any number of shots', () => {
    const L = new ProjectileLayer(new FxPools());
    for (let k = 0; k < 20; k++) L.add(k, skill('fire_bolt'), [k, 1, 0], [0, 0, -60], 0);
    L.add(50, skill('basic_bow'), [0, 1, 0], [0, 0, -60], 0);
    L.update(10, 0.01);
    expect(L.shared.halos).toBe(1);
    const h = L.halo('fireball')!;
    expect(h.count).toBe(20);
    expect(h.visible).toBe(true);
    expect((h.material as THREE.Material).blending).toBe(THREE.AdditiveBlending);
    expect(L.halo('arrow')).toBeUndefined();
    // the halo is larger than the head and centred on it
    expect(sizeOf(h.geometry).x).toBeGreaterThan(sizeOf(headOf(L).geometry).x * 1.2);
    const m = new THREE.Matrix4(), p = new THREE.Vector3();
    h.getMatrixAt(3, m);
    expect(p.setFromMatrixPosition(m).x).toBeCloseTo(3, 5);
    // tinted by the head colour × halo_k
    const c = new THREE.Color();
    h.getColorAt(0, c);
    expect(c.r).toBeCloseTo(new THREE.Color('#ff8a3a').r * PFX.halo_k, 4);
    for (let k = 0; k < 20; k++) L.remove(k);
    L.update(20, 0.01);
    expect(h.count).toBe(0);
    expect(h.visible).toBe(false);
    for (const [id, look] of SHOTS) {
      L.add(100, skill(id), [0, 1, 0], [0, 0, -60], 0);
      expect(HALO_LOOKS.has(look as never)).toBe(true);
      expect(L.halo(look as never), id).toBeDefined();
    }
    L.dispose();
    expect(L.shared.halos).toBe(0);
  });
  it('tails: twice the brief counts per step and twice the lifetimes', () => {
    expect([TAIL.fireball, TAIL.crystal, TAIL.spark, TAIL.drip, TAIL.crescent, TAIL.orb, BIND_TAIL]).toEqual([
      { n: 4, life: 0.6 }, { n: 2, life: 0.4 }, { n: 4, life: 0.4 }, { n: 2, life: 1.0 }, { n: 4, life: 0.5 }, { n: 2, life: 0.6 }, { n: 8, life: 0.3 },
    ]);
    // a slow fire bolt (10 m/s): one step at 0.25 m spawns 4 embers that live 0.6 s
    const P = new FxPools(), L = new ProjectileLayer(P);
    L.add(1, skill('fire_bolt'), [0, 1, 0], [0, 0, -10], 0);
    L.update(0, 0);
    L.update(30, 0.03);
    expect(P.add.live).toBe(4);
    L.remove(1);
    P.step(30, 0.5, below);
    expect(P.add.live).toBe(4);
    P.step(30, 0.15, below);
    expect(P.add.live).toBe(0);
    // tail cubes are tail_size_mul × larger: an ember is at least 1.5 grains
    expect(PFX.tail_size_mul).toBeGreaterThanOrEqual(1.5);
  });
  it('a fast shot steps further: at most tail_max_per_s tail cubes a second', () => {
    const P = new FxPools(), L = new ProjectileLayer(P);
    L.add(1, skill('fire_bolt'), [0, 1, 0], [0, 0, -60], 0);
    let spawned = 0;
    const spy = P.add.spawn.bind(P.add);
    P.add.spawn = (c) => { spawned++; spy(c); };
    // fire_bolt flies 22 m: 0.37 s at 60 m/s, then lingers to its life end (0.67 s)
    for (let t = 0; t <= 640; t += 16) L.update(t, 0.016);
    expect(spawned).toBeLessThanOrEqual(PFX.tail_max_per_s * 0.64 + TAIL.fireball.n);
    expect(spawned).toBeGreaterThan(PFX.tail_max_per_s * 0.55);
    // a slow shot keeps the 0.25 m step
    const P2 = new FxPools(), L2 = new ProjectileLayer(P2);
    L2.add(1, skill('fire_bolt'), [0, 1, 0], [0, 0, -10], 0);
    L2.update(0, 0);
    L2.update(1000, 1);
    expect(P2.add.live).toBe(Math.min(48, Math.floor(10 / TAIL_STEP_M)) * TAIL.fireball.n);
  });
  it('arrow streaks are as wide as the shot hits (Task 43): flat and upright, projVisualRadius each side', () => {
    const P = new FxPools(), L = new ProjectileLayer(P), sk = skill('basic_bow')!;
    L.add(1, sk, [0, 1, 0], [0, 0, -10], 0);
    L.update(0, 0);
    L.update(30, 0.03);
    const pos = P.ribbons.mesh.geometry.getAttribute('position');
    const w = 2 * sk.radius_or_half_width_m * PROJ_CORE_FRAC;
    expect(w).toBeCloseTo(2 * 0.4 * 1.4 * 0.8, 9); // master 0.4 m × hit_scale 1.4
    // the first sample: the flat band across x; the second: the upright band along y
    expect(Math.abs(pos.getX(2) - pos.getX(0))).toBeCloseTo(w, 5);
    expect(Math.abs(pos.getY(5) - pos.getY(3))).toBeCloseTo(w, 5);
  });
  it('poison_arrow (drip look) trails the same width-matched streak, flat and upright, in poison green (Task 43 fix round 1)', () => {
    const P = new FxPools(), L = new ProjectileLayer(P), sk = skill('poison_arrow')!;
    L.add(1, sk, [0, 1, 0], [0, 0, -10], 0);
    L.update(0, 0);
    L.update(30, 0.03);
    const pos = P.ribbons.mesh.geometry.getAttribute('position');
    const w = 2 * sk.radius_or_half_width_m * PROJ_CORE_FRAC;
    expect(sk.radius_or_half_width_m).toBeCloseTo(0.7, 9); // the effective half width the review names
    expect(w).toBeCloseTo(1.12, 9);
    expect(Math.abs(pos.getX(2) - pos.getX(0))).toBeCloseTo(w, 5);
    expect(Math.abs(pos.getY(5) - pos.getY(3))).toBeCloseTo(w, 5);
    const rgb = (P.ribbons as unknown as { rgb: Float32Array }).rgb, g = new THREE.Color(DRIP_STREAK);
    for (const s of [0, 1]) expect([rgb[s * 3], rgb[s * 3 + 1], rgb[s * 3 + 2]].map((v) => +v.toFixed(4))).toEqual([g.r, g.g, g.b].map((v) => +v.toFixed(4)));
    // the drips still fall (lit cubes) and the shaft is not widened
    expect(P.lit.live).toBeGreaterThan(0);
    expect(headScaleFor('drip', sk)).toEqual([1, 1]);
  });
  it('four fire bolts in flight at 60 m/s leave room for every impact burst (nothing evicted)', () => {
    const P = new FxPools(), L = new ProjectileLayer(P), E = new ElementFx(P, new FxLayer(), below);
    for (let k = 0; k < 4; k++) L.add(k, skill('fire_bolt'), [k, 1, 0], [0, 0, -60], 0);
    for (let t = 0; t <= 400; t += 16) { L.update(t, 0.016); P.step(t, 0.016, below); }
    const before = P.add.live;
    for (let k = 0; k < 4; k++) E.impact(skill('fire_bolt'), [k, 1, -24], 400);
    expect(P.add.live).toBe(before + 4 * (IMPACT_COUNTS.embers.add + PFX.flash.n));
    expect(P.add.live).toBeLessThanOrEqual(FXT.pool_add);
  });
});

describe('shots are drawn as wide as they hit (Task 43)', () => {
  const glowing = ['fire_bolt', 'fire_lance', 'ice_bolt', 'ice_spear', 'brittle_ice', 'static_bind', 'wind_cut', 'basic_magic'];
  it.each(glowing)('%s: the core is 2 × 0.8 × the effective half width across, the halo halo_scale × that', (id) => {
    const sk = skill(id)!, P = new FxPools(), L = new ProjectileLayer(P);
    expect(projVisualRadius(sk)).toBeCloseTo(sk.radius_or_half_width_m * 0.8, 12);
    L.add(1, sk, [0, 1, 0], [0, 0, -30], 0, undefined, undefined, 'pyromancer');
    L.update(0, 0);
    const head = headOf(L), look = [...HALO_LOOKS].find((l) => L.halo(l)?.count)!;
    const across = headAcross(look) * head.scale.x;
    expect(across).toBeGreaterThanOrEqual(2 * sk.radius_or_half_width_m * 0.8 - 1e-9);
    // never smaller than the head was before (k >= 1); exactly the hit width's 0.8 when widened
    if (head.scale.x > 1) expect(across).toBeCloseTo(2 * projVisualRadius(sk), 9);
    const round = look === 'fireball' || look === 'spark' || look === 'orb';
    expect(head.scale.z).toBeCloseTo(round ? head.scale.x : Math.sqrt(head.scale.x), 9);
    // the halo instance carries the same widening
    const m = new THREE.Matrix4(), q = new THREE.Vector3(), r = new THREE.Quaternion(), s = new THREE.Vector3();
    L.halo(look)!.getMatrixAt(0, m);
    m.decompose(q, r, s);
    expect(s.x).toBeCloseTo(head.scale.x, 5);
  });
  it('fire_bolt (0.84 m half width) is drawn ~1.34 m across, ~4x its old head', () => {
    const [k] = headScaleFor('fireball', skill('fire_bolt'));
    expect(headAcross('fireball') * k).toBeCloseTo(1.344, 6);
    expect(k).toBeGreaterThan(3.5);
  });
  it('a widened shot\'s tail cubes grow by √k and spread over its core', () => {
    const P = new FxPools(), L = new ProjectileLayer(P), sk = skill('fire_bolt')!;
    const got: { size: number; x: number }[] = [];
    const spawn = P.add.spawn.bind(P.add);
    P.add.spawn = (c) => { got.push({ size: c.size, x: c.pos[0] }); spawn(c); };
    L.add(1, sk, [0, 1, 0], [0, 0, -10], 0);
    L.update(0, 0);
    L.update(1000, 1);
    const [k] = headScaleFor('fireball', sk);
    expect(Math.max(...got.map((g) => g.size))).toBeGreaterThan(G * PFX.tail_size_mul * 2 * Math.sqrt(k) - 1e-9);
    expect(Math.max(...got.map((g) => Math.abs(g.x)))).toBeGreaterThan(0.3);
    expect(Math.max(...got.map((g) => Math.abs(g.x)))).toBeLessThanOrEqual(projVisualRadius(sk) * 0.6 + 1e-9);
  });
  it('arrows keep their shaft (no widening of the mesh)', () => {
    expect(headScaleFor('arrow', skill('basic_bow'))).toEqual([1, 1]);
    expect(headScaleFor('drip', skill('poison_arrow'))).toEqual([1, 1]);
  });
});
