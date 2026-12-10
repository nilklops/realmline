// Ambient motion (M10): falling snow, rising embers, drifting ash, petals and leaves, fireflies, dust motes, low
// mist banks and birds circling high over the map. Every layer is one instanced draw animated on the GPU from the
// time and a per-instance seed: the particles live in a box that moves with the camera (wrapped), so nothing is
// updated per frame on the CPU. Counts follow the theme and the graphics quality.
import * as THREE from 'three/webgpu';
import {
  attribute, cameraPosition, clamp, cos, float, max, min, mix, mod, positionLocal, sin, smoothstep, time, uv, vec3, vec4,
} from 'three/tsl';
import { type Theme, hexRGB } from './biome';
import type { MapData } from './terrain';

type V3N = THREE.Node<'vec3'>;
type FN = THREE.Node<'float'>;
const c3 = (h: string): V3N => {
  const c = hexRGB(h);
  return vec3(Math.pow(c[0], 2.2), Math.pow(c[1], 2.2), Math.pow(c[2], 2.2));
};

function rng(seed: number): () => number {
  let s = (seed * 2654435761) >>> 0 || 1;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
}

interface Layer {
  /** count at full strength (theme 1, quality high) */
  n: number;
  /** the box round the camera (m): x/z half-width, y below and above the camera */
  half: number;
  below: number;
  above: number;
  /** velocity (m/s) and the side-to-side sway (m) */
  vel: [number, number, number];
  sway: number;
  /** size of one particle (m): x, y, z */
  size: [number, number, number];
  colors: string[];
  additive?: boolean;
  /** brightness flicker (embers, fireflies) */
  flicker?: number;
  opacity?: number;
  /** tumble: the particle's flat side turns as it falls (petals, leaves) */
  tumble?: boolean;
}

const LAYERS: Record<'snow' | 'embers' | 'ash' | 'petals' | 'leaves' | 'fireflies' | 'dust', Layer> = {
  snow: { n: 2600, half: 34, below: 8, above: 22, vel: [0.35, -1.25, 0.15], sway: 0.6, size: [0.07, 0.07, 0.07], colors: ['#ffffff', '#eef4ff'] },
  embers: { n: 700, half: 30, below: 6, above: 18, vel: [0.25, 1.1, 0.1], sway: 1.2, size: [0.06, 0.06, 0.06], colors: ['#ff6a1a', '#ffb040', '#ff4010'], additive: true, flicker: 1 },
  ash: { n: 1300, half: 32, below: 6, above: 20, vel: [0.5, -0.45, 0.2], sway: 1, size: [0.06, 0.03, 0.06], colors: ['#7a7470', '#a8a29c', '#4a4644'] },
  petals: { n: 520, half: 26, below: 4, above: 14, vel: [0.9, -0.55, 0.3], sway: 1.4, size: [0.09, 0.02, 0.07], colors: ['#f6c0d0', '#ffffff', '#f0a8c0'], tumble: true },
  leaves: { n: 420, half: 26, below: 4, above: 14, vel: [0.7, -0.8, 0.25], sway: 1.6, size: [0.11, 0.02, 0.09], colors: ['#e8a83a', '#d8682a', '#c8402a', '#e8c84a'], tumble: true },
  fireflies: { n: 320, half: 24, below: 7, above: 2, vel: [0.05, 0.05, 0.05], sway: 1.2, size: [0.05, 0.05, 0.05], colors: ['#d8ff7a', '#fff0a0'], additive: true, flicker: 1 },
  dust: { n: 420, half: 26, below: 5, above: 10, vel: [0.8, 0.05, 0.3], sway: 0.8, size: [0.035, 0.035, 0.035], colors: ['#e8d8b8', '#d8c098'], opacity: 0.55 },
};

/** one particle layer as an instanced cube field wrapped round the camera */
function particleLayer(name: string, L: Layer, count: number, seed: number, light: number): THREE.InstancedMesh {
  const geo = new THREE.BoxGeometry(L.size[0], L.size[1], L.size[2]);
  const r = rng(seed);
  const sd = new Float32Array(count * 4);
  for (let i = 0; i < count * 4; i++) sd[i] = r();
  geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(sd, 4));
  const s = attribute('aSeed', 'vec4');
  const box = vec3(L.half * 2, L.below + L.above, L.half * 2);
  const t = time;
  const swayV = vec3(sin(t.mul(0.7).add(s.w.mul(40))).mul(L.sway), sin(t.mul(1.3).add(s.x.mul(30))).mul(L.sway * 0.3), cos(t.mul(0.6).add(s.y.mul(50))).mul(L.sway));
  const drift = vec3(...L.vel).mul(t.mul(s.w.mul(0.5).add(0.75)));
  const origin = cameraPosition.sub(vec3(L.half, L.below, L.half));
  // the particle's place in the box, wrapped so the field moves with the camera
  const local = mod(s.xyz.mul(box).add(drift).add(swayV).sub(origin), box);
  const world = local.add(origin);
  // shrink to nothing near the box faces (no popping at the wrap)
  const edge = min(min(min(local.x, box.x.sub(local.x)), min(local.z, box.z.sub(local.z))), min(local.y, box.y.sub(local.y)));
  // and near the camera itself (a flake right at the lens would fill the screen)
  const camD = world.sub(cameraPosition).length();
  const k = smoothstep(0, 2.5, edge).mul(smoothstep(0.6, 3.5, camD));
  let p: V3N = positionLocal.mul(k.mul(s.z.mul(0.6).add(0.7)));
  if (L.tumble) {
    const a = t.mul(s.x.mul(3).add(1.5)).add(s.y.mul(20));
    const ca = cos(a), sa = sin(a);
    p = vec3(p.x.mul(ca).sub(p.y.mul(sa)), p.x.mul(sa).add(p.y.mul(ca)), p.z);
  }
  const mat = new THREE.MeshBasicNodeMaterial({ transparent: !!(L.additive || L.opacity), depthWrite: !(L.additive || L.opacity), fog: !L.additive });
  if (L.additive) mat.blending = THREE.AdditiveBlending;
  mat.positionNode = p.add(world);
  const cols = L.colors.map(c3);
  const pick = s.y;
  let col: V3N = cols[0];
  for (let i = 1; i < cols.length; i++) col = mix(col, cols[i], smoothstep(i / cols.length - 0.001, i / cols.length, pick));
  let bright: FN = float(L.additive ? 1.6 : light);
  if (L.flicker) bright = bright.mul(sin(t.mul(s.x.mul(5).add(3)).add(s.z.mul(60))).mul(0.45).add(0.6));
  mat.colorNode = vec4(col.mul(bright), float(L.opacity ?? 1));
  const m = new THREE.InstancedMesh(geo, mat, count);
  m.frustumCulled = false;
  m.name = `ambient-${name}`;
  return m;
}

/** low mist banks: big soft flat sheets drifting slowly a little over the camera's ground */
function mistLayer(count: number, fog: string, seed: number, map: MapData): THREE.InstancedMesh {
  const geo = new THREE.PlaneGeometry(1, 1);
  geo.rotateX(-Math.PI / 2);
  const r = rng(seed);
  const sd = new Float32Array(count * 4);
  for (let i = 0; i < count * 4; i++) sd[i] = r();
  geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(sd, 4));
  const s = attribute('aSeed', 'vec4');
  const half = 70;
  const box = vec3(half * 2, 1, half * 2);
  const origin = cameraPosition.sub(vec3(half, 0, half));
  const drift = vec3(0.6, 0, 0.25).mul(time.mul(s.w.mul(0.5).add(0.6)));
  const local = mod(vec3(s.x, 0, s.z).mul(box).add(drift).sub(origin), box);
  const edge = min(min(local.x, box.x.sub(local.x)), min(local.z, box.z.sub(local.z)));
  const size = s.y.mul(16).add(12).mul(smoothstep(0, 14, edge));
  // the sheets float at the map's low ground (the lowest band), a little above it, rising and falling slowly
  let lowY = Infinity;
  for (let i = 0; i < map.hf.h.length; i += 7) lowY = Math.min(lowY, map.hf.h[i]);
  const y = float(lowY + 1.2).add(s.x.mul(3.5)).add(sin(time.mul(0.2).add(s.z.mul(9))).mul(0.4));
  const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
  mat.positionNode = positionLocal.mul(size).add(vec3(local.x.add(origin.x), y, local.z.add(origin.z)));
  const d = uv().sub(0.5).length().mul(2);
  const a = float(1).sub(smoothstep(0.2, 1, d)).mul(0.28);
  // thinner up close, so the camera never sits in a flat sheet
  const near = smoothstep(2, 10, max(float(0), cameraPosition.y.sub(y)).add(float(0)));
  mat.colorNode = vec4(c3(fog), a.mul(near.mul(0.6).add(0.4)));
  const m = new THREE.InstancedMesh(geo, mat, count);
  m.frustumCulled = false;
  m.name = 'ambient-mist';
  m.renderOrder = 2;
  return m;
}

/** birds: tiny voxel birds in flocks circling high over the map, wings flapping (vertex sway by |x|) */
function birdLayer(count: number, map: MapData, theme: Theme, seed: number): THREE.InstancedMesh {
  // a bird: a body of 3 cubes and two wings (thin boxes) out to ±0.45 m
  const parts: THREE.BufferGeometry[] = [];
  const box = (w: number, h: number, d: number, x: number, y: number, z: number) => {
    const g = new THREE.BoxGeometry(w, h, d);
    g.translate(x, y, z);
    parts.push(g.toNonIndexed());
  };
  box(0.12, 0.1, 0.36, 0, 0, 0);
  box(0.08, 0.08, 0.1, 0, 0.04, -0.22);
  box(0.4, 0.03, 0.16, 0.24, 0, 0.02);
  box(0.4, 0.03, 0.16, -0.24, 0, 0.02);
  const pos: number[] = [];
  for (const g of parts) pos.push(...(g.getAttribute('position').array as Float32Array));
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  const r = rng(seed);
  const sd = new Float32Array(count * 4);
  const S = map.hf.size;
  let top = 0;
  for (let i = 0; i < map.hf.h.length; i += 11) top = Math.max(top, map.hf.h[i]);
  for (let i = 0; i < count; i++) {
    const flock = Math.floor(i / 6);
    const fr = rng(seed + flock * 13);
    sd[i * 4] = fr(); // flock centre angle
    sd[i * 4 + 1] = fr(); // flock orbit radius
    sd[i * 4 + 2] = r(); // place in the flock
    sd[i * 4 + 3] = r();
  }
  geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(sd, 4));
  const s = attribute('aSeed', 'vec4');
  const t = time;
  const orbit = s.y.mul(S * 0.35).add(S * 0.12);
  const ang = t.mul(float(0.045).add(s.x.mul(0.02))).add(s.x.mul(6.283));
  const fc = vec3(cos(ang).mul(orbit).add(S / 2), float(top + 22).add(s.y.mul(18)), sin(ang).mul(orbit).add(S / 2));
  const off = vec3(sin(s.z.mul(20)).mul(4), cos(s.w.mul(17)).mul(2), cos(s.z.mul(31)).mul(4));
  // heading: along the orbit (tangent); the model's nose is −z
  const hx = sin(ang).negate(), hz = cos(ang);
  const flap = sin(t.mul(9).add(s.w.mul(30))).mul(clamp(positionLocal.x.abs().sub(0.06), 0, 1)).mul(0.9);
  const lp = vec3(positionLocal.x, positionLocal.y.add(flap), positionLocal.z).mul(2.2);
  // turn the model: local −z → heading (x across)
  // a turn about y by θ with sin θ = −hx, cos θ = −hz
  const wx = lp.x.mul(hz).add(lp.z.mul(hx)).negate();
  const wz = lp.x.mul(hx).sub(lp.z.mul(hz));
  const mat = new THREE.MeshBasicNodeMaterial();
  mat.positionNode = vec3(wx, lp.y, wz).add(fc).add(off);
  const dark = theme.id === 'skyisles' || theme.id === 'delta' ? '#f2f2ee' : '#3a3634';
  mat.colorNode = vec4(c3(dark).mul(theme.sky.light), 1);
  const m = new THREE.InstancedMesh(geo, mat, count);
  m.frustumCulled = false;
  m.name = 'ambient-birds';
  return m;
}

/** the theme's ambient layers; scale = the graphics quality's particle share */
export class Ambient {
  readonly group = new THREE.Group();
  /** the full count of each layer (quality high) */
  readonly counts: Record<string, number> = {};
  /** built once at full count; setScale draws a share (no new materials: no shader compile hitch) */
  constructor(map: MapData, theme: Theme, scale = 1) {
    this.group.name = 'ambient';
    const a = theme.ambient;
    let seed = 101;
    for (const k of Object.keys(LAYERS) as (keyof typeof LAYERS)[]) {
      const n = Math.round(LAYERS[k].n * a[k] * scale);
      if (n < 8) continue;
      this.counts[k] = n;
      this.group.add(particleLayer(k, LAYERS[k], n, seed++, theme.sky.light));
    }
    if (a.mist > 0) {
      const n = Math.round(36 * a.mist * Math.max(0.5, scale));
      this.counts.mist = n;
      this.group.add(mistLayer(n, theme.sky.fog, seed++, map));
    }
    if (a.birds > 0) {
      const n = Math.round(30 * a.birds * Math.max(0.5, scale));
      this.counts.birds = n;
      this.group.add(birdLayer(n, map, theme, seed++));
    }
  }

  /** draws this share of every layer (the graphics quality); birds keep at least half; the mist sheets
   * take `mist` (default: as birds) */
  setScale(k: number, mist?: number): void {
    for (const o of this.group.children) {
      const m = o as THREE.InstancedMesh;
      const name = m.name.replace('ambient-', '');
      const full = this.counts[name];
      if (full === undefined) continue;
      const share = name === 'mist' ? (mist ?? Math.max(0.5, k)) : name === 'birds' ? Math.max(0.5, k) : k;
      m.count = Math.max(1, Math.round(full * share));
    }
  }

  dispose(): void {
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        m.geometry.dispose();
        (m.material as THREE.Material).dispose();
      }
    });
    this.group.clear();
  }
}
