// Skill telegraphs: the ground marking shown while a skill winds up
// (Startup), and the range preview of the selected slot. The shapes follow
// the server's hit rules (Task 6): cones are measured from the caster's
// centre along the aim yaw; circles around the caster; lines, projectiles
// and dashes as a strip along the aim yaw; ground and arc skills as a disc at
// the aimed point.
import * as THREE from 'three/webgpu';
import type { SkillDef } from './master';
import { FXT, TUNING } from './master';

export type HeightFn = (x: number, z: number) => number;

/** Shapes in world metres. yaw: 0 faces -Z (sim convention). */
export type Shape =
  | { kind: 'cone'; x: number; z: number; yaw: number; angleDeg: number; range: number; inner?: number; fromDeg?: number; toDeg?: number }
  | { kind: 'disc'; x: number; z: number; r: number }
  | { kind: 'ring'; x: number; z: number; r: number; width: number }
  /** floorAt: the drape starts level with the ground there */
  | { kind: 'rect'; x: number; z: number; yaw: number; length: number; halfWidth: number; floorAt?: [number, number] };

export interface ShapeMesh {
  positions: Float32Array;
  indices: Uint32Array;
}

const RAD = Math.PI / 180;
/** Lift above the stepped ground (0.06 base + 0.07 so a 0.125 m step edge never buries the fill). */
export const TG_LIFT = 0.13;
export const TG_LIFT_EDGE = 0.15;
/** largest edge of the draped grid (m) */
const CELL = 0.5;

/**
 * A vertical jump (m) the drape does not follow: a wall, a pillar side, a cliff. Ground telegraphs walk
 * outward from their anchor over the ground; where the ground jumps by more than this between two samples
 * (≤ CELL apart) the drape stays level instead of climbing the face, and follows the ground again once it
 * comes back within the jump. Gentle slopes and the 0.125 m terrain steps are followed as before.
 */
export const DRAPE_JUMP = 0.6;

/** the drape height after a step onto ground g from the drape height prev (level over a vertical face) */
export function drapeStep(prev: number, g: number): number {
  return Math.abs(g - prev) > DRAPE_JUMP ? prev : g;
}

/** the drape height at (x1, z1), walked from (x0, z0) at drape height y0 in steps ≤ CELL */
function walk(h: HeightFn, x0: number, z0: number, y0: number, x1: number, z1: number): number {
  const n = Math.ceil(Math.hypot(x1 - x0, z1 - z0) / CELL - 1e-9);
  let y = y0;
  for (let k = 1; k <= n; k++) y = drapeStep(y, h(x0 + ((x1 - x0) * k) / n, z0 + ((z1 - z0) * k) / n));
  return y;
}

/**
 * A polar patch: angles a0..a1 (radians, relative to yaw) and radii r0..r1,
 * subdivided so it follows the ground. Each angle column is walked out from
 * the centre, so it never climbs a vertical face (drapeStep).
 */
function sector(x: number, z: number, yaw: number, a0: number, a1: number, r0: number, r1: number, h: HeightFn, lift: number): ShapeMesh {
  const nr = Math.max(1, Math.ceil((r1 - r0) / CELL));
  const na = Math.max(2, Math.ceil((Math.abs(a1 - a0) * Math.max(r1, 0.1)) / CELL));
  const row = na + 1;
  const pos = new Float32Array((nr + 1) * row * 3);
  const idx: number[] = [];
  const y0 = h(x, z);
  for (let j = 0; j <= na; j++) {
    const a = yaw + a0 + ((a1 - a0) * j) / na;
    const sx = -Math.sin(a), sz = -Math.cos(a);
    let px = x + sx * r0, pz = z + sz * r0;
    let y = walk(h, x, z, y0, px, pz);
    for (let i = 0; i <= nr; i++) {
      const r = r0 + ((r1 - r0) * i) / nr;
      const qx = x + sx * r, qz = z + sz * r;
      if (i > 0) y = walk(h, px, pz, y, qx, qz);
      px = qx;
      pz = qz;
      const o = (i * row + j) * 3;
      pos[o] = qx;
      pos[o + 1] = y + lift;
      pos[o + 2] = qz;
    }
  }
  for (let i = 0; i < nr; i++) {
    for (let j = 0; j < na; j++) {
      const a = i * row + j, b = a + 1, c = a + row, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }
  return { positions: pos, indices: new Uint32Array(idx) };
}

function rect(x: number, z: number, yaw: number, length: number, hw: number, h: HeightFn, lift: number, floorAt?: [number, number]): ShapeMesh {
  const nl = Math.max(1, Math.ceil(length / CELL));
  const nw = Math.max(1, Math.ceil((2 * hw) / CELL));
  const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
  const rx = -fz, rz = fx; // right of forward
  const row = nw + 1;
  const pos = new Float32Array((nl + 1) * row * 3);
  const idx: number[] = [];
  const y0 = floorAt ? drapeStep(h(floorAt[0], floorAt[1]), h(x, z)) : h(x, z);
  // each column (a line along the strip) walks out sideways from the origin, then along the strip
  for (let j = 0; j <= nw; j++) {
    const w = -hw + (2 * hw * j) / nw;
    let px = x + rx * w, pz = z + rz * w;
    let y = walk(h, x, z, y0, px, pz);
    for (let i = 0; i <= nl; i++) {
      const l = (length * i) / nl;
      const qx = x + fx * l + rx * w, qz = z + fz * l + rz * w;
      if (i > 0) y = walk(h, px, pz, y, qx, qz);
      px = qx;
      pz = qz;
      const o = (i * row + j) * 3;
      pos[o] = qx;
      pos[o + 1] = y + lift;
      pos[o + 2] = qz;
    }
  }
  for (let i = 0; i < nl; i++) {
    for (let j = 0; j < nw; j++) {
      const a = i * row + j, b = a + 1, c = a + row, d = c + 1;
      idx.push(a, b, c, b, d, c);
    }
  }
  return { positions: pos, indices: new Uint32Array(idx) };
}

/**
 * Builds a draped triangle mesh for a shape, lift metres above the ground. band: a floor height; every triangle
 * touching ground more than DRAPE_JUMP off it is dropped (天墜's arena-wide disc and edge: never up the walls).
 */
export function buildShape(s: Shape, h: HeightFn, lift = 0.06, band?: number): ShapeMesh {
  const m = drapeShape(s, h, lift);
  return band === undefined ? m : banded(m, h, band, lift);
}

/** the mesh without the triangles whose ground is off the band (band ± DRAPE_JUMP); kept vertices clamped to it */
function banded(m: ShapeMesh, h: HeightFn, band: number, lift: number): ShapeMesh {
  const n = m.positions.length / 3;
  const bad = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const g = h(m.positions[i * 3], m.positions[i * 3 + 2]);
    if (Math.abs(g - band) > DRAPE_JUMP) bad[i] = 1;
    m.positions[i * 3 + 1] = Math.max(band - DRAPE_JUMP, Math.min(band + DRAPE_JUMP, m.positions[i * 3 + 1] - lift)) + lift;
  }
  const idx: number[] = [];
  for (let t = 0; t < m.indices.length; t += 3) {
    const a = m.indices[t], b = m.indices[t + 1], c = m.indices[t + 2];
    if (!bad[a] && !bad[b] && !bad[c]) idx.push(a, b, c);
  }
  return { positions: m.positions, indices: new Uint32Array(idx) };
}

function drapeShape(s: Shape, h: HeightFn, lift: number): ShapeMesh {
  switch (s.kind) {
    case 'cone': {
      const half = (s.angleDeg / 2) * RAD;
      const from = s.fromDeg !== undefined ? s.fromDeg * RAD : -half;
      const to = s.toDeg !== undefined ? s.toDeg * RAD : half;
      return sector(s.x, s.z, s.yaw, from, to, s.inner ?? 0, s.range, h, lift);
    }
    case 'disc':
      return sector(s.x, s.z, 0, -Math.PI, Math.PI, 0, s.r, h, lift);
    case 'ring':
      return sector(s.x, s.z, 0, -Math.PI, Math.PI, Math.max(0, s.r - s.width), s.r, h, lift);
    case 'rect':
      return rect(s.x, s.z, s.yaw, s.length, s.halfWidth, h, lift, s.floorAt);
  }
}

/** Outline bands drawn on top of a filled shape (all inside it). */
export function outlineOf(s: Shape, w = 0.14): Shape[] {
  switch (s.kind) {
    case 'cone': {
      const half = s.angleDeg / 2;
      const edgeDeg = Math.min(half, w / Math.max(s.range, 0.5) / RAD);
      return [
        { ...s, inner: Math.max(0, s.range - w) },
        { ...s, fromDeg: half - edgeDeg, toDeg: half },
        { ...s, fromDeg: -half, toDeg: -half + edgeDeg },
      ];
    }
    case 'disc':
      return [{ kind: 'ring', x: s.x, z: s.z, r: s.r, width: Math.min(w, s.r) }];
    case 'ring':
      // a thin ring is its own edge; a wide band (a donut, a quake ring): its outer and inner edges
      if (s.width <= 2 * w + 1e-9) return [s];
      return [
        { kind: 'ring', x: s.x, z: s.z, r: s.r, width: w },
        { kind: 'ring', x: s.x, z: s.z, r: s.r - s.width + w, width: w },
      ];
    case 'rect': {
      const fx = -Math.sin(s.yaw), fz = -Math.cos(s.yaw);
      const rx = -fz, rz = fx;
      const e = Math.min(w, s.halfWidth);
      const off = s.halfWidth - e / 2;
      return [
        { kind: 'rect', x: s.x + rx * off, z: s.z + rz * off, yaw: s.yaw, length: s.length, halfWidth: e / 2 },
        { kind: 'rect', x: s.x - rx * off, z: s.z - rz * off, yaw: s.yaw, length: s.length, halfWidth: e / 2 },
        { kind: 'rect', x: s.x + fx * (s.length - e), z: s.z + fz * (s.length - e), yaw: s.yaw, length: e, halfWidth: s.halfWidth },
      ];
    }
  }
}

export interface CasterPos {
  x: number;
  z: number;
  yaw: number;
}
export interface CastAim {
  yaw: number;
  pitch: number;
  gx: number;
  gz: number;
}

/** The ground marking of a cast, following the server's hit rules. */
export function shapeForCast(sk: SkillDef, c: CasterPos, aim: CastAim): Shape[] {
  const r = sk.radius_or_half_width_m;
  switch (sk.geometry) {
    case 'cone':
      return [{ kind: 'cone', x: c.x, z: c.z, yaw: aim.yaw, angleDeg: sk.angle_deg, range: sk.range_m }];
    case 'circle':
      return [{ kind: 'disc', x: c.x, z: c.z, r }];
    case 'ground':
    case 'arc':
      return [{ kind: 'disc', x: aim.gx, z: aim.gz, r }];
    case 'line':
    case 'projectile':
    case 'dash': {
      // a line is a segment pitched at most line_pitch_max_deg: on the ground its reach is the horizontal part
      const pitchMax = TUNING.line_pitch_max_deg * RAD;
      const len = sk.geometry === 'line' ? sk.range_m * Math.cos(Math.min(Math.abs(aim.pitch), pitchMax)) : sk.range_m;
      return [{ kind: 'rect', x: c.x, z: c.z, yaw: aim.yaw, length: len, halfWidth: Math.max(r, 0.2) }];
    }
    case 'self':
      return [{ kind: 'ring', x: c.x, z: c.z, r: TUNING.capsule_radius * 3, width: TUNING.capsule_radius }];
  }
}

/**
 * How long a cast's ground marking stays up after the cast starts (ms): its wind-up, and for a barrage (land_ms)
 * until its last landing (each falls land_ms after the cast fires, hit_interval_ms apart).
 */
export function tgEndMs(sk: SkillDef): number {
  const land = sk.land_ms ?? 0;
  return sk.startup_ms + (land > 0 ? land + (Math.max(1, sk.hit_count) - 1) * sk.hit_interval_ms : 0);
}

/** Is the ground point within the skill's range of the caster (horizontal, no clamping)? */
export function groundInRange(sk: SkillDef, cx: number, cz: number, gx: number, gz: number): boolean {
  return Math.hypot(gx - cx, gz - cz) <= sk.range_m;
}

/** Is the ground point (x, z) inside the region buildShape drapes for s (edges included)? */
export function shapeContains(s: Shape, x: number, z: number): boolean {
  const dx = x - s.x, dz = z - s.z;
  switch (s.kind) {
    case 'cone': {
      const d = Math.hypot(dx, dz);
      if (d < (s.inner ?? 0) || d > s.range) return false;
      if (d === 0) return true;
      const half = (s.angleDeg / 2) * RAD;
      const from = s.fromDeg !== undefined ? s.fromDeg * RAD : -half;
      const to = s.toDeg !== undefined ? s.toDeg * RAD : half;
      // a point at angle a (from yaw) and radius r sits at (−sin(yaw + a)·r, −cos(yaw + a)·r), as in sector()
      const a = Math.atan2(-dx, -dz) - s.yaw;
      const w = a - 2 * Math.PI * Math.round(a / (2 * Math.PI)); // (−π, π]
      return w >= Math.min(from, to) - 1e-9 && w <= Math.max(from, to) + 1e-9;
    }
    case 'disc':
      return Math.hypot(dx, dz) <= s.r;
    case 'ring': {
      const d = Math.hypot(dx, dz);
      return d >= s.r - s.width && d <= s.r;
    }
    case 'rect': {
      const fx = -Math.sin(s.yaw), fz = -Math.cos(s.yaw);
      const forward = dx * fx + dz * fz;
      const side = dx * -fz + dz * fx;
      return forward >= 0 && forward <= s.length && Math.abs(side) <= s.halfWidth;
    }
  }
}

// ---------------------------------------------------------------- view


export const TELEGRAPH_COLOURS = {
  self: '#ffcf4d', ally: '#5fb0ff', enemy: '#ff4a2e', preview: '#f4f1e6', bad: '#ff2d2d',
  /** 頭割り: gather here (a cool teal, apart from every danger red) */
  stack: '#3ff0d0',
  /** 追いかける印: the chasing marker */
  marker: '#d84bff',
  /** 天墜: the safe shadows behind the pillars */
  safe: '#3fa8ff',
};

/**
 * How a timed telegraph fades in (defaults: the ordinary wind-up). fill / edge: [base, gain] opacities over the
 * wind-up p 0..1; dimUntil: until then it is drawn faint (a quake ring waiting for the rings inside it), and p
 * runs from then to the end; outline: false draws the fills only; order: renderOrder offset (drawn over others);
 * steady: no edge blink; edgeW: the outline band width (m, default 0.14); pulses: that many rings sweeping in from
 * the edge of the first shape (a disc) to its centre every pulseMs (天墜: the danger closing in, with a faint fill);
 * band: drop every part of it whose ground is more than DRAPE_JUMP off the first shape's centre's floor (an
 * arena-wide disc reaching the walls).
 */
export interface TgStyle { fill?: [number, number]; edge?: [number, number]; dimUntil?: number; outline?: boolean; order?: number; steady?: boolean; edgeW?: number; pulses?: number; pulseMs?: number; band?: boolean }

/** an area skill (it marks a spot or a ring around its caster) as opposed to an aimed one (cone, line, dash, bolt) */
export const isAreaGeometry = (g: string): boolean => g === 'ground' || g === 'circle' || g === 'arc';

/**
 * A cast telegraph's style in a crowd by whose it is and how far its centre is from me, or null (not drawn):
 * mine as ever; an enemy's area mark bold and above the others (within enemy_area_m), its aimed marks as ever
 * within enemy_dir_m; an ally's area mark faint and steady (within ally_area_m), its aimed marks never (a 50 対 50
 * front would be a carpet of friendly cones).
 */
export function castTgStyle(who: 'self' | 'ally' | 'enemy', geometry: string, distM: number): TgStyle | null {
  const T = FXT.tg, area = isAreaGeometry(geometry);
  if (who === 'self') return {};
  if (who === 'enemy') {
    if (area) return distM <= T.enemy_area_m ? { fill: [0.18, 0.4], edge: [0.8, 0.2], edgeW: 0.22, order: 1 } : null;
    return distM <= T.enemy_dir_m ? {} : null;
  }
  return area && distM <= T.ally_area_m ? { fill: [0.04, 0.06], edge: [0.28, 0.1], steady: true } : null;
}

/** the segments of a pulse ring (fixed, so it is rewritten in place as it shrinks) */
const PULSE_SEG = 160;

/**
 * A pulse ring of radius r and width w around (x, z): PULSE_SEG segments, two rows, on the ground clamped to
 * ref ± DRAPE_JUMP (it moves every frame: no walk). Writes into out when given. index (when given): the segments
 * whose ground stays within ref ± DRAPE_JUMP are written into it (a wall or a pillar top drops its segment);
 * returns the index count to draw.
 */
export function pulseRing(x: number, z: number, r: number, w: number, h: HeightFn, ref: number, lift: number, out?: Float32Array, index?: Uint32Array): { pos: Float32Array; count: number } {
  const pos = out ?? new Float32Array((PULSE_SEG + 1) * 2 * 3);
  const ok = new Uint8Array(PULSE_SEG + 1);
  for (let j = 0; j <= PULSE_SEG; j++) {
    const a = (2 * Math.PI * j) / PULSE_SEG;
    ok[j] = 1;
    for (let i = 0; i < 2; i++) {
      const rr = Math.max(0, r - w * (1 - i));
      const px = x - Math.sin(a) * rr, pz = z - Math.cos(a) * rr;
      const raw = h(px, pz);
      if (Math.abs(raw - ref) > DRAPE_JUMP) ok[j] = 0;
      const g = Math.max(ref - DRAPE_JUMP, Math.min(ref + DRAPE_JUMP, raw));
      const o = (j * 2 + i) * 3;
      pos[o] = px;
      pos[o + 1] = g + lift;
      pos[o + 2] = pz;
    }
  }
  let count = 0;
  for (let j = 0; j < PULSE_SEG; j++) {
    if (!ok[j] || !ok[j + 1]) continue;
    const a = j * 2, b = a + 1, c = a + 2, d = a + 3;
    if (index) index.set([a, c, b, b, c, d], count);
    count += 6;
  }
  return { pos, count };
}

/** a pulse's radius share (1 = the edge, 0 = the centre) and opacity share at phase 0..1: in from the edge, fading at the centre */
export function pulseAt(phase: number): { r: number; a: number } {
  const p = phase - Math.floor(phase);
  return { r: 1 - p, a: Math.min(1, p * 6) * (1 - p) ** 0.6 };
}

/** the fill and edge opacity of a timed telegraph at now (start..end on its clock) */
export function tgOpacity(now: number, start: number, end: number, st: TgStyle = {}): { fill: number; edge: number } {
  const [f0, fk] = st.fill ?? [0.14, 0.32];
  const [e0, ek] = st.edge ?? [0.65, 0.35];
  if (st.dimUntil !== undefined && now < st.dimUntil) return { fill: f0 * 0.45, edge: e0 * 0.45 };
  const from = st.dimUntil !== undefined ? Math.max(start, st.dimUntil) : start;
  const p = Math.max(0, Math.min(1, (now - from) / Math.max(1, end - from)));
  return { fill: f0 + fk * p, edge: st.steady ? e0 + ek * p : e0 + ek * Math.abs(Math.sin(p * Math.PI * 3)) };
}

interface Tg {
  group: THREE.Group;
  fill: THREE.MeshBasicMaterial;
  edge: THREE.MeshBasicMaterial;
  start: number;
  end: number;
  clock: 'self' | 'remote';
  shapes: Shape[];
  follow?: () => { x: number; z: number } | null;
  at: { x: number; z: number };
  style: TgStyle;
  pulse?: { group: THREE.Group; meshes: THREE.Mesh[]; mat: THREE.MeshBasicMaterial; x: number; z: number; r: number; ref: number };
}

/** the draped parts of a list of shapes: each fill, then its outline bands */
function parts(shapes: Shape[], outline = true, w?: number): { s: Shape; edge: boolean }[] {
  const out: { s: Shape; edge: boolean }[] = [];
  for (const s of shapes) {
    out.push({ s, edge: false });
    if (outline) for (const o of outlineOf(s, w)) out.push({ s: o, edge: true });
  }
  return out;
}

/** Draws telegraphs (timed) and the selected slot's preview (persistent). */
export class TelegraphLayer {
  readonly group = new THREE.Group();
  private items = new Map<string, Tg>();
  /** geometries created / disposed so far (tests) */
  readonly stats = { created: 0, disposed: 0 };

  constructor(private readonly ground: HeightFn) {
    this.group.name = 'telegraphs';
  }

  /** the floor a banded telegraph keeps to: the ground at its first shape's centre */
  private bandOf(shapes: Shape[], style: TgStyle): number | undefined {
    return style.band && shapes[0] ? this.ground(shapes[0].x, shapes[0].z) : undefined;
  }

  private make(shapes: Shape[], colour: string, fillOpacity: number, edgeOpacity: number, style: TgStyle = {}): Pick<Tg, 'group' | 'fill' | 'edge'> {
    const group = new THREE.Group();
    const mk = (opacity: number) =>
      new THREE.MeshBasicMaterial({ color: colour, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide, fog: false });
    const fill = mk(fillOpacity), edge = mk(edgeOpacity);
    const band = this.bandOf(shapes, style);
    for (const p of parts(shapes, style.outline !== false, style.edgeW)) {
      const m = buildShape(p.s, this.ground, p.edge ? TG_LIFT_EDGE : TG_LIFT, band);
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
      g.setIndex(new THREE.BufferAttribute(m.indices, 1));
      this.stats.created++;
      const mesh = new THREE.Mesh(g, p.edge ? edge : fill);
      mesh.renderOrder = (p.edge ? 4 : 3) + (style.order ?? 0);
      mesh.frustumCulled = false;
      group.add(mesh);
    }
    return { group, fill, edge };
  }

  /**
   * Moves a telegraph to new shapes of the same kinds and sizes by rewriting
   * its vertex buffers in place (re-draped on the ground at the new spot).
   * Returns false when the topology differs and it must be rebuilt.
   */
  private reshape(t: Tg, shapes: Shape[]): boolean {
    const ps = parts(shapes, t.style.outline !== false, t.style.edgeW);
    const old = parts(t.shapes, t.style.outline !== false, t.style.edgeW);
    const meshes = t.group.children as THREE.Mesh[];
    if (ps.length !== meshes.length || ps.some((p, i) => p.s.kind !== old[i].s.kind)) return false;
    const band = this.bandOf(shapes, t.style);
    const built = ps.map((p) => buildShape(p.s, this.ground, p.edge ? TG_LIFT_EDGE : TG_LIFT, band));
    for (let i = 0; i < built.length; i++) {
      // same kind and same vertex and index counts: the same grid, so only positions change
      const g = meshes[i].geometry;
      const attr = g.getAttribute('position') as THREE.BufferAttribute;
      if (attr.array.length !== built[i].positions.length || g.index?.count !== built[i].indices.length) return false;
    }
    built.forEach((b, i) => {
      const attr = meshes[i].geometry.getAttribute('position') as THREE.BufferAttribute;
      (attr.array as Float32Array).set(b.positions);
      attr.needsUpdate = true;
    });
    t.shapes = shapes;
    return true;
  }

  private free(t: Tg): void {
    this.group.remove(t.group);
    t.group.traverse((o) => {
      const g = (o as THREE.Mesh).geometry;
      if (g) {
        g.dispose();
        this.stats.disposed++;
      }
    });
    t.fill.dispose();
    t.edge.dispose();
  }

  /** a telegraph's pulse rings (kept across a re-drape or a move: they are rewritten every frame) */
  private freePulse(t: Tg): void {
    if (t.pulse) {
      this.group.remove(t.pulse.group);
      for (const m of t.pulse.meshes) {
        m.geometry.dispose();
        (m.material as THREE.Material).dispose();
        this.stats.disposed++;
      }
      t.pulse = undefined;
    }
  }

  private drop(key: string): void {
    const t = this.items.get(key);
    if (!t) return;
    this.free(t);
    this.freePulse(t);
    this.items.delete(key);
  }

  /**
   * Shows shapes from start to end (ms on the given clock). With follow, the
   * shapes move with the caster (cone, circle, strip from the caster).
   */
  add(key: string, shapes: Shape[], colour: string, start: number, end: number, clock: 'self' | 'remote', follow?: () => { x: number; z: number } | null, style: TgStyle = {}): void {
    this.drop(key);
    const at = shapes.length ? { x: shapes[0].x, z: shapes[0].z } : { x: 0, z: 0 };
    const t: Tg = { ...this.make(shapes, colour, 0.18, 0.9, style), start, end, clock, shapes, follow, at, style };
    t.group.visible = false;
    const s0 = shapes[0];
    if (style.pulses && s0 && (s0.kind === 'disc' || s0.kind === 'ring')) {
      const group = new THREE.Group();
      group.visible = false;
      const mat = new THREE.MeshBasicMaterial({ color: colour, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide, fog: false });
      const ref = this.ground(s0.x, s0.z);
      const meshes: THREE.Mesh[] = [];
      for (let k = 0; k < style.pulses; k++) {
        const g = new THREE.BufferGeometry();
        const index = new Uint32Array(PULSE_SEG * 6);
        const ring = pulseRing(s0.x, s0.z, s0.r, 0.5, this.ground, ref, TG_LIFT_EDGE, undefined, index);
        g.setAttribute('position', new THREE.BufferAttribute(ring.pos, 3));
        g.setIndex(new THREE.BufferAttribute(index, 1));
        g.setDrawRange(0, ring.count);
        this.stats.created++;
        // one material per pulse: each has its own opacity
        const m = new THREE.Mesh(g, k === 0 ? mat : mat.clone());
        m.renderOrder = 4 + (style.order ?? 0);
        m.frustumCulled = false;
        group.add(m);
        meshes.push(m);
      }
      t.pulse = { group, meshes, mat, x: s0.x, z: s0.z, r: s0.r, ref };
      this.group.add(group);
    }
    this.items.set(key, t);
    this.group.add(t.group);
  }

  has(key: string): boolean {
    return this.items.has(key);
  }

  remove(key: string): void {
    this.drop(key);
  }

  /** the keys shown now (tests, debugging) */
  keys(): string[] {
    return [...this.items.keys()];
  }

  /**
   * Drops a cast's telegraph and every part keyed after it (`key~q0` quake rings, `key-chev`, `key-safe`): a
   * cancelled cast (castCancel). Returns how many were dropped.
   */
  /**
   * Drops the telegraphs whose key starts with prefix and that have not started yet on their clock (a barrage's
   * landing mark, when its cast is cut off or refused before it fires). Returns how many went.
   */
  removeUnstarted(prefix: string, selfNow: number, remoteNow: number): number {
    let n = 0;
    for (const [k, t] of [...this.items]) {
      if (k.startsWith(prefix) && t.start > (t.clock === 'self' ? selfNow : remoteNow)) {
        this.drop(k);
        n++;
      }
    }
    return n;
  }

  removeCast(key: string): number {
    let n = 0;
    for (const k of [...this.items.keys()]) {
      if (k === key || k.startsWith(`${key}~`) || k.startsWith(`${key}-`)) {
        this.drop(k);
        n++;
      }
    }
    return n;
  }

  /** the persistent preview; null hides it. Following the player only rewrites its vertices. */
  preview(shapes: Shape[] | null, colour: string): void {
    const key = 'preview';
    const old = this.items.get(key);
    if (!shapes) {
      this.drop(key);
      return;
    }
    if (old && old.fill.color.getHexString() === new THREE.Color(colour).getHexString()) {
      // unchanged only if every field of every shape is equal (kind, sizes, angles, position)
      const same = JSON.stringify(old.shapes) === JSON.stringify(shapes);
      if (same || this.reshape(old, shapes)) return;
    }
    this.drop(key);
    const t: Tg = { ...this.make(shapes, colour, 0.07, 0.55), start: -Infinity, end: Infinity, clock: 'self', shapes, at: { x: 0, z: 0 }, style: {} };
    this.items.set(key, t);
    this.group.add(t.group);
  }

  /**
   * Re-drapes every telegraph and the preview on the ground as it is now. The
   * ground function reads the prop/building boxes, so when they change (a cage
   * pillar going) the shapes draped over the old boxes would otherwise stay
   * standing in the air until they move.
   */
  redrape(): void {
    for (const t of this.items.values()) {
      if (this.reshape(t, t.shapes)) continue;
      const colour = '#' + t.fill.color.getHexString();
      const fo = t.fill.opacity, eo = t.edge.opacity, vis = t.group.visible;
      this.free(t);
      Object.assign(t, this.make(t.shapes, colour, fo, eo, t.style));
      t.group.visible = vis;
      this.group.add(t.group);
    }
  }

  update(selfNow: number, remoteNow: number): void {
    for (const [key, t] of [...this.items]) {
      const now = t.clock === 'self' ? selfNow : remoteNow;
      if (now > t.end) {
        this.drop(key);
        continue;
      }
      const on = now >= t.start;
      t.group.visible = on;
      if (t.pulse) t.pulse.group.visible = on;
      if (!on || key === 'preview') continue;
      // wind-up: the fill thickens as the hit approaches
      const o = tgOpacity(now, t.start, t.end, t.style);
      t.fill.opacity = o.fill;
      t.edge.opacity = o.edge;
      if (t.pulse) {
        // rings sweeping in from the edge, quicker as the hit nears
        const P = t.pulse, n = P.meshes.length;
        const p = Math.max(0, Math.min(1, (now - t.start) / Math.max(1, t.end - t.start)));
        const period = (t.style.pulseMs ?? 1400) * (1 - 0.45 * p);
        const w = Math.max(0.35, P.r * 0.015);
        P.meshes.forEach((m, k) => {
          const ph = pulseAt((now - t.start) / period + k / n);
          const attr = m.geometry.getAttribute('position') as THREE.BufferAttribute;
          const ix = m.geometry.index!;
          const ring = pulseRing(P.x, P.z, Math.max(w, P.r * ph.r), w, this.ground, P.ref, TG_LIFT_EDGE, attr.array as Float32Array, ix.array as Uint32Array);
          attr.needsUpdate = true;
          ix.needsUpdate = true;
          m.geometry.setDrawRange(0, ring.count);
          (m.material as THREE.MeshBasicMaterial).opacity = (0.35 + 0.4 * p) * ph.a;
        });
      }
      if (t.follow) {
        const c = t.follow();
        if (c && Math.hypot(c.x - t.at.x, c.z - t.at.z) > 0.15) {
          const dx = c.x - t.at.x, dz = c.z - t.at.z;
          const moved = t.shapes.map((sh) => ({ ...sh, x: sh.x + dx, z: sh.z + dz }));
          if (t.pulse) {
            // the pulse rings close in on the moved centre (their floor taken there)
            t.pulse.x += dx;
            t.pulse.z += dz;
            t.pulse.ref = this.ground(t.pulse.x, t.pulse.z);
          }
          if (!this.reshape(t, moved)) {
            const colour = '#' + t.fill.color.getHexString();
            const fo = t.fill.opacity, eo = t.edge.opacity;
            this.free(t);
            Object.assign(t, this.make(moved, colour, fo, eo, t.style), { shapes: moved });
            this.group.add(t.group);
          }
          t.at = { x: c.x, z: c.z };
        }
      }
    }
  }
}
