// Effect pools (spec 6.12): buffers allocated once, one draw each, nothing allocated per frame (6.13).
// The deterministic random, the ribbon pool that every weapon trail shares, the lit and additive cube
// pools, the translucent veil pool (the storm cloud), the arrow pool, and FxPools: all five in one group, a draw
// each while in use.
import * as THREE from 'three/webgpu';
import { FXT } from './master';
import { VoxGrid, meshVoxArrays } from './voxcore';

type V3 = readonly [number, number, number];

/** deterministic random (mulberry32): the same seed replays the same particles */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** a sample farther than this (m, either end point) from its key's previous one starts a new strip */
export const RIBBON_BREAK_M = 1.5;

/** the inner row is drawn a little darker than the middle and outer rows, so the band reads as a blade edge */
const INNER_SHADE = 0.85;

/**
 * Every ribbon (weapon trail) in one mesh. Each sample is 3 rows of the band: the inner end `a`, the
 * middle and the outer end `b`. Consecutive samples of one key are joined by 4 triangles; samples of
 * different keys never are, and a jump of more than RIBBON_BREAK_M starts a new strip. Samples live in a
 * ring of maxSamples slots (a full ring drops the oldest); a sample's vertices sit in its slot, and
 * step() rewrites the colours (age fade) and the index list of the joined segments.
 */
export class RibbonPool {
  readonly mesh: THREE.Mesh;
  private readonly max: number;
  private readonly pos: Float32Array;
  private readonly col: Float32Array;
  private readonly idx: Uint16Array | Uint32Array;
  private readonly posAttr: THREE.BufferAttribute;
  private readonly colAttr: THREE.BufferAttribute;
  private readonly idxAttr: THREE.BufferAttribute;
  // per slot
  private readonly time: Float64Array;
  /** the sample's own life (ms); 0: the life step() is given */
  private readonly life: Float32Array;
  private readonly alpha: Float32Array;
  private readonly rgb: Float32Array;
  /** the ribbon key of the sample in the slot */
  private readonly keyOf: Float64Array;
  /** the sequence number held by the slot (−1: empty) */
  private readonly seq: Float64Array;
  /** the slot of the previous sample of the same strip and its sequence number (−1: starts a strip) */
  private readonly prevSlot: Int32Array;
  private readonly prevSeq: Float64Array;
  /** ring: head is the oldest live slot */
  private head = 0;
  private count = 0;
  private nextSeq = 0;
  /** key → the slot of its newest sample */
  private readonly lastOf = new Map<number, number>();
  private drawn = 0;

  constructor(maxSamples: number) {
    const n = (this.max = Math.max(2, maxSamples | 0));
    this.pos = new Float32Array(n * 9);
    this.col = new Float32Array(n * 12);
    this.idx = n * 3 <= 65535 ? new Uint16Array(n * 12) : new Uint32Array(n * 12);
    this.keyOf = new Float64Array(n);
    this.time = new Float64Array(n);
    this.life = new Float32Array(n);
    this.alpha = new Float32Array(n);
    this.rgb = new Float32Array(n * 3);
    this.seq = new Float64Array(n).fill(-1);
    this.prevSlot = new Int32Array(n).fill(-1);
    this.prevSeq = new Float64Array(n).fill(-1);
    const geo = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage);
    this.colAttr = new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage);
    this.idxAttr = new THREE.BufferAttribute(this.idx, 1).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.posAttr);
    geo.setAttribute('color', this.colAttr);
    geo.setIndex(this.idxAttr);
    geo.setDrawRange(0, 0);
    this.mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
    this.mesh.name = 'ribbons';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 3;
    this.mesh.visible = false;
  }

  /** samples held */
  get live(): number {
    return this.count;
  }

  /**
   * A new sample of ribbon `key` at time `now` (ms): the band from a to b, alpha default 1. lifeMs: the
   * sample's own fade time (a slash wave or a ground streak); 0 or absent: the life step() is given.
   */
  add(key: number, a: V3, b: V3, colour: THREE.Color, now: number, alpha = 1, lifeMs = 0): void {
    if (this.count === this.max) this.dropOldest();
    const s = (this.head + this.count) % this.max;
    this.count++;
    const q = this.nextSeq++;
    this.seq[s] = q;
    this.keyOf[s] = key;
    this.time[s] = now;
    this.life[s] = lifeMs > 0 ? lifeMs : 0;
    this.alpha[s] = alpha;
    this.rgb[s * 3] = colour.r;
    this.rgb[s * 3 + 1] = colour.g;
    this.rgb[s * 3 + 2] = colour.b;
    const p = this.pos, o = s * 9;
    p[o] = a[0]; p[o + 1] = a[1]; p[o + 2] = a[2];
    p[o + 3] = (a[0] + b[0]) / 2; p[o + 4] = (a[1] + b[1]) / 2; p[o + 5] = (a[2] + b[2]) / 2;
    p[o + 6] = b[0]; p[o + 7] = b[1]; p[o + 8] = b[2];
    // join to the key's previous sample unless it is gone or the band jumped
    let prev = this.lastOf.get(key) ?? -1;
    if (prev >= 0 && (!this.holds(prev, key) || far(p, prev * 9, o) || far(p, prev * 9 + 6, o + 6))) prev = -1;
    this.prevSlot[s] = prev;
    this.prevSeq[s] = prev >= 0 ? this.seq[prev] : -1;
    this.lastOf.set(key, s);
  }

  /** drops samples older than their life (their own, else lifeMs) and rewrites the buffers for this frame */
  step(now: number, lifeMs: number): void {
    // the ring drops in order: a long-lived sample at the head holds the ones behind it (they draw clear)
    while (this.count > 0 && now - this.time[this.head] > (this.life[this.head] || lifeMs)) this.dropOldest();
    for (const [k, s] of this.lastOf) if (!this.holds(s, k)) this.lastOf.delete(k);
    if (this.count === 0 && this.drawn === 0) return; // nothing then, nothing now: no upload
    const col = this.col, rgb = this.rgb, idx = this.idx;
    let ni = 0;
    for (let i = 0; i < this.count; i++) {
      const s = (this.head + i) % this.max;
      const f = Math.max(0, 1 - (now - this.time[s]) / (this.life[s] || lifeMs));
      const ps = this.prevSlot[s];
      const joined = ps >= 0 && this.seq[ps] === this.prevSeq[s];
      // stepped bands like the grains: inner row 0.75 / 0.5 / 0.25, the outer row only in the fresh
      // half; a strip's first sample is clear so its tail tapers
      const tail = joined ? this.alpha[s] : 0;
      const kIn = (f > 0.66 ? 0.75 : f > 0.33 ? 0.5 : f > 0 ? 0.25 : 0) * tail;
      const kOut = (f > 0.5 ? 0.7 : 0) * tail;
      const r = rgb[s * 3], g = rgb[s * 3 + 1], b = rgb[s * 3 + 2], o = s * 12;
      col[o] = r * INNER_SHADE; col[o + 1] = g * INNER_SHADE; col[o + 2] = b * INNER_SHADE; col[o + 3] = kIn;
      col[o + 4] = r; col[o + 5] = g; col[o + 6] = b; col[o + 7] = Math.max(kIn, kOut);
      col[o + 8] = r; col[o + 9] = g; col[o + 10] = b; col[o + 11] = kOut;
      if (!joined) continue;
      // 2 quads (inner–middle, middle–outer) between the previous sample's rows and this one's
      for (let row = 0; row < 2; row++) {
        const a = ps * 3 + row, c = s * 3 + row;
        idx[ni++] = a; idx[ni++] = a + 1; idx[ni++] = c;
        idx[ni++] = a + 1; idx[ni++] = c + 1; idx[ni++] = c;
      }
    }
    this.drawn = ni;
    this.mesh.geometry.setDrawRange(0, ni);
    this.mesh.visible = ni > 0;
    this.posAttr.needsUpdate = true;
    this.colAttr.needsUpdate = true;
    this.idxAttr.needsUpdate = true;
  }

  /** drops every sample */
  clear(): void {
    while (this.count > 0) this.dropOldest();
    this.lastOf.clear();
    this.drawn = 0;
    this.mesh.geometry.setDrawRange(0, 0);
    this.mesh.visible = false;
  }

  /** whether the slot still holds a sample of key */
  private holds(slot: number, key: number): boolean {
    return this.seq[slot] >= 0 && this.keyOf[slot] === key;
  }

  private dropOldest(): void {
    this.seq[this.head] = -1;
    this.head = (this.head + 1) % this.max;
    this.count--;
  }
}

/** whether two points of the position buffer are more than RIBBON_BREAK_M apart */
function far(p: Float32Array, i: number, j: number): boolean {
  const dx = p[i] - p[j], dy = p[i + 1] - p[j + 1], dz = p[i + 2] - p[j + 2];
  return dx * dx + dy * dy + dz * dz > RIBBON_BREAK_M * RIBBON_BREAK_M;
}

/**
 * One cube to spawn. Units: life s, vel m/s, g m/s² (default −14), drag 1/s (default 0.5), grow = scale
 * gain over life (default 0), spin rad/s (default 12). bounce (default true): the first touch of the
 * terrain rebounds at 0.3 of the fall speed; false lands without the rebound. hold: full size until death
 * (no shrink-away fade, no grow). align: no random start rotation and no spin (stacked pillars, streaks).
 */
export interface CubeSpawn {
  pos: V3; vel: V3; size: number; life: number; colour: THREE.Color;
  g?: number; drag?: number; grow?: number; spin?: number; bounce?: boolean; hold?: boolean; align?: boolean;
}

// scratch for matrix writes (no per-frame allocation, spec 6.13)
const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _e = new THREE.Euler();
const _d = new THREE.Vector3();
const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);
const FORWARD = new THREE.Vector3(0, 0, 1);

/** past this many queued ranges an attribute falls back to one full upload (the renderer was not drawing it) */
const MAX_RANGES = 8;

/** queues the instance span [lo, hi] of an attribute for upload */
function flagSpan(attr: THREE.BufferAttribute, lo: number, hi: number): void {
  if (hi < lo) return;
  if (attr.updateRanges.length >= MAX_RANGES) attr.clearUpdateRanges(); // no ranges: the whole buffer goes up
  else attr.addUpdateRange(lo * attr.itemSize, (hi - lo + 1) * attr.itemSize);
  attr.needsUpdate = true;
}

/**
 * Up to `cap` voxel cubes in one InstancedMesh (spec 6.12; the spike's CubePool, fixed): state in typed
 * arrays allocated once, only live slots are written (a dying one is zeroed once), mesh.count is the
 * high-water mark of live slots, uploads cover only the written span, and a cube rests on the terrain
 * height after one bounce. A full pool reuses the oldest cube (ring order).
 */
export class CubePool {
  readonly mesh: THREE.InstancedMesh;
  private readonly cap: number;
  private readonly alive: Uint8Array;
  private readonly bounced: Uint8Array;
  private readonly flags: Uint8Array; // bit 0: bounce, bit 1: hold
  /** per slot: x y z, vx vy vz, rx ry rz, wx wy wz */
  private readonly st: Float32Array;
  /** per slot: size, age, life, g, drag, grow */
  private readonly pr: Float32Array;
  private readonly colAttr: THREE.InstancedBufferAttribute;
  private next = 0;
  private highWater = 0;
  private nLive = 0;
  private rand = rng(1);
  private colLo = Infinity;
  private colHi = -1;

  constructor(cap: number, mat: THREE.Material) {
    const n = (this.cap = Math.max(1, cap | 0));
    this.alive = new Uint8Array(n);
    this.bounced = new Uint8Array(n);
    this.flags = new Uint8Array(n);
    this.st = new Float32Array(n * 12);
    this.pr = new Float32Array(n * 6);
    this.mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), mat, n);
    this.mesh.frustumCulled = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.colAttr = new THREE.InstancedBufferAttribute(new Float32Array(n * 3).fill(1), 3);
    this.colAttr.setUsage(THREE.DynamicDrawUsage);
    this.mesh.instanceColor = this.colAttr;
    this.mesh.instanceMatrix.array.fill(0); // every slot starts zero-scaled
    this.mesh.count = 0;
  }

  /** cubes alive */
  get live(): number {
    return this.nLive;
  }

  /**
   * The fx budget's lite path (fxbudget.ts): while keep > 1 only 1 in `keep` spawns is taken and each lives
   * lifeMul as long. FxPools.lite sets both pools.
   */
  keep = 1;
  lifeMul = 1;
  private skip = 0;
  /** spawns taken since the pool was made (the budget's measure) */
  spawned = 0;

  /** starts a new thinning run (the next spawn is taken) */
  resetThin(): void {
    this.skip = 0;
  }

  spawn(c: CubeSpawn): void {
    if (this.keep > 1 && this.skip++ % this.keep !== 0) return;
    this.spawned++;
    const i = this.next;
    this.next = (this.next + 1) % this.cap;
    if (!this.alive[i]) this.nLive++;
    this.alive[i] = 1;
    this.bounced[i] = 0;
    this.flags[i] = (c.bounce === false ? 0 : 1) | (c.hold ? 2 : 0);
    const st = this.st, o = i * 12, spin = c.align ? 0 : c.spin ?? 12, r = this.rand;
    st[o] = c.pos[0]; st[o + 1] = c.pos[1]; st[o + 2] = c.pos[2];
    st[o + 3] = c.vel[0]; st[o + 4] = c.vel[1]; st[o + 5] = c.vel[2];
    const turn = c.align ? 0 : 3;
    st[o + 6] = r() * turn; st[o + 7] = r() * turn; st[o + 8] = 0;
    st[o + 9] = (r() - 0.5) * spin; st[o + 10] = (r() - 0.5) * spin; st[o + 11] = (r() - 0.5) * spin;
    const pr = this.pr, q = i * 6;
    pr[q] = c.size; pr[q + 1] = 0; pr[q + 2] = c.life * this.lifeMul; pr[q + 3] = c.g ?? -14; pr[q + 4] = c.drag ?? 0.5; pr[q + 5] = c.grow ?? 0;
    const col = this.colAttr.array as Float32Array;
    col[i * 3] = c.colour.r; col[i * 3 + 1] = c.colour.g; col[i * 3 + 2] = c.colour.b;
    if (i < this.colLo) this.colLo = i;
    if (i > this.colHi) this.colHi = i;
    if (i + 1 > this.highWater) this.mesh.count = this.highWater = i + 1;
  }

  step(dt: number, groundAt: (x: number, z: number) => number): void {
    const st = this.st, pr = this.pr, mesh = this.mesh;
    let lo = Infinity, hi = -1;
    for (let i = 0; i < this.highWater; i++) {
      if (!this.alive[i]) continue;
      if (i < lo) lo = i;
      hi = i;
      const o = i * 12, q = i * 6;
      const age = (pr[q + 1] += dt), life = pr[q + 2];
      if (age >= life) {
        this.alive[i] = 0;
        this.nLive--;
        mesh.setMatrixAt(i, ZERO);
        continue;
      }
      const size = pr[q];
      st[o + 4] += pr[q + 3] * dt;
      const k = Math.exp(-pr[q + 4] * dt);
      st[o + 3] *= k; st[o + 4] *= k; st[o + 5] *= k;
      st[o] += st[o + 3] * dt; st[o + 1] += st[o + 4] * dt; st[o + 2] += st[o + 5] * dt;
      const floor = groundAt(st[o], st[o + 2]) + size / 2;
      if (st[o + 1] < floor) {
        st[o + 1] = floor;
        if (!this.bounced[i] && this.flags[i] & 1) st[o + 4] = Math.abs(st[o + 4]) * 0.3;
        else st[o + 4] = 0;
        this.bounced[i] = 1;
        st[o + 3] *= 0.5; st[o + 5] *= 0.5;
        st[o + 9] *= 0.5; st[o + 10] *= 0.5; st[o + 11] *= 0.5;
      }
      st[o + 6] += st[o + 9] * dt; st[o + 7] += st[o + 10] * dt; st[o + 8] += st[o + 11] * dt;
      let scale = size;
      if (!(this.flags[i] & 2)) {
        const t = age / life;
        // the fade: a voxel shrinks away over the last 45 % of its life (no transparency to sort)
        const fade = t < 0.55 ? 1 : 1 - (t - 0.55) / 0.45;
        scale = size * fade * (1 + pr[q + 5] * t);
      }
      _p.set(st[o], st[o + 1], st[o + 2]);
      _q.setFromEuler(_e.set(st[o + 6], st[o + 7], st[o + 8]));
      _s.setScalar(scale);
      mesh.setMatrixAt(i, _m.compose(_p, _q, _s));
    }
    if (this.nLive === 0) {
      this.highWater = 0;
      this.next = 0;
    }
    mesh.count = this.highWater;
    flagSpan(mesh.instanceMatrix, lo, hi);
    flagSpan(this.colAttr, this.colLo, this.colHi);
    this.colLo = Infinity;
    this.colHi = -1;
  }

  /** every cube gone (each live slot zeroed once) */
  clear(): void {
    let lo = Infinity, hi = -1;
    for (let i = 0; i < this.highWater; i++) {
      if (!this.alive[i]) continue;
      this.alive[i] = 0;
      this.mesh.setMatrixAt(i, ZERO);
      if (i < lo) lo = i;
      hi = i;
    }
    flagSpan(this.mesh.instanceMatrix, lo, hi);
    this.nLive = this.highWater = this.next = 0;
    this.mesh.count = 0;
    this.rand = rng(1);
  }
}

/** arrows in flight or stuck at once (spec 6.12: arrow_rain is 20–30) */
export const ARROW_CAP = 64;
/** how long a landed arrow stays stuck where it hit (ms) */
export const ARROW_STICK_MS = 400;

/** shaft grains (0.7 m of 0.022 m grains), head grains, fletching grains along the shaft */
const ARROW_SHAFT = 32, ARROW_HEAD = 3, ARROW_FLETCH = 2;

/**
 * One voxel arrow pointing +z with its tip at the origin: a 1-grain shaft, a 3-grain head whose back
 * grain is widened to a cross (the barbs), and 2-grain fins on four sides at the tail (the fletching).
 * The head and fletching colours default to steel and feather.
 */
export function arrowGeometry(head = 0xcfd3d6, fletch = 0xf2efe6): THREE.BufferGeometry {
  const G = 0.022, L = ARROW_SHAFT + ARROW_HEAD;
  const g = new VoxGrid(3, 3, L);
  for (let z = 0; z < ARROW_SHAFT; z++) g.set(1, 1, z, 0x8b6f3a);
  for (let z = ARROW_SHAFT; z < L; z++) g.set(1, 1, z, head);
  for (const [x, y] of [[0, 1], [2, 1], [1, 0], [1, 2]]) {
    g.set(x, y, ARROW_SHAFT, head);
    for (let z = 0; z < ARROW_FLETCH; z++) g.set(x, y, z, fletch);
  }
  const a = meshVoxArrays(g, G, { origin: [-1.5 * G, -1.5 * G, -L * G] });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(a.position, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(a.color, 3));
  geo.setIndex(new THREE.BufferAttribute(a.index, 1));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Up to `cap` voxel arrows in one InstancedMesh: each is hidden until t0, flies from → to over flightMs
 * pointing along its path, stays stuck at `to` for ARROW_STICK_MS, then is zeroed. A full pool reuses the oldest arrow;
 * mesh.count follows the same high-water rule as CubePool.
 */
export class ArrowPool {
  readonly mesh: THREE.InstancedMesh;
  private readonly cap: number;
  private readonly alive: Uint8Array;
  /** per slot: from xyz, to xyz */
  private readonly ends: Float32Array;
  private readonly t0: Float64Array;
  private readonly flight: Float64Array;
  private next = 0;
  private highWater = 0;
  private nLive = 0;

  constructor(cap: number) {
    const n = (this.cap = Math.max(1, cap | 0));
    this.alive = new Uint8Array(n);
    this.ends = new Float32Array(n * 6);
    this.t0 = new Float64Array(n);
    this.flight = new Float64Array(n);
    this.mesh = new THREE.InstancedMesh(arrowGeometry(), new THREE.MeshLambertMaterial({ vertexColors: true }), n);
    this.mesh.name = 'arrows';
    this.mesh.frustumCulled = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.instanceMatrix.array.fill(0);
    this.mesh.count = 0;
  }

  /** arrows in flight or stuck */
  get live(): number {
    return this.nLive;
  }

  /** an arrow from `from` at t0 (ms) landing at `to` flightMs later */
  spawn(from: V3, to: V3, t0: number, flightMs: number): void {
    const i = this.next;
    this.next = (this.next + 1) % this.cap;
    if (!this.alive[i]) this.nLive++;
    this.alive[i] = 1;
    const e = this.ends, o = i * 6;
    e[o] = from[0]; e[o + 1] = from[1]; e[o + 2] = from[2];
    e[o + 3] = to[0]; e[o + 4] = to[1]; e[o + 5] = to[2];
    this.t0[i] = t0;
    this.flight[i] = Math.max(1, flightMs);
    if (i + 1 > this.highWater) this.highWater = i + 1;
  }

  step(now: number): void {
    const e = this.ends, mesh = this.mesh;
    let lo = Infinity, hi = -1;
    for (let i = 0; i < this.highWater; i++) {
      if (!this.alive[i]) continue;
      if (i < lo) lo = i;
      hi = i;
      const k = (now - this.t0[i]) / this.flight[i];
      if (now >= this.t0[i] + this.flight[i] + ARROW_STICK_MS) {
        this.alive[i] = 0;
        this.nLive--;
        mesh.setMatrixAt(i, ZERO);
        continue;
      }
      if (k < 0) {
        // not launched yet (a volley's later arrows): drawn nowhere
        mesh.setMatrixAt(i, ZERO);
        continue;
      }
      const t = Math.min(1, k), o = i * 6;
      _p.set(e[o] + (e[o + 3] - e[o]) * t, e[o + 1] + (e[o + 4] - e[o + 1]) * t, e[o + 2] + (e[o + 5] - e[o + 2]) * t);
      _d.set(e[o + 3] - e[o], e[o + 4] - e[o + 1], e[o + 5] - e[o + 2]);
      if (_d.lengthSq() > 1e-12) _q.setFromUnitVectors(FORWARD, _d.normalize());
      else _q.identity();
      _s.setScalar(1);
      mesh.setMatrixAt(i, _m.compose(_p, _q, _s));
    }
    if (this.nLive === 0) {
      this.highWater = 0;
      this.next = 0;
    }
    mesh.count = this.highWater;
    flagSpan(mesh.instanceMatrix, lo, hi);
  }

  /** every arrow gone */
  clear(): void {
    let lo = Infinity, hi = -1;
    for (let i = 0; i < this.highWater; i++) {
      if (!this.alive[i]) continue;
      this.alive[i] = 0;
      this.mesh.setMatrixAt(i, ZERO);
      if (i < lo) lo = i;
      hi = i;
    }
    flagSpan(this.mesh.instanceMatrix, lo, hi);
    this.nLive = this.highWater = this.next = 0;
    this.mesh.count = 0;
  }
}

/** the veil pool's size (translucent cloud cubes: a few storms at once) and its opacity */
export const VEIL_CAP = 512;
export const VEIL_OPACITY = 0.6;

/**
 * Every pooled effect (spec 6.12): lit cubes (debris, ice, earth), additive cubes (sparks, fire,
 * lightning, poison glow), translucent veil cubes (the storm cloud, round 16), the ribbons (weapon trails)
 * and the arrows, all in `group`: one draw each while in use.
 */
export class FxPools {
  readonly group = new THREE.Group();
  readonly lit: CubePool;
  readonly add: CubePool;
  /** lit, see-through, no depth write: soft volumes (the storm cloud) */
  readonly veil: CubePool;
  readonly ribbons: RibbonPool;
  readonly arrows: ArrowPool;

  constructor(ribbonSamples = 1024) {
    this.lit = new CubePool(FXT.pool_lit, new THREE.MeshLambertMaterial({ color: '#ffffff' }));
    this.lit.mesh.name = 'fx-lit';
    this.add = new CubePool(FXT.pool_add, new THREE.MeshBasicMaterial({ color: '#ffffff', blending: THREE.AdditiveBlending, transparent: true, depthWrite: false }));
    this.add.mesh.name = 'fx-add';
    this.veil = new CubePool(VEIL_CAP, new THREE.MeshLambertMaterial({ color: '#ffffff', transparent: true, opacity: VEIL_OPACITY, depthWrite: false }));
    this.veil.mesh.name = 'fx-veil';
    this.ribbons = new RibbonPool(ribbonSamples);
    this.arrows = new ArrowPool(ARROW_CAP);
    this.group.name = 'fx-pools';
    this.group.add(this.lit.mesh, this.veil.mesh, this.add.mesh, this.ribbons.mesh, this.arrows.mesh);
  }

  /** the draws the pools cost this frame (0–5): instanced pools with mesh.count > 0, the ribbons while visible */
  get draws(): number {
    let n = 0;
    for (const o of this.group.children) {
      const m = o as THREE.Mesh & Partial<THREE.InstancedMesh>;
      if (!m.visible) continue;
      if (m.isInstancedMesh ? m.count! > 0 : m.geometry.drawRange.count > 0) n++;
    }
    return n;
  }

  /**
   * The fx budget's lite path on (keep 1 in fx.budget.lite_keep cubes, lite_life as long unless shorten is false:
   * the status looks' still cubes must outlive a refresh) or off (every cube, full life). reset: the run restarts, so
   * the same seeded spawns keep the same subset (the still looks); else the count runs on across effects, so a run
   * of one-cube spawns (a tail) thins too. Callers turn it on round a lite effect's spawns and off after.
   */
  lite(on: boolean, shorten = true, reset = false): void {
    const B = FXT.budget;
    for (const p of [this.lit, this.add, this.veil]) {
      p.keep = on ? Math.max(1, B.lite_keep | 0) : 1;
      p.lifeMul = on && shorten ? B.lite_life : 1;
      if (reset) p.resetThin();
    }
  }

  /** now: ms (ribbons, arrows); dt: s (cubes); groundAt: the terrain height the cubes land on */
  step(now: number, dt: number, groundAt: (x: number, z: number) => number): void {
    this.lit.step(dt, groundAt);
    this.add.step(dt, groundAt);
    this.veil.step(dt, groundAt);
    this.ribbons.step(now, FXT.trail_life_ms);
    this.arrows.step(now);
  }

  clear(): void {
    this.lit.clear();
    this.add.clear();
    this.veil.clear();
    this.ribbons.clear();
    this.arrows.clear();
  }
}
