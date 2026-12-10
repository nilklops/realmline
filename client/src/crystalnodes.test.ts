import { describe, expect, it } from 'vitest';
import { CLUSTER, CrystalNodes, clusterScale, crystalCluster, minerNode, nodeHere, nodePlacements } from './crystalnodes';
import { MASTER, mapDef } from './master';
import { VOX, meshVoxArrays } from './voxlook';

const flat = (x: number, z: number) => 10 + x * 0.01 + z * 0.02;
const count = (g: { data: Uint32Array }) => g.data.reduce((n, v) => n + (v ? 1 : 0), 0);

describe('crystal node props', () => {
  it('stand at every map crystal node, on the ground, with the map reserve', () => {
    for (const id of ['twin_river_5', 'twin_river_50', 'crater_15']) {
      const md = mapDef(id)!;
      const ps = nodePlacements(md.crystals, flat);
      expect(ps.map((p) => p.id)).toEqual(md.crystals.map((c) => c.id));
      for (const [i, p] of ps.entries()) {
        const c = md.crystals[i];
        expect([p.x, p.z, p.reserve]).toEqual([c.x_m, c.z_m, c.reserve]);
        expect(p.y).toBeCloseTo(flat(c.x_m, c.z_m), 9);
      }
      const view = new CrystalNodes(ps, flat, MASTER.config.mining_range_m);
      expect(view.views.map((v) => [v.group.position.x, v.group.position.y, v.group.position.z])).toEqual(ps.map((p) => [p.x, p.y, p.z]));
      view.dispose();
    }
  });

  it('picks the nearest node in range like the server (3D from the ground point), live or dry', () => {
    const ps = [
      { id: 'a', x: 0, y: 0, z: 0, reserve: 10 },
      { id: 'b', x: 8, y: 0, z: 0, reserve: 10 },
    ];
    const r = 5;
    expect(nodeHere(ps, {}, [1, 0, 0], r)).toEqual({ node: ps[0], state: 'live' });
    expect(nodeHere(ps, {}, [5, 0, 0], r)!.node.id).toBe('b'); // 5 from a, 3 from b
    expect(nodeHere(ps, { a: 0 }, [1, 0, 0], r)).toEqual({ node: ps[0], state: 'dry' });
    expect(nodeHere(ps, {}, [0, 5.1, 0], r)).toBeNull(); // up on a ledge: out of range
    expect(nodeHere(ps, {}, [-6, 0, 0], r)).toBeNull();
  });

  it('shrinks with the reserve and keeps a stump when empty', () => {
    expect(clusterScale(100, 100)).toBe(1);
    expect(clusterScale(50, 100)).toBeCloseTo(0.8);
    expect(clusterScale(1, 100)).toBeGreaterThan(0.6);
    expect(clusterScale(0, 100)).toBe(0.6);
  });
});

describe('crystal cluster', () => {
  const g = crystalCluster();
  it('is 2.2 cm grains, about 3 m tall, with glowing tips that never overlap the body', () => {
    expect(VOX.charGrain).toBe(0.022);
    expect(g.body.sy * 0.022).toBeCloseTo(CLUSTER.height + CLUSTER.below, 1);
    expect(count(g.glow)).toBeGreaterThan(500);
    let top = 0;
    for (let i = 0; i < g.body.data.length; i++) {
      if (g.glow.data[i]) expect(g.body.data[i]).toBe(0);
      if (g.body.data[i] || g.glow.data[i]) top = Math.max(top, Math.floor(i / g.body.sx) % g.body.sy);
    }
    expect(g.origin[1] + (top + 1) * 0.022).toBeGreaterThan(2.8); // tall enough to read from 30 m
    expect(count(g.spent)).toBe(count(g.body) + count(g.glow)); // the empty node is the same shape
  });

  it('meshes to a modest triangle count (fine level)', () => {
    const tris = (meshVoxArrays(g.body, 0.022, { columns: true }).index.length + meshVoxArrays(g.glow, 0.022, { columns: true }).index.length) / 3;
    expect(tris).toBeLessThan(120000);
  });

  it('goes grey without glow or halo when the node is empty, and back on a refill', () => {
    const v = new CrystalNodes([{ id: 'c1', x: 0, y: 0, z: 0, reserve: 100 }], flat, 5);
    const [n] = v.views;
    const geoOf = () => (n.body.levels[0].object as import('three').Mesh).geometry;
    const full = geoOf();
    v.setLeft({ c1: 50 });
    expect(n.group.scale.x).toBeCloseTo(0.8);
    expect(n.glow.visible && n.halo.visible).toBe(true);
    v.setLeft({ c1: 0 });
    expect(n.spent).toBe(true);
    expect(n.glow.visible || n.halo.visible).toBe(false);
    expect(geoOf()).not.toBe(full);
    v.setLeft({}); // war start: map reserve again
    expect(n.spent).toBe(false);
    expect(geoOf()).toBe(full);
    expect(n.group.scale.x).toBe(1);
    v.dispose();
  });

  it('shows the range ring only near a node, laid at mining range on the ground', () => {
    const v = new CrystalNodes([{ id: 'c1', x: 50, y: flat(50, 50), z: 50, reserve: 100 }], flat, 5);
    v.update(0, [80, 0, 50]);
    expect(v.ring.visible).toBe(false);
    v.update(0, [53, 0, 50]);
    expect(v.ring.visible).toBe(true);
    const m = new (v.ring.instanceMatrix.array.constructor as Float32ArrayConstructor)(16);
    for (let i = 0; i < v.ring.count; i += 9) {
      m.set(v.ring.instanceMatrix.array.subarray(i * 16, i * 16 + 16));
      const [x, y, z] = [m[12], m[13], m[14]];
      expect(Math.hypot(x - 50, z - 50)).toBeCloseTo(5, 6);
      expect(y).toBeCloseTo(flat(x, z) + 0.1, 6);
    }
    v.dispose();
  });
});

describe('minerNode (Task 39 addition: who shows the pickaxe)', () => {
  const nodes = [{ id: 'a', x: 0, y: 0, z: 0, reserve: 10 }, { id: 'b', x: 20, y: 0, z: 0, reserve: 10 }];
  it('crouched (bit 0) on the ground (bit 1) at a live node in range: that node', () => {
    expect(minerNode(3, nodes, {}, [3, 0, 0], 5)?.id).toBe('a');
    expect(minerNode(3 | 4, nodes, {}, [18, 0, 0], 5)?.id).toBe('b');
  });
  it('not crouched, in the air, out of range or at a dry node: null', () => {
    expect(minerNode(2, nodes, {}, [3, 0, 0], 5)).toBeNull();
    expect(minerNode(1, nodes, {}, [3, 0, 0], 5)).toBeNull();
    expect(minerNode(3, nodes, {}, [10, 0, 0], 5)).toBeNull();
    expect(minerNode(3, nodes, { a: 0 }, [3, 0, 0], 5)).toBeNull();
  });
});
