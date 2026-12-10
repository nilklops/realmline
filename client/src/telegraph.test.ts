import { describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import { DRAPE_JUMP, castTgStyle, isAreaGeometry, TG_LIFT, TG_LIFT_EDGE, TelegraphLayer, buildShape, outlineOf, pulseAt, pulseRing, shapeContains, shapeForCast, tgEndMs, tgOpacity, type Shape } from './telegraph';
import { FXT, skill } from './master';
import { columnTop, visualSurfaceAt } from './voxlook';

const flat = () => 0;
const deg = (r: number) => (r * 180) / Math.PI;

describe('telegraph meshes', () => {
  it('keeps every vertex of a 75°, 3 m cone inside the sector', () => {
    const ox = 10, oz = 20, yaw = 0.7;
    const cone: Shape = { kind: 'cone', x: ox, z: oz, yaw, angleDeg: 75, range: 3 };
    const m = buildShape(cone, flat);
    // its outline bands too
    for (const o of outlineOf(cone)) {
      const om = buildShape(o, flat);
      for (let i = 0; i < om.positions.length; i += 3) {
        const dx = om.positions[i] - ox, dz = om.positions[i + 2] - oz;
        const d = Math.hypot(dx, dz);
        expect(d).toBeLessThanOrEqual(3 + 1e-5);
        if (d > 1e-3) expect(deg(Math.acos(Math.min(1, (-dx * Math.sin(yaw) - dz * Math.cos(yaw)) / d)))).toBeLessThanOrEqual(37.5 + 1e-3);
      }
    }
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw); // yaw 0 faces -Z
    // positions are float32 (GPU buffers): allow their rounding, ~1e-6 m
    let maxD = 0, maxA = 0;
    expect(m.positions.length).toBeGreaterThan(30);
    for (let i = 0; i < m.positions.length; i += 3) {
      const dx = m.positions[i] - ox, dz = m.positions[i + 2] - oz;
      const d = Math.hypot(dx, dz);
      expect(d).toBeLessThanOrEqual(3 + 1e-5);
      maxD = Math.max(maxD, d);
      if (d > 1e-6) {
        const a = deg(Math.acos(Math.max(-1, Math.min(1, (dx * fx + dz * fz) / d))));
        expect(a).toBeLessThanOrEqual(37.5 + 1e-4);
        maxA = Math.max(maxA, a);
      }
    }
    // it really fills the sector up to its edges
    expect(maxD).toBeGreaterThan(2.99);
    expect(maxA).toBeGreaterThan(37.4);
    // the index buffer only refers to existing vertices
    for (const ix of m.indices) expect(ix).toBeLessThan(m.positions.length / 3);
  });

  it('drapes the shape on the ground', () => {
    const slope = (x: number) => x * 0.5;
    const m = buildShape({ kind: 'disc', x: 5, z: 5, r: 4 }, slope, 0.05);
    for (let i = 0; i < m.positions.length; i += 3) {
      expect(m.positions[i + 1]).toBeCloseTo(slope(m.positions[i]) + 0.05, 6);
    }
  });

  it('uses the master shape of a cast (cone from the caster centre)', () => {
    const sk = skill('basic_melee')!;
    const s = shapeForCast(sk, { x: 1, z: 2, yaw: 0.3 }, { yaw: 0.3, pitch: 0, gx: 0, gz: 0 });
    expect(s).toEqual([{ kind: 'cone', x: 1, z: 2, yaw: 0.3, angleDeg: sk.angle_deg, range: sk.range_m }]);
    const g = shapeForCast(skill('arrow_rain')!, { x: 0, z: 0, yaw: 0 }, { yaw: 0, pitch: 0, gx: 7, gz: 9 });
    expect(g[0]).toMatchObject({ kind: 'disc', x: 7, z: 9, r: skill('arrow_rain')!.radius_or_half_width_m });
  });
});

describe('telegraphs on stepped ground', () => {
  it('drapes shapes above every column top they cover on a stepped slope', () => {
    const h = (x: number, z: number) => 0.37 * x + 0.21 * z;
    const hf = { heightAt: h, surfaceAt: h };
    const disc: Shape = { kind: 'disc', x: 10, z: 12, r: 3 } as Shape;
    for (const shape of [disc, ...outlineOf(disc)]) {
      const m = buildShape(shape, (x, z) => visualSurfaceAt(hf, x, z), 0.13);
      expect(m.positions.length).toBeGreaterThan(30);
      for (let i = 0; i < m.positions.length; i += 3) {
        const x = m.positions[i], z = m.positions[i + 2];
        expect(m.positions[i + 1]).toBeGreaterThanOrEqual(columnTop(h, x, z) + 0.05);
      }
    }
  });
});

describe('telegraphs never climb vertical faces', () => {
  // flat ground at 0, a 5.5 m pillar box (x 2..4.6, z −1.3..1.3) and a 3 m wall along z = 6
  const h = (x: number, z: number) => (x >= 2 && x <= 4.6 && Math.abs(z) <= 1.3 ? 5.5 : z >= 6 ? 3 : 0);
  const ys = (m: { positions: Float32Array }) => {
    const out: number[] = [];
    for (let i = 1; i < m.positions.length; i += 3) out.push(m.positions[i]);
    return out;
  };

  it('a disc or ring beside a pillar and a wall stays on the floor (level into the faces, no curtain)', () => {
    const shapes: Shape[] = [{ kind: 'disc', x: 0, z: 0, r: 8 }, { kind: 'ring', x: 0, z: 0, r: 8, width: 0.6 }, { kind: 'cone', x: 0, z: 0, yaw: -Math.PI / 2, angleDeg: 90, range: 7 }, { kind: 'rect', x: 0, z: 0, yaw: -Math.PI / 2, length: 8, halfWidth: 1 }];
    for (const s of shapes) for (const o of [s, ...outlineOf(s)]) {
      const m = buildShape(o, h, 0.1);
      for (const y of ys(m)) expect(y).toBeLessThanOrEqual(0.1 + 1e-6);
    }
  });

  it('it still follows slopes and terrain steps, and comes back down past a pillar', () => {
    const stepped = (x: number) => Math.floor((x * 0.4) / 0.125) * 0.125; // 0.125 m steps up a 0.4 slope
    const m = buildShape({ kind: 'rect', x: 0, z: 0, yaw: -Math.PI / 2, length: 10, halfWidth: 0.5 }, (x) => stepped(x), 0);
    for (let i = 0; i < m.positions.length; i += 3) expect(m.positions[i + 1]).toBeCloseTo(stepped(m.positions[i]), 5);
    // past the pillar (x > 4.6) the strip is back on the floor; over it, level at the floor
    const past = buildShape({ kind: 'rect', x: 0, z: 0, yaw: -Math.PI / 2, length: 9, halfWidth: 0.4 }, h, 0);
    expect(Math.max(...ys(past))).toBeLessThan(1e-6);
    // a disc centred on the pillar's top stays on that top
    const top = buildShape({ kind: 'disc', x: 3.3, z: 0, r: 1 }, h, 0);
    for (const y of ys(top)) expect(y).toBeCloseTo(5.5, 5);
  });
});

describe('shapeContains', () => {
  it('cone, disc, ring, rect', () => {
    const cone = { kind: 'cone', x: 0, z: 0, yaw: 0, angleDeg: 75, range: 3 } as const;
    expect([[0, -2], [0, 2], [2.5, -1], [0, -3.5], [1.5, -2]].map(([x, z]) => shapeContains(cone, x, z))).toEqual([true, false, false, false, true]);
    expect(shapeContains({ kind: 'disc', x: 5, z: 5, r: 4 }, 8, 5)).toBe(true);
    expect(shapeContains({ kind: 'disc', x: 5, z: 5, r: 4 }, 9.1, 5)).toBe(false);
    expect(shapeContains({ kind: 'ring', x: 0, z: 0, r: 2, width: 0.5 }, 1.0, 0)).toBe(false);
    expect(shapeContains({ kind: 'ring', x: 0, z: 0, r: 2, width: 0.5 }, 1.8, 0)).toBe(true);
    const rect = { kind: 'rect', x: 0, z: 0, yaw: Math.PI / 2, length: 8, halfWidth: 1.4 } as const; // faces −X
    expect([[-6, 1], [-6, 1.5], [1, 0], [-8.1, 0]].map(([x, z]) => shapeContains(rect, x, z))).toEqual([true, false, false, false]);
  });
  it('cone inner radius and fromDeg/toDeg sub-sectors', () => {
    const band = { kind: 'cone', x: 0, z: 0, yaw: 0, angleDeg: 90, range: 3, inner: 2 } as const;
    expect(shapeContains(band, 0, -1)).toBe(false);
    expect(shapeContains(band, 0, -2.5)).toBe(true);
    // yaw 0 faces −Z; a positive angle turns towards −X (x = −sin a · r)
    const edge = { kind: 'cone', x: 0, z: 0, yaw: 0, angleDeg: 90, range: 3, fromDeg: 30, toDeg: 45 } as const;
    const at = (deg: number) => [-Math.sin((deg * Math.PI) / 180) * 2, -Math.cos((deg * Math.PI) / 180) * 2] as const;
    expect(shapeContains(edge, ...at(40))).toBe(true);
    expect(shapeContains(edge, ...at(10))).toBe(false);
    expect(shapeContains(edge, ...at(-40))).toBe(false);
  });
});

describe('telegraphs re-drape when the boxes change', () => {
  /** every vertex height of a telegraph layer's meshes */
  const heights = (layer: TelegraphLayer): number[] => {
    const ys: number[] = [];
    layer.group.traverse((o) => {
      const g = (o as THREE.Mesh).geometry;
      if (!g) return;
      const a = g.getAttribute('position');
      for (let i = 0; i < a.count; i++) ys.push(a.getY(i));
    });
    return ys;
  };

  it('a preview and a cast telegraph draped over a pillar box go back to the ground when the box leaves', () => {
    // flat ground at 0 and one 3 m cage pillar box, read through the same visualSurfaceAt as the scene
    const props: { min: number[]; max: number[] }[] = [{ min: [1, -0.5, -0.5], max: [2, 3, 0.5] }];
    const hf = {
      heightAt: () => 0,
      surfaceAt: (x: number, z: number) => {
        let top = 0;
        for (const p of props) if (x >= p.min[0] && x <= p.max[0] && z >= p.min[2] && z <= p.max[2]) top = Math.max(top, p.max[1]);
        return top;
      },
    };
    const layer = new TelegraphLayer((x, z) => visualSurfaceAt(hf, x, z));
    // centred on the pillar's top (someone stands on it): draped over its top, level past its sides
    const disc: Shape[] = [{ kind: 'disc', x: 1.5, z: 0, r: 4 }];
    layer.preview(disc, '#f4f1e6');
    layer.add('cast-1', [{ kind: 'rect', x: 1.5, z: 0, yaw: -Math.PI / 2, length: 4, halfWidth: 1 }], '#ff4a2e', 0, 1000, 'remote');
    expect(Math.max(...heights(layer))).toBeGreaterThan(3);

    props.length = 0; // the pillar shatters
    layer.preview(disc, '#f4f1e6'); // same shapes: the preview alone does not re-drape
    expect(Math.max(...heights(layer))).toBeGreaterThan(3);

    layer.redrape();
    const ys = heights(layer);
    expect(ys.length).toBeGreaterThan(100);
    for (const y of ys) expect(Math.min(Math.abs(y - TG_LIFT), Math.abs(y - TG_LIFT_EDGE))).toBeLessThan(1e-6);
    // redrape rewrites the buffers in place: no geometry made or freed
    const { created, disposed } = layer.stats;
    layer.redrape();
    expect(layer.stats).toEqual({ created, disposed });
  });
});

describe('pulsed danger areas and castCancel', () => {
  it('pulse rings sweep in from the edge and never climb a pillar', () => {
    expect(pulseAt(0).r).toBe(1);
    expect(pulseAt(0.5).r).toBeCloseTo(0.5);
    expect(pulseAt(0).a).toBe(0); // fades in at the edge
    expect(pulseAt(0.3).a).toBeGreaterThan(0.5);
    expect(pulseAt(0.999).a).toBeLessThan(0.05); // gone at the centre
    const pillar = (x: number, z: number) => (Math.abs(x - 6) < 1.3 && Math.abs(z) < 1.3 ? 5.5 : 0);
    const index = new Uint32Array(160 * 6);
    const { pos, count } = pulseRing(0, 0, 6, 0.5, pillar, 0, 0.15, undefined, index);
    for (let i = 1; i < pos.length; i += 3) expect(pos[i]).toBeLessThanOrEqual(DRAPE_JUMP + 0.15 + 1e-6);
    // the segments over the pillar are dropped, the rest drawn
    expect(count).toBeLessThan(160 * 6);
    expect(count).toBeGreaterThan(140 * 6);
    for (let t = 0; t < count; t++) {
      const v = index[t];
      expect(pillar(pos[v * 3], pos[v * 3 + 2])).toBe(0);
    }
  });

  it('a pulsed telegraph animates its rings in place and frees them with it', () => {
    const layer = new TelegraphLayer(flat);
    layer.add('cast-7', [{ kind: 'disc', x: 0, z: 0, r: 30 }], '#ff2d2d', 0, 6000, 'remote', undefined, { fill: [0.025, 0.05], edgeW: 0.6, pulses: 3 });
    // the disc, its edge, and a group of 3 pulse rings
    expect(layer.group.children).toHaveLength(2);
    const pulses = layer.group.children.find((c) => c.children.length === 3)!;
    layer.update(100, 100);
    const ring = pulses.children[0] as THREE.Mesh;
    const r0 = Math.hypot(ring.geometry.getAttribute('position').getX(1), ring.geometry.getAttribute('position').getZ(1));
    layer.update(500, 500);
    const r1 = Math.hypot(ring.geometry.getAttribute('position').getX(1), ring.geometry.getAttribute('position').getZ(1));
    expect(r1).toBeLessThan(r0); // closing in
    // the fill stays faint: it must not redden the whole view
    layer.update(5999, 5999);
    const main = layer.group.children.find((c) => c !== pulses)!;
    const fill = (main.children[0] as THREE.Mesh).material as THREE.MeshBasicMaterial;
    expect(fill.opacity).toBeLessThanOrEqual(0.08);
    layer.redrape(); // keeps the pulses
    expect(layer.group.children).toHaveLength(2);
    layer.remove('cast-7');
    expect(layer.group.children).toHaveLength(0);
    expect(layer.stats.created).toBe(layer.stats.disposed);
  });

  it('removeCast drops a cast and its parts, not another caster\'s', () => {
    const layer = new TelegraphLayer(flat);
    const d: Shape[] = [{ kind: 'disc', x: 0, z: 0, r: 2 }];
    for (const k of ['cast-1', 'cast-1~q0', 'cast-1~q1', 'cast-1-chev', 'cast-1-safe', 'cast-12', 'cast-12-safe', 'self-local']) layer.add(k, d, '#fff', 0, 100, 'remote');
    expect(layer.removeCast('cast-1')).toBe(5);
    expect(layer.keys().sort()).toEqual(['cast-12', 'cast-12-safe', 'self-local']);
    expect(layer.removeCast('cast-9')).toBe(0);
  });
});

describe('pulsed telegraphs following a caster', () => {
  it('a pulsed telegraph following its caster moves its pulse rings too', () => {
    const layer = new TelegraphLayer(flat);
    let at = { x: 0, z: 0 };
    layer.add('cast-7', [{ kind: 'disc', x: 0, z: 0, r: 20 }], '#ff2d2d', 0, 6000, 'remote', () => at, { pulses: 1, band: true });
    layer.update(100, 100);
    at = { x: 10, z: 0 };
    layer.update(200, 200);
    layer.update(300, 300);
    const pulses = layer.group.children.find((c) => c.children.length === 1 && c.children[0].renderOrder === 4)!;
    const pos = (pulses.children[0] as THREE.Mesh).geometry.getAttribute('position');
    let cx = 0;
    for (let k = 0; k < pos.count; k++) cx += pos.getX(k);
    expect(cx / pos.count).toBeCloseTo(10, 0);
  });
});

describe('barrage telegraphs (mass-war 砲 band)', () => {
  it('stay up until the last landing; other casts until the wind-up ends', () => {
    const fb = skill('fire_burst')!, st = skill('storm')!;
    expect(tgEndMs(fb)).toBe(fb.startup_ms + 1600);
    expect(tgEndMs(st)).toBe(st.startup_ms + 1400 + 2 * st.hit_interval_ms);
    expect(tgEndMs(skill('lightning')!)).toBe(skill('lightning')!.startup_ms);
    // the ranger's 一斉射 (arrow_rain) is a barrage too (kits round 4): one volley 1.4 s after it fires
    const ar = skill('arrow_rain')!;
    expect(tgEndMs(ar)).toBe(ar.startup_ms + 1400);
    expect(ar.range_m).toBeLessThanOrEqual(FXT.tg.enemy_area_m);
  });
  it('an enemy barrage is drawn out to 60 m, past its own reach', () => {
    expect(FXT.tg.enemy_area_m).toBeGreaterThanOrEqual(60);
    expect(castTgStyle('enemy', 'ground', 60)).not.toBeNull();
    expect(skill('storm')!.range_m).toBeLessThanOrEqual(FXT.tg.enemy_area_m);
  });
  it('removeUnstarted drops only the marks that have not started on their clock', () => {
    const layer = new TelegraphLayer(() => 0);
    const disc: Shape[] = [{ kind: 'disc', x: 0, z: 0, r: 6 }];
    layer.add('land-7-1000', disc, '#f00', 1000, 3000, 'remote');
    layer.add('land-7-5000', disc, '#f00', 5000, 7000, 'remote');
    layer.add('land-8-5000', disc, '#f00', 5000, 7000, 'remote');
    expect(layer.removeUnstarted('land-7-', 0, 2000)).toBe(1);
    expect(layer.removeUnstarted('land-7-', 0, 2000)).toBe(0);
    expect(layer.removeCast('land-8-5000')).toBe(1);
    expect(layer.removeCast('land-7-1000')).toBe(1);
  });
});

describe('cast telegraphs in a crowd', () => {
  const T = FXT.tg;
  it('mine always, as ever', () => {
    expect(castTgStyle('self', 'cone', 999)).toEqual({});
    expect(castTgStyle('self', 'ground', 999)).toEqual({});
  });
  it("an enemy's area mark bold and on top within enemy_area_m; its aimed marks as ever within enemy_dir_m", () => {
    for (const g of ['ground', 'circle', 'arc']) {
      expect(isAreaGeometry(g)).toBe(true);
      expect(castTgStyle('enemy', g, T.enemy_area_m)).toMatchObject({ order: 1 });
      expect(castTgStyle('enemy', g, T.enemy_area_m + 1)).toBeNull();
    }
    for (const g of ['cone', 'line', 'dash', 'projectile']) {
      expect(isAreaGeometry(g)).toBe(false);
      expect(castTgStyle('enemy', g, T.enemy_dir_m)).toEqual({});
      expect(castTgStyle('enemy', g, T.enemy_dir_m + 1)).toBeNull();
    }
  });
  it("an ally's area mark faint and steady within ally_area_m; its aimed marks never", () => {
    const a = castTgStyle('ally', 'ground', T.ally_area_m)!;
    expect(a.steady).toBe(true);
    expect(a.fill![0] + a.fill![1]).toBeLessThan(0.15);
    expect(castTgStyle('ally', 'ground', T.ally_area_m + 1)).toBeNull();
    expect(castTgStyle('ally', 'cone', 2)).toBeNull();
  });
});
