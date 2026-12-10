// The land past the map edge (M10): instead of a flat ring, an apron of terrain goes on from the map's edge in the
// theme's way (rolling hills, rising mountains, stepped mesas or terraces, a beach falling to the sea, a marsh
// sinking under still water, a drop to a sea of clouds, rough volcanic land), coloured by height and slope and
// lit by the theme's sun; a water plane (sea, marsh, cloud sea) round the map; and far silhouette rings (ridges,
// snowy peaks, mesas, a smoking volcano, islands) tinted into the horizon haze. Drawing only: nothing here is
// walkable (the map's own edge walls still hold the bodies in).
import * as THREE from 'three/webgpu';
import { attribute, clamp, float, floor, fract, mix, positionLocal, positionWorld, pow, sin, smoothstep, time, vec2, vec3, vec4 } from 'three/tsl';
import { type Theme, hexRGB, sunVector } from './biome';
import { type MapData, valueNoise } from './terrain';

type RGB = [number, number, number];
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const sstep = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const mixC = (a: RGB, b: RGB, t: number): RGB => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const lin = (c: RGB): RGB => [Math.pow(c[0], 2.2), Math.pow(c[1], 2.2), Math.pow(c[2], 2.2)];

/** fractal value noise in [0,1] */
export function fbm(x: number, z: number, oct = 4): number {
  let s = 0, a = 0.5, f = 1, n = 0;
  for (let o = 0; o < oct; o++) {
    s += valueNoise(x * f + o * 17.3, z * f - o * 9.1) * a;
    n += a;
    a *= 0.5;
    f *= 2.03;
  }
  return s / n;
}

/** the apron's shape: its width, height function and its water level (null: none) */
export interface Apron {
  /** how far the apron reaches past the edge (m) */
  A: number;
  height(x: number, z: number): number;
  /** the water plane's height (sea, marsh, cloud sea), null without one */
  seaY: number | null;
  edgeMin: number;
  edgeMax: number;
}

/** distance from (x, z) to the map square [0, S]² (0 inside) */
export const outside = (S: number, x: number, z: number): number => Math.hypot(Math.max(0, -x, x - S), Math.max(0, -z, z - S));

export function apronOf(map: MapData, theme: Theme): Apron {
  const { hf } = map;
  const S = hf.size;
  const A = Math.max(300, S * 0.85);
  const b = theme.backdrop;
  let edgeMin = Infinity, edgeMax = -Infinity;
  for (let i = 0; i <= 64; i++) {
    const u = (i / 64) * S;
    for (const [x, z] of [[u, 0], [u, S], [0, u], [S, u]]) {
      const h = hf.heightAt(x, z);
      edgeMin = Math.min(edgeMin, h);
      edgeMax = Math.max(edgeMax, h);
    }
  }
  const seaY = b.sea ? edgeMin + (b.seaY ?? 0) : null;
  // the edge height, blurred along the edge so the apron does not copy every notch of the rim
  const edge = (x: number, z: number) => {
    const cx = Math.min(S, Math.max(0, x)), cz = Math.min(S, Math.max(0, z));
    let s = 0;
    for (const o of [-6, 0, 6]) s += hf.heightAt(Math.min(S, Math.max(0, cx + (cz === 0 || cz === S ? o : 0))), Math.min(S, Math.max(0, cz + (cx === 0 || cx === S ? o : 0))));
    return s / 3;
  };
  const q = (v: number, step: number) => Math.round(v / step) * step;
  const height = (x: number, z: number): number => {
    const d = outside(S, x, z);
    const e = edge(x, z) - 0.35;
    if (d <= 0) return e - 0.6;
    const k = d / A;
    const n1 = fbm(x / 90, z / 90), n2 = fbm(x / 26 + 3.1, z / 26 - 7.7, 3);
    switch (b.profile) {
      case 'hills':
        return e + b.rise * sstep(0, 0.65, k) * (0.3 + 0.8 * n1) + (n2 - 0.5) * 4 * sstep(0, 0.05, k);
      case 'mountains': {
        const ridge = 1 - Math.abs(fbm(x / 150 + 9, z / 150 - 4) * 2 - 1);
        return e + b.rise * Math.pow(sstep(0, 0.9, k), 1.3) * (0.25 + 1.0 * ridge * ridge) + (n2 - 0.5) * 6 * sstep(0, 0.05, k) + 8 * n1 * sstep(0, 0.2, k);
      }
      case 'mesas': {
        const m = fbm(x / 120 + 2, z / 120 + 5);
        const tier = sstep(0.47, 0.5, m) * 0.55 + sstep(0.57, 0.6, m) * 0.45;
        return e + q(b.rise * tier * sstep(0.02, 0.25, k) + (n2 - 0.5) * 2, 2) + 2 * sstep(0, 0.1, k) * n1;
      }
      case 'terraces':
        return e + q(b.rise * sstep(0, 0.7, k) * (0.35 + 0.7 * n1), 3) + (n2 - 0.5) * 1.2;
      case 'volcano':
        return e + q(b.rise * sstep(0, 0.7, k) * (0.25 + 0.85 * n1) + (n2 - 0.5) * 5, 1.5);
      case 'sea': {
        const sy = seaY ?? e - 4;
        const shore = lerp(e, sy - 3, sstep(0, 0.12, k));
        const isle = Math.max(0, fbm(x / 70 + 11, z / 70 + 3) - 0.66) * 70 * sstep(0.3, 0.5, k);
        return shore + isle + (n2 - 0.5) * 1.5 * sstep(0, 0.05, k);
      }
      case 'marsh': {
        const sy = seaY ?? e - 1;
        return lerp(e, sy - 0.2 + (n2 - 0.5) * 1.8 + Math.max(0, n1 - 0.6) * 8, sstep(0, 0.1, k));
      }
      case 'clouds':
        // the island's flanks fall away into the cloud sea
        return e + b.rise * sstep(0, 0.12, k) * (0.8 + 0.4 * n2) + (n1 - 0.5) * 6 * sstep(0, 0.04, k);
    }
    return e;
  };
  return { A, height, seaY, edgeMin, edgeMax };
}

/** the apron mesh (vertex colours, the theme's sun baked in), the map's square left open */
function apronMesh(map: MapData, theme: Theme, ap: Apron, detail: number): THREE.Mesh {
  const S = map.hf.size, A = ap.A, b = theme.backdrop;
  const n = Math.round(56 * detail);
  const c = S / n; // cell size, the same inside and out
  const k0 = Math.ceil(A / c);
  const N = n + 2 * k0 + 1;
  const pos = new Float32Array(N * N * 3), col = new Float32Array(N * N * 3);
  const H = new Float32Array(N * N);
  for (let j = 0; j < N; j++)
    for (let i = 0; i < N; i++) H[j * N + i] = ap.height((i - k0) * c, (j - k0) * c);
  const sun = sunVector(theme.sky);
  const low = hexRGB(b.low), high = hexRGB(b.high), rock = hexRGB(b.rock);
  const snow: RGB = theme.id === 'snow' ? [0.84, 0.88, 0.92] : [0.93, 0.95, 0.97];
  const sand = hexRGB(theme.ground.sand > 0 ? theme.ground.sandColor : '#d8c89a');
  const sunC = hexRGB(theme.sky.sun), tint = hexRGB(theme.sky.shadowTint);
  // M11: the snow theme's foothills show their dark rock and scrub below the snow (all-white read as a sheet from the air)
  const snowy = theme.id === 'snow' ? ap.edgeMin + b.rise * 0.4 : b.profile === 'mountains' ? ap.edgeMax + b.rise * 0.45 : Infinity;
  for (let j = 0; j < N; j++)
    for (let i = 0; i < N; i++) {
      const x = (i - k0) * c, z = (j - k0) * c, o = (j * N + i) * 3;
      const h = H[j * N + i];
      pos[o] = x;
      pos[o + 1] = h;
      pos[o + 2] = z;
      const hx = (H[j * N + Math.min(N - 1, i + 1)] - H[j * N + Math.max(0, i - 1)]) / (2 * c);
      const hz = (H[Math.min(N - 1, j + 1) * N + i] - H[Math.max(0, j - 1) * N + i]) / (2 * c);
      const slope = Math.hypot(hx, hz);
      const nl = Math.hypot(hx, 1, hz);
      const ndl = (-hx * sun[0] + sun[1] - hz * sun[2]) / nl;
      const rel = clamp01((h - ap.edgeMin) / Math.max(10, Math.abs(b.rise)));
      const nn = fbm(x / 40, z / 40, 3);
      let cc = mixC(low, high, clamp01(rel * 1.2 + (nn - 0.5) * 0.5));
      cc = mixC(cc, rock, sstep(0.55, 1.0, slope + (nn - 0.5) * 0.3));
      if (ap.seaY !== null && b.profile !== 'clouds') cc = mixC(cc, sand, 1 - sstep(ap.seaY + 0.6, ap.seaY + 2.2, h));
      if (Number.isFinite(snowy)) cc = mixC(cc, snow, sstep(snowy, snowy + 12, h + (nn - 0.5) * 16) * (1 - sstep(0.8, 1.4, slope) * 0.6));
      const lit = clamp01((ndl + 0.3) / 1.3);
      const L = theme.sky.light;
      for (let q = 0; q < 3; q++) {
        const amb = (tint[q] + (1 - tint[q]) * lit) * 0.4 + 0.6;
        col[o + q] = Math.pow(clamp01(cc[q] * (0.62 + 0.5 * lit) * amb * (q < 2 ? sunC[q] : 1) * L), 2.2);
      }
    }
  const idx: number[] = [];
  for (let j = 0; j < N - 1; j++)
    for (let i = 0; i < N - 1; i++) {
      // inside the map (one cell in from the edge) the map's own terrain is drawn
      const x0 = (i - k0) * c, z0 = (j - k0) * c;
      if (x0 >= c && x0 + c <= S - c && z0 >= c && z0 + c <= S - c) continue;
      const a = j * N + i, b2 = a + 1, d = a + N, e = d + 1;
      idx.push(a, d, b2, b2, d, e);
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeBoundingSphere();
  const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true }));
  m.name = 'backdrop-apron';
  m.matrixAutoUpdate = false;
  return m;
}

/** a square-ring plane of water (sea, marsh, cloud sea) round the map at y, its hole the map's square inset 1 m */
function seaMesh(map: MapData, theme: Theme, y: number, reach: number): THREE.Mesh {
  const S = map.hf.size, r = reach;
  const quads: [number, number, number, number][] = [
    [-r, -r, S + r, 1], [-r, S - 1, S + r, S + r], [-r, 1, 1, S - 1], [S - 1, 1, S + r, S - 1],
  ];
  const pos: number[] = [], idx: number[] = [];
  for (const [x0, z0, x1, z1] of quads) {
    const b = pos.length / 3;
    pos.push(x0, y, z0, x0, y, z1, x1, y, z1, x1, y, z0);
    idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  g.setIndex(idx);
  const base = hexRGB(theme.backdrop.sea!);
  const mat = new THREE.MeshBasicNodeMaterial();
  const p = positionWorld.xz;
  const L = theme.sky.light;
  if (theme.backdrop.profile === 'clouds') {
    // a sea of clouds: big soft billows in steps, drifting
    const q = p.mul(0.012).add(vec2(time.mul(0.004), time.mul(0.002)));
    const f = vnoiseT(q).mul(0.55).add(vnoiseT(q.mul(2.3).add(4.1)).mul(0.3)).add(vnoiseT(q.mul(5.1).add(1.3)).mul(0.15));
    const shade = floor(f.mul(5)).div(5);
    const c = mix(vec3(...hexRGB(theme.sky.cloudDark)), vec3(...base), clamp(shade.mul(1.4), 0, 1)).mul(L);
    mat.colorNode = vec4(pow(c, vec3(2.2)), 1);
  } else {
    const flow = theme.water.flow;
    const q = p.mul(0.08).add(vec2(time.mul(0.03 * (flow + 0.2)), time.mul(0.011)));
    const r1 = vnoiseT(q), r2 = vnoiseT(q.mul(2.7).add(vec2(time.mul(-0.05), 3.3)));
    const crest = smoothstep(0.62, 0.7, r1.mul(0.6).add(r2.mul(0.4)));
    const c = vec3(...base).mul(r1.mul(0.12).add(0.92)).add(vec3(crest, crest, crest).mul(0.18)).mul(L);
    mat.colorNode = vec4(pow(clamp(c, 0, 1), vec3(2.2)), 1);
  }
  mat.name = 'backdrop-sea';
  const m = new THREE.Mesh(g, mat);
  m.name = 'backdrop-sea';
  m.renderOrder = 0;
  return m;
}

function hashT(p: THREE.Node<'vec2'>): THREE.Node<'float'> {
  const k = fract(sin(p.x.mul(127.1).add(p.y.mul(311.7))).mul(43758.5453));
  return k;
}
/** value noise on the GPU (the sea and the cloud sea) */
function vnoiseT(p: THREE.Node<'vec2'>): THREE.Node<'float'> {
  const i = floor(p), f = fract(p);
  const u = f.mul(f).mul(f.mul(-2).add(3));
  const a = hashT(i), b = hashT(i.add(vec2(1, 0))), c = hashT(i.add(vec2(0, 1))), d = hashT(i.add(vec2(1, 1)));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

/** a far silhouette ring round the map centre (vertex colours mixed into the haze, no fog) */
function farRing(map: MapData, theme: Theme, ap: Apron, radius: number, layer: number): THREE.Mesh | null {
  const b = theme.backdrop;
  if (b.far === 'none') return null;
  const S = map.hf.size, cx = S / 2, cz = S / 2;
  const seg = 320;
  const base = (ap.seaY ?? ap.edgeMin) - 60;
  const top0 = b.profile === 'clouds' ? (ap.seaY ?? ap.edgeMin) : ap.edgeMin;
  const fog = hexRGB(theme.sky.fog), far = hexRGB(b.farColor), hor = hexRGB(theme.sky.horizon);
  const haze = 0.35 + layer * 0.28;
  const pos: number[] = [], colA: number[] = [], idx: number[] = [];
  const Hh = b.farHeight * (layer === 0 ? 0.75 : 1.15);
  const prof = (a: number): number => {
    const u = a / (Math.PI * 2);
    const x = Math.cos(a) * 6, z = Math.sin(a) * 6;
    const s = layer * 31.7;
    switch (b.far) {
      case 'ridges':
        return Hh * (0.35 + 0.65 * fbm(x + s, z - s, 4));
      case 'peaks': {
        const r = 1 - Math.abs(fbm(x * 1.6 + s, z * 1.6 - s, 4) * 2 - 1);
        return Hh * (0.2 + 0.95 * r * r * r);
      }
      case 'mesas': {
        const m = fbm(x * 1.2 + s, z * 1.2, 3);
        return Hh * (0.15 + 0.85 * (sstep(0.45, 0.47, m) * 0.6 + sstep(0.56, 0.58, m) * 0.4));
      }
      case 'volcano': {
        // one great cone (with a notched crater) on the far ring, low ridges round it
        const dA = Math.abs(((u - 0.62 + 1.5) % 1) - 0.5) * 2 * Math.PI;
        const cone = layer === 1 ? Math.max(0, 1 - dA / 0.55) : 0;
        const crater = cone > 0.93 ? (cone - 0.93) * 4 : 0;
        return Hh * 0.18 * (0.4 + fbm(x + s, z, 3)) + Hh * Math.pow(cone, 1.15) - Hh * crater;
      }
      case 'islands':
        return Math.max(0, fbm(x * 1.4 + s, z * 1.4, 3) - 0.6) * Hh * 2.5;
    }
    return 0;
  };
  for (let i = 0; i <= seg; i++) {
    const a = (i / seg) * Math.PI * 2;
    const x = cx + Math.cos(a) * radius, z = cz + Math.sin(a) * radius;
    const h = top0 + prof(a);
    pos.push(x, base, z, x, h, z);
    const snowCap = (b.far === 'peaks' && (theme.id === 'snow' || theme.id === 'alpine' || theme.id === 'birch')) ? sstep(Hh * 0.45, Hh * 0.7, h - top0) : 0;
    const glowTop = b.far === 'volcano' && h - top0 > Hh * 0.8 ? 1 : 0;
    // look-hq: the snow is tinted into the sky's haze (a white cut-out read as paper against a pale sky)
    let topC = mixC(far, [0.86, 0.9, 0.96], snowCap * 0.7);
    topC = mixC(topC, hor, Math.min(1, haze * 0.7 + 0.08));
    if (glowTop) topC = [1.0, 0.45, 0.15];
    const botC = mixC(far, fog, Math.min(1, haze + 0.35));
    for (const cc of [botC, topC]) {
      const l = lin(mixC(cc, fog, haze * 0.5));
      colA.push(...l);
    }
    if (i < seg) {
      const k = i * 2;
      idx.push(k, k + 2, k + 1, k + 1, k + 2, k + 3);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(colA), 3));
  g.setIndex(idx);
  // look-hq: rock breakup on the far ridge (gullies and ledges: value noise stretched down the face), stronger
  // low on the face where the haze is thinner
  const fm = new THREE.MeshBasicNodeMaterial({ vertexColors: true, fog: false, side: THREE.DoubleSide, depthWrite: true });
  {
    const P = positionWorld;
    const hsh = (q: THREE.Node<'vec2'>) => fract(sin(q.x.mul(127.1).add(q.y.mul(311.7))).mul(43758.5453));
    const vn = (q: THREE.Node<'vec2'>) => {
      const i = floor(q), f = fract(q);
      const u = f.mul(f).mul(f.mul(-2).add(3));
      return mix(mix(hsh(i), hsh(i.add(vec2(1, 0))), u.x), mix(hsh(i.add(vec2(0, 1))), hsh(i.add(vec2(1, 1))), u.x), u.y);
    };
    const a = P.x.add(P.z.mul(0.7));
    const gully = vn(vec2(a.div(22), P.y.div(90))).mul(0.6).add(vn(vec2(a.div(7), P.y.div(30))).mul(0.4));
    const ledge = smoothstep(0.45, 0.55, vn(vec2(a.div(40), P.y.div(9))));
    const k = float(0.8).add(gully.mul(0.26)).sub(ledge.mul(0.06));
    fm.colorNode = vec4(attribute('color', 'vec3').mul(k), 1);
  }
  const m = new THREE.Mesh(g, fm);
  m.name = `backdrop-far-${layer}`;
  m.renderOrder = -0.5;
  m.frustumCulled = false;
  return m;
}

/** the volcano's smoke plume: big grey puffs rising from the far cone's crater (GPU-animated) */
function plume(map: MapData, theme: Theme, ap: Apron, radius: number): THREE.Mesh {
  const S = map.hf.size;
  const a = 0.62 * Math.PI * 2;
  const at: RGB = [S / 2 + Math.cos(a) * radius, ap.edgeMin + theme.backdrop.farHeight * 1.15 * 0.95, S / 2 + Math.sin(a) * radius];
  const N = 40;
  const geo = new THREE.BoxGeometry(1, 1, 1);
  const seeds = new Float32Array(N);
  for (let k = 0; k < N; k++) seeds[k] = k / N;
  const inst = new THREE.InstancedMesh(geo, undefined, N);
  const m4 = new THREE.Matrix4();
  for (let k = 0; k < N; k++) inst.setMatrixAt(k, m4);
  geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 1));
  const seed = attribute('aSeed', 'float');
  const u = fract(time.div(40).add(seed));
  const size = u.mul(70).add(18);
  const off = vec3(sin(seed.mul(37)).mul(20).add(u.mul(120)), u.mul(260), sin(seed.mul(53)).mul(20).add(u.mul(40)));
  const mat = new THREE.MeshBasicNodeMaterial({ fog: false, transparent: true, depthWrite: false });
  mat.positionNode = positionLocal.mul(size).add(off).add(vec3(...at));
  const fog = hexRGB(theme.sky.fog);
  const c = mix(vec3(0.24, 0.2, 0.2), vec3(...fog), u.mul(0.7).add(0.15));
  mat.colorNode = vec4(pow(c, vec3(2.2)), float(0.75).mul(float(1).sub(u)));
  const m = inst as unknown as THREE.Mesh;
  inst.material = mat;
  inst.frustumCulled = false;
  inst.name = 'backdrop-plume';
  return m;
}

/** the whole backdrop for a themed map; detail = quality (1 high .. 0.6 low) */
export function buildBackdrop(map: MapData, theme: Theme, detail = 1): { group: THREE.Group; apron: Apron } {
  const group = new THREE.Group();
  group.name = 'backdrop';
  const ap = apronOf(map, theme);
  const S = map.hf.size;
  group.add(apronMesh(map, theme, ap, detail));
  if (ap.seaY !== null) group.add(seaMesh(map, theme, ap.seaY, ap.A * 3));
  const r0 = S * 0.5 + ap.A + 140, r1 = r0 + 260;
  for (const [r, layer] of [[r1, 1], [r0, 0]] as const) {
    const ring = farRing(map, theme, ap, r, layer);
    if (ring) group.add(ring);
  }
  if (theme.backdrop.far === 'volcano') group.add(plume(map, theme, ap, r1));
  return { group, apron: ap };
}
