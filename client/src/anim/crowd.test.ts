import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import type { ActorSample } from '../actors';
import { St } from '../protocol';
import { makeRig } from '../rigs';
import { BlobShadows, CROWD_BONES, CrowdBatch, bucketKey, growCap } from './crowd';
import { SkinRig, mulAffine } from './skinrig';

const s = (o: Partial<ActorSample> = {}): ActorSample => ({ x: 0, y: 0, z: 0, yaw: 0, state: St.Idle, flags: 2, hp: 1, maxHp: 1, statusBits: 0, ...o });
const count = (o: THREE.Object3D) => (o as unknown as { count: number }).count;
const ROW = (CROWD_BONES + 1) * 16;

describe('mulAffine', () => {
  it('is the 4×4 product for affine matrices', () => {
    const a = new THREE.Matrix4().compose(new THREE.Vector3(1, -2, 3), new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, 1.1, -0.7)), new THREE.Vector3(1, 2, 0.5));
    const b = new THREE.Matrix4().compose(new THREE.Vector3(-4, 0.5, 2), new THREE.Quaternion().setFromEuler(new THREE.Euler(-1.3, 0.2, 2.1)), new THREE.Vector3(0, 1, 3));
    const want = new THREE.Matrix4().multiplyMatrices(a, b).elements;
    const out = new Float32Array(20);
    mulAffine(a.elements, 0, b.elements, 0, out, 4);
    for (let i = 0; i < 16; i++) expect(out[4 + i]).toBeCloseTo(want[i], 5);
  });
});

describe('crowd buckets', () => {
  it('one bucket per model geometry, casting or not, opaque or faded', () => {
    expect(bucketKey(7, true, true)).not.toBe(bucketKey(7, false, true));
    expect(bucketKey(7, true, true)).not.toBe(bucketKey(7, true, false));
    expect(bucketKey(7, true, true)).not.toBe(bucketKey(8, true, true));
    expect(bucketKey(7, false, false)).toBe(bucketKey(7, false, false));
  });
  it('capacities grow in powers of two from the floor', () => {
    expect(growCap(1)).toBe(64);
    expect(growCap(64)).toBe(64);
    expect(growCap(65)).toBe(128);
    expect(growCap(300, 16)).toBe(512);
  });
});

describe('SkinRig as a crowd body', () => {
  const posed = (style: string, x: number): SkinRig => {
    const r = makeRig(0, style, false) as SkinRig;
    const act = { skill: 'basic_melee', geometry: 'cone' as const, t0: 0, startup: 200, active: 100, recovery: 450, yaw: 0.4 };
    for (let t = 0; t <= 160; t += 16) r.update(s({ x, y: 2, z: -3, yaw: 0.4, state: St.Startup }), act, t, 0.016, 2, null, 2);
    return r;
  };

  it('writeBones gives the matrices three skins its own mesh with: world × pose = boneWorld × boneInverse', () => {
    const r = posed('guardian', 5);
    const out = new Float32Array(ROW);
    r.writeBones(out, 0, true);
    r.root.updateMatrixWorld(true);
    const sk = r.mesh.skeleton, m = new THREE.Matrix4(), got = new Float32Array(16);
    for (let i = 0; i < sk.bones.length; i++) {
      m.multiplyMatrices(sk.bones[i].matrixWorld, sk.boneInverses[i]);
      mulAffine(out, CROWD_BONES * 16, out, i * 16, got, 0);
      for (let k = 0; k < 16; k++) expect(got[k]).toBeCloseTo(m.elements[k], 4);
    }
  });

  it('a pose that did not change is not written again; the world matrix is', () => {
    const r = posed('ranger', 1);
    const out = new Float32Array(ROW);
    r.writeBones(out, 0, true);
    out.fill(7, 0, CROWD_BONES * 16);
    r.root.position.x += 2;
    r.writeBones(out, 0, false);
    expect(out[0]).toBe(7);
    expect(out[CROWD_BONES * 16 + 12]).toBeCloseTo(r.root.position.x, 5);
    // a new pose (an update that applies) is written
    r.update(s({ x: 1, y: 2, z: -3, state: St.Idle }), null, 400, 0.016, 2, null, 2);
    r.writeBones(out, 0, false);
    expect(out[0]).not.toBe(7);
  });

  it('batched: its own meshes are not drawn and three no longer walks its tree; undrawn: neither', () => {
    const r = posed('pyromancer', 0);
    const scene = new THREE.Scene();
    scene.add(r.root);
    const hand = r.bone('handR');
    scene.updateMatrixWorld(true);
    const before = hand.matrixWorld.elements[12];
    r.setBatched(true);
    expect((r.mesh.material as THREE.Material).visible).toBe(false);
    r.root.position.x += 10;
    scene.updateMatrixWorld(true);
    expect(hand.matrixWorld.elements[12]).toBe(before);
    r.setBatched(false);
    expect((r.mesh.material as THREE.Material).visible).toBe(true);
    expect(r.body.visible).toBe(true);
    scene.updateMatrixWorld(true);
    expect(hand.matrixWorld.elements[12]).toBeCloseTo(before + 10, 4);
    r.setDrawn(false);
    expect(r.batchable).toBe(false);
    r.root.position.x += 10;
    scene.updateMatrixWorld(true);
    expect(hand.matrixWorld.elements[12]).toBeCloseTo(before + 10, 4);
  });

  it('a burning batched body still gets its flame placed (the head bone world matrix)', () => {
    const r = posed('vanguard', 3);
    r.setBurning(true, 0);
    r.setBatched(true);
    r.writeBones(new Float32Array(ROW), 0, true);
    expect(r.body.visible).toBe(true);
    const flame = new THREE.Vector3().setFromMatrixPosition(r.bone('head').children.find((c) => c.name === 'burn')!.matrixWorld);
    expect(flame.x).toBeCloseTo(3, 0);
    expect(flame.y).toBeGreaterThan(2.5);
    r.setBurning(false, 0);
    r.writeBones(new Float32Array(ROW), 0, false);
    expect(r.body.visible).toBe(false);
  });
});

describe('CrowdBatch', () => {
  it('bodies of one model share one instanced mesh; rows are kept from frame to frame and reused when freed', () => {
    const batch = new CrowdBatch();
    const a = makeRig(0, 'guardian', false) as SkinRig, b = makeRig(0, 'guardian', false) as SkinRig, c = makeRig(1, 'mender', false) as SkinRig;
    for (const r of [a, b, c]) r.update(s(), null, 0, 0.016, 0, null, 0);
    batch.begin();
    for (const r of [a, b, c]) batch.add(r, true);
    batch.end();
    expect(batch.stats.bodies).toBe(3);
    const shown = () => batch.group.children.filter((m) => m.visible);
    // guardian ×2 in one mesh; the mender's body, its staff glow and the halos
    expect(shown().map((m) => count(m)).sort()).toEqual([1, 1, 1, 2]);
    expect(batch.stats.halos).toBe(1);
    const rows = [a.crowdRow, b.crowdRow, c.crowdRow];
    expect(new Set(rows).size).toBe(3);
    // b leaves: its row is free at the end of the frame, a and c keep theirs
    batch.begin();
    batch.add(a, true);
    batch.add(c, false);
    batch.end();
    expect([a.crowdRow, c.crowdRow]).toEqual([rows[0], rows[2]]);
    expect(batch.stats.bodies).toBe(2);
    const d = makeRig(1, 'ranger', false) as SkinRig;
    d.update(s(), null, 0, 0.016, 0, null, 0);
    batch.begin();
    for (const r of [a, c, d]) batch.add(r, true);
    batch.end();
    expect(d.crowdRow).toBe(rows[1]);
    batch.dispose();
    // the models' shared attributes survive the batch
    expect(a.skinGeometry.getAttribute('position')).toBeDefined();
  });

  it('a faded body goes to the transparent mesh of its model, a far one to the mesh that casts no shadow', () => {
    const batch = new CrowdBatch();
    const rigs = [0, 1, 2].map(() => makeRig(0, 'vanguard', false) as SkinRig);
    for (const r of rigs) r.update(s(), null, 0, 0.016, 0, null, 0);
    rigs[1].setLook('allyStealth', 0);
    batch.begin();
    batch.add(rigs[0], true);
    batch.add(rigs[1], true);
    batch.add(rigs[2], false);
    batch.end();
    const shown = batch.group.children.filter((m) => m.visible) as THREE.Mesh[];
    expect(shown.length).toBe(3);
    expect(shown.filter((m) => (m.material as THREE.Material).transparent).length).toBe(1);
    expect(shown.filter((m) => m.castShadow).length).toBe(2);
    expect(shown.find((m) => !m.castShadow)!.userData.noShadow).toBe(true);
    batch.dispose();
  });

  it('grows past its first capacity', () => {
    const batch = new CrowdBatch();
    const rigs = Array.from({ length: 70 }, () => makeRig(0, 'guardian', false) as SkinRig);
    batch.begin();
    for (const r of rigs) batch.add(r, true);
    batch.end();
    expect(batch.stats.bodies).toBe(70);
    expect(new Set(rigs.map((r) => r.crowdRow)).size).toBe(70);
    expect(count(batch.group.children.find((m) => m.visible)!)).toBe(70);
    batch.dispose();
  });
});

describe('BlobShadows', () => {
  it('takes the rigs\' shadow meshes out of the scene and draws the visible ones as instances', () => {
    const scene = new THREE.Scene(), blobs = new BlobShadows(2);
    blobs.attach(scene);
    const rigs = [0, 1, 2, 3].map((i) => {
      const r = makeRig(0, 'guardian', false);
      r.update(s({ x: i * 2 }), null, 0, 0.016, 0, null, 0);
      scene.add(r.root, r.shadow);
      return r;
    });
    rigs[2].shadow.visible = false;
    blobs.begin();
    for (const r of rigs) blobs.add(r.shadow);
    blobs.end();
    expect(rigs.every((r) => r.shadow.parent === null)).toBe(true);
    expect(blobs.count).toBe(3);
    expect(blobs.mesh.count).toBe(3);
    expect(blobs.mesh.parent).toBe(scene);
    const m = new THREE.Matrix4();
    blobs.mesh.getMatrixAt(2, m);
    expect(m.elements[12]).toBeCloseTo(6, 5);
    blobs.dispose();
    expect(scene.children.includes(blobs.mesh)).toBe(false);
  });
});
