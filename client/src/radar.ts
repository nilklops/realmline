import { MASTER, TUNING, building } from './master';
import type { BuildingJSON, RadarMsg } from './protocol';

/** A radar contact: an enemy seen only by radar (no snapshot). `at` is performance.now() at receipt. */
export interface RadarDot { id: number; x: number; z: number; summon: boolean; far: boolean; at: number }

const EXPIRE_MS = 6000;
/** slack (m) when asking whether a dropped near dot could still be inside a building/base radar circle */
const FAR_COVER_SLACK_M = 4;

/** whether (x, z) lies within any circle (r grown by slack) */
export function inCircles(x: number, z: number, circles: RadarCircle[], slack = 0): boolean {
  return circles.some((c) => Math.hypot(x - c.x, z - c.z) <= c.r + slack);
}

export class RadarDots {
  private dots = new Map<number, RadarDot>();

  /**
   * A full list replaces every dot (far as the server flags it, `f`). A partial list replaces the near dots:
   * a near dot missing from it becomes far when it may still be inside a building/base radar circle
   * (`farCover`, the own team's non-infantry circles; omitted = always), and is dropped otherwise, since the
   * only radar that could still see it is the infantry radar the partial list speaks for.
   */
  apply(m: RadarMsg, now: number, farCover?: RadarCircle[]): void {
    if (m.full) this.dots.clear();
    else {
      const listed = new Set(m.list.map((e) => e.id));
      for (const [id, d] of this.dots) {
        if (d.far || listed.has(id)) continue;
        if (farCover && !inCircles(d.x, d.z, farCover, FAR_COVER_SLACK_M)) this.dots.delete(id);
        else d.far = true;
      }
    }
    for (const e of m.list) {
      this.dots.set(e.id, { id: e.id, x: e.x, z: e.z, summon: !!e.s, far: m.full ? !!e.f : false, at: now });
    }
  }

  list(now: number): RadarDot[] {
    for (const [id, d] of this.dots) if (now - d.at > EXPIRE_MS) this.dots.delete(id);
    return [...this.dots.values()];
  }

  reset(): void {
    this.dots.clear();
  }
}

/** Near dots are opaque; far dots fade 0.1 per second down to 0.35. */
export function radarAlpha(dot: RadarDot, now: number): number {
  if (!dot.far) return 1;
  return Math.max(0.35, 1 - 0.1 * (now - dot.at) / 1000);
}

/** Age of a remembered sighting; null while it is fresh enough to not need a label. */
export function ageLabel(ms: number): string | null {
  if (ms <= 10000) return null;
  if (ms < 60000) return `${Math.floor(ms / 1000)}秒前`;
  return `${Math.floor(ms / 60000)}分前`;
}

export interface RadarCircle { x: number; z: number; r: number }

/**
 * The own team's building and base radar circles (the "far" radar). `base` is null outside a war: the
 * server has no base or building radar in practice, only the infantry one.
 */
export function structureCircles(buildings: BuildingJSON[], myTeam: number, base: [number, number] | null, mapSize: number): RadarCircle[] {
  if (!base) return [];
  const out: RadarCircle[] = [];
  for (const b of buildings) {
    if (b.team !== myTeam || !b.done) continue;
    const blocks = building(b.type)?.radar_radius_blocks ?? 0;
    if (blocks > 0) out.push({ x: b.x, z: b.z, r: blocks * mapSize / 8 });
  }
  out.push({ x: base[0], z: base[1], r: TUNING.base_radar_radius_blocks * mapSize / 8 });
  return out;
}

/** The own team's radar circles: allies (infantry), then completed radar buildings and the base (in a war only, base non-null). */
export function radarCircles(
  allies: { x: number; z: number }[], buildings: BuildingJSON[], myTeam: number,
  base: [number, number] | null, mapSize: number,
): RadarCircle[] {
  const R = MASTER.config.infantry_radar_radius_m;
  return [...allies.map((a) => ({ x: a.x, z: a.z, r: R })), ...structureCircles(buildings, myTeam, base, mapSize)];
}

/**
 * How long (ms) after its last snapshot a remote still counts as current for the minimap: one far
 * replication interval (the slowest rate an in-range enemy is sent at) plus some jitter.
 */
export const SNAPSHOT_FRESH_MS = 1000 / (MASTER.config.far_replication_hz || 5) + 150;

/**
 * The radar dots to draw: a dot is dropped when the snapshot shows that actor and was updated within
 * SNAPSHOT_FRESH_MS (`lastSeen`: id -> receipt time of its last snapshot, for drawn remotes only).
 * A remote that has dropped out of the snapshot (frozen until it hides) loses to the radar dot; the caller
 * then skips that remote's mark, so the minimap shows the newer radar position, not the stale one.
 */
export function mergeRadar(dots: RadarDot[], lastSeen: Map<number, number>, now: number): RadarDot[] {
  return dots.filter((d) => {
    const t = lastSeen.get(d.id);
    return t === undefined || now - t > SNAPSHOT_FRESH_MS;
  });
}

/** An arc of a circle's rim, angles in radians (canvas convention, from < to, within [0, 2π] after shifting). */
export interface RimArc { x: number; z: number; r: number; from: number; to: number }

const TAU = Math.PI * 2;

/**
 * The outer boundary of the union of the circles: for each circle, the parts of its rim not inside any
 * other circle. Drawing only these keeps overlapping radar circles from cluttering the map with inner rims.
 */
export function outerRim(circles: RadarCircle[]): RimArc[] {
  const out: RimArc[] = [];
  circles.forEach((c, i) => {
    if (c.r <= 0) return;
    const covered: [number, number][] = [];
    let hidden = false;
    circles.forEach((o, j) => {
      if (i === j || hidden || o.r <= 0) return;
      const dx = o.x - c.x, dz = o.z - c.z, d = Math.hypot(dx, dz);
      // identical circles: keep the first one's rim only
      if (d < 1e-9 && Math.abs(o.r - c.r) < 1e-9) { if (j < i) hidden = true; return; }
      if (d + c.r <= o.r) { hidden = true; return; } // c inside o
      if (d >= c.r + o.r || d + o.r <= c.r) return; // apart, or o inside c
      const mid = Math.atan2(dz, dx);
      const half = Math.acos(Math.max(-1, Math.min(1, (c.r * c.r + d * d - o.r * o.r) / (2 * c.r * d))));
      let a = (((mid - half) % TAU) + TAU) % TAU;
      const b = a + 2 * half;
      if (b > TAU) { covered.push([a, TAU], [0, b - TAU]); } else covered.push([a, b]);
    });
    if (hidden) return;
    covered.sort((p, q) => p[0] - q[0]);
    let at = 0;
    for (const [a, b] of covered) {
      if (a > at + 1e-6) out.push({ x: c.x, z: c.z, r: c.r, from: at, to: a });
      at = Math.max(at, b);
    }
    if (at < TAU - 1e-6) out.push({ x: c.x, z: c.z, r: c.r, from: at, to: TAU });
  });
  return out;
}
