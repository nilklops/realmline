// PvP hit feedback (Task 40): know when you hit and when you are hit. Pure rules (marker tiers and combo,
// whose damage number it is, kill feed order and expiry, the attacker's direction on screen, the red edge,
// the low-HP heartbeat, the enemy HP trail) plus FeedbackHud, the DOM layer that shows them. Every value
// comes from FXT.feedback; nothing here allocates per frame.
import type { Tier } from '../hitfx';
import { FXT } from '../master';
import { iconEl } from '../ui/icons';
import { flagEl } from '../ui/kit';
import type { MessageLog } from './msglog';

const FB = FXT.feedback;

// ---------------------------------------------------------------- own hits

/** the target ring's opacity by the target's ground distance from me: 0 within ring_hide_m (it would draw over my own
 * body, as the DOM ring has no depth test), rising linearly to 1 at ring_full_m */
export function ringAlpha(distM: number): number {
  if (!(distM > FB.ring_hide_m)) return 0;
  return Math.min(1, (distM - FB.ring_hide_m) / Math.max(1e-6, FB.ring_full_m - FB.ring_hide_m));
}

export type MarkerKind = 'normal' | 'heavy' | 'kill';
const KIND_RANK: Record<MarkerKind, number> = { normal: 0, heavy: 1, kill: 2 };

/** white for light and medium hits, orange for heavy ones, red on a kill */
export const markerKind = (tier: Tier, kill: boolean): MarkerKind => (kill ? 'kill' : tier === 2 ? 'heavy' : 'normal');

/** The crosshair hit marker: the last hit's time, the strongest kind of the running combo and its count. */
export class HitMarker {
  kind: MarkerKind = 'normal';
  count = 0;
  at = -Infinity;

  hit(now: number, kind: MarkerKind): void {
    const combo = now - this.at <= FB.combo_ms;
    this.count = combo ? this.count + 1 : 1;
    this.kind = combo && KIND_RANK[this.kind] > KIND_RANK[kind] ? this.kind : kind;
    this.at = now;
  }

  /** my hit killed: the marker turns red and restarts its (longer) time */
  kill(now: number): void {
    if (now - this.at > FB.combo_ms) this.count = 1;
    this.kind = 'kill';
    this.at = now;
  }

  private span(): number {
    return this.kind === 'kill' ? FB.marker_kill_ms : FB.marker_ms;
  }

  visible(now: number): boolean {
    return now >= this.at && now - this.at <= this.span();
  }

  /** opacity: fully opaque for marker_hold_ms after the hit (so a glance catches it), then a linear fade to 0 at the end */
  fade(now: number): number {
    if (!this.visible(now)) return 0;
    const t = now - this.at, hold = Math.min(FB.marker_hold_ms, this.span() - 1);
    return t <= hold ? 1 : Math.max(0, 1 - (t - hold) / (this.span() - hold));
  }

  /** the reticle's scale: a quick pop that settles back to 1 */
  pulse(now: number): number {
    if (!this.visible(now)) return 1;
    const k = Math.min(1, (now - this.at) / Math.min(this.span(), 180));
    return 1 + (this.kind === 'normal' ? 0.35 : 0.6) * (1 - k);
  }
}

export type FloatRole = 'mine' | 'me' | 'other';

/** whose damage number: one I dealt, one I took (my own DoT included), or someone else's */
export const floatRole = (src: number, dst: number, meId: number): FloatRole => (dst === meId ? 'me' : src === meId ? 'mine' : 'other');

/** the number's class: mine big and bold (heavy pops more), mine taken red; others' hits show no number (a 50 対 50
 * front would be a wall of digits: only what I did and what I took) */
export function floatClass(role: FloatRole, tier: Tier): string | null {
  if (role === 'mine') return tier === 2 ? 'dmg-mine heavy' : 'dmg-mine';
  if (role === 'me') return 'dmg-me';
  return null;
}

/** one of my hits waiting for the frame's flush: on dst, for amount, by skill, at world p (shown from wall) */
export interface MineHit { dst: number; amount: number; skill: string; tier: Tier; p: readonly number[]; wall: number }

/** one number to show: a target's (area false) or a skill's area total over n targets at their centre */
export interface NumberOut { key: string; amount: number; n: number; x: number; y: number; z: number; tier: Tier; area: boolean; wall: number }

/**
 * The frame's own hits as numbers: one skill hitting two or more targets in this frame is one area number
 * (its total at the targets' centre, key "a:<skill>"), the rest one number per target (key "t:<dst>").
 */
export function groupMine(hits: readonly MineHit[]): NumberOut[] {
  const bySkill = new Map<string, MineHit[]>();
  for (const h of hits) {
    const g = bySkill.get(h.skill);
    if (g) g.push(h);
    else bySkill.set(h.skill, [h]);
  }
  const out: NumberOut[] = [];
  for (const [skill, g] of bySkill) {
    const targets = new Set(g.map((h) => h.dst));
    if (targets.size >= 2) {
      let amount = 0, x = 0, y = 0, z = 0, tier: Tier = 0, wall = Infinity;
      for (const h of g) {
        amount += h.amount;
        x += h.p[0]; y += h.p[1]; z += h.p[2];
        if (h.tier > tier) tier = h.tier;
        if (h.wall < wall) wall = h.wall;
      }
      out.push({ key: `a:${skill}`, amount, n: targets.size, x: x / g.length, y: y / g.length, z: z / g.length, tier, area: true, wall });
      continue;
    }
    for (const h of g) out.push({ key: `t:${h.dst}`, amount: h.amount, n: 1, x: h.p[0], y: h.p[1], z: h.p[2], tier: h.tier, area: false, wall: h.wall });
  }
  return out;
}

/**
 * Running totals: hits under one key within merge_ms of the key's last hit (and within merge_max_ms of its first)
 * add up, so a combo or a multi-hit reads as one growing number. H is the shown number's handle.
 */
export class DmgMerge<H> {
  private readonly slots = new Map<string, { total: number; n: number; first: number; last: number; h: H | null }>();

  /** adds amount (over n targets) under key at now: the running total and target count, and the handle to update
   * (null: show a new number, then attach it) */
  add(key: string, amount: number, n: number, now: number): { total: number; n: number; h: H | null } {
    let s = this.slots.get(key);
    if (!s || now - s.last > FB.merge_ms || now - s.first > FB.merge_max_ms) {
      s = { total: 0, n: 0, first: now, last: now, h: null };
      this.slots.set(key, s);
    }
    s.total += amount;
    s.n = Math.max(s.n, n);
    s.last = now;
    return { total: s.total, n: s.n, h: s.h };
  }

  attach(key: string, h: H): void {
    const s = this.slots.get(key);
    if (s) s.h = h;
  }

  /** forgets keys idle past merge_ms */
  prune(now: number): void {
    for (const [k, s] of this.slots) if (now - s.last > FB.merge_ms) this.slots.delete(k);
  }
}

/** an area total's text: "×7 2,140"; a single target's: "380" */
export const numberText = (total: number, n: number): string => (n >= 2 ? `×${n} ${total.toLocaleString('ja-JP')}` : total.toLocaleString('ja-JP'));

// ---------------------------------------------------------------- name plates

/** how a plate shows: full (name and bar), bar (no name), dot (a small team dot), none */
export type PlateShow = 'full' | 'bar' | 'dot' | 'none';

/**
 * By side and distance: my squad (my side's humans) always full; other allies full within ally_name_m, a dot
 * beyond; enemies full only as my target or focus (I hit it lately), a nameless bar within enemy_bar_m, else none.
 */
export function plateShow(ally: boolean, squad: boolean, distM: number, target: boolean, focus: boolean): PlateShow {
  if (ally) return squad || distM <= FB.ally_name_m ? 'full' : 'dot';
  if (target || focus) return 'full';
  return distM <= FB.enemy_bar_m ? 'bar' : 'none';
}

/** a plate's layout priority (lower first): my target, then a focus (an enemy I hit lately), then by distance */
export const platePrio = (target: boolean, focus: boolean, distM: number): number => (target ? 0 : focus ? 1e5 : 2e5) + Math.max(0, distM);

/** text width in px at font size px: wide (CJK) characters a full em, the rest ~0.6 em */
export function textPx(s: string, px: number): number {
  let w = 0;
  for (let i = 0; i < s.length; i++) w += s.charCodeAt(i) > 0x2000 ? px : px * 0.6;
  return w;
}

/**
 * A plate's estimated size (px) as drawn in a mode (style.css .plate): full = the name line (14 px bold with padding
 * on the target, with its '▲ ' / '■ ' mark), a tag line (BOT, 傭兵) and a clan line, then the HP track; bar = the
 * track alone (44×4, the focus track 104×8). out[0] width, out[1] height. No DOM read (a read would force a layout).
 */
export function plateSize(nameW12: number, lines: number, mode: PlateShow, focus: boolean, target: boolean, out: Float32Array | number[]): void {
  const trackW = focus ? 106 : mode === 'bar' ? 46 : 66, trackH = (focus ? 10 : mode === 'bar' ? 6 : 7) + 2;
  if (mode !== 'full') {
    out[0] = trackW;
    out[1] = trackH;
    return;
  }
  const nameW = target ? (nameW12 * 14) / 12 + 12 + 18 : nameW12 + 16, nameH = target ? 17.5 : 15;
  out[0] = Math.max(trackW, nameW);
  out[1] = nameH + lines * 13 + trackH;
}

/**
 * One plate in the declutter pass. Screen px; the anchor (sx, sy) is the plate's bottom centre (it is drawn
 * translate(-50%, -100%)). w×h its size full, bw×bh as a bar; want the mode asked for ('full' or 'bar');
 * keep: never hidden (my target, a focus). The pass writes outY (the anchor's new y) and outMode.
 */
export interface PlateBox { sx: number; sy: number; w: number; h: number; bw: number; bh: number; prio: number; want: PlateShow; keep: boolean; outY: number; outMode: PlateShow }

/** reusable scratch of declutterPlates: the placed rects (x0 y0 x1 y1 each) and the visiting order */
export class PlateScratch {
  rects = new Float32Array(4 * 64);
  order: number[] = [];
}

/**
 * Screen-space declutter of the full and bar plates, allocation-free (scratch is reused): plates are visited by
 * prio (insertion sort; a frame has tens); past plate_full_max full plates the rest are bars; a plate overlapping
 * one already placed is nudged up just past it (plate_gap_px), at most plate_nudges times and plate_lift_max_px in
 * all. A full plate that still overlaps becomes a bar (the name hides) and tries again from its own spot; a bar that
 * still overlaps hides ('none') unless keep (it stays a bar where it is). Returns how many plates are shown full.
 */
export function declutterPlates(boxes: readonly PlateBox[], n: number, scratch: PlateScratch, fullMax = FB.plate_full_max, nudges = FB.plate_nudges, gap = FB.plate_gap_px, liftMax = FB.plate_lift_max_px): number {
  const order = scratch.order;
  order.length = 0;
  for (let i = 0; i < n; i++) {
    let j = order.length;
    order.push(i);
    while (j > 0 && boxes[order[j - 1]].prio > boxes[i].prio) {
      order[j] = order[j - 1];
      j--;
    }
    order[j] = i;
  }
  if (scratch.rects.length < 4 * n) scratch.rects = new Float32Array(4 * Math.max(n, scratch.rects.length));
  const r = scratch.rects;
  let placed = 0, full = 0;
  for (let k = 0; k < n; k++) {
    const b = boxes[order[k]];
    let mode: PlateShow = b.want === 'full' && full >= fullMax ? 'bar' : b.want;
    if (mode !== 'full' && mode !== 'bar') {
      b.outMode = mode;
      b.outY = b.sy;
      continue;
    }
    let y = b.sy, ok = false;
    for (;;) {
      const w = mode === 'full' ? b.w : b.bw, h = mode === 'full' ? b.h : b.bh;
      const x0 = b.sx - w / 2, x1 = b.sx + w / 2;
      y = b.sy;
      for (let t = 0; ; t++) {
        let hit = -1;
        for (let q = 0; q < placed; q++) {
          if (x0 < r[4 * q + 2] && r[4 * q] < x1 && y - h < r[4 * q + 3] && r[4 * q + 1] < y) {
            hit = q;
            break;
          }
        }
        if (hit < 0) {
          ok = true;
          break;
        }
        const up = r[4 * hit + 1] - gap; // the anchor just above the plate it hit
        if (t >= nudges || b.sy - up > liftMax) break;
        y = up;
      }
      if (ok || mode === 'bar') break;
      mode = 'bar';
    }
    if (!ok && !b.keep) {
      b.outMode = 'none';
      b.outY = b.sy;
      continue;
    }
    if (!ok) y = b.sy; // a kept bar stays at its own spot, over the others
    const w = mode === 'full' ? b.w : b.bw, h = mode === 'full' ? b.h : b.bh;
    r[4 * placed] = b.sx - w / 2;
    r[4 * placed + 1] = y - h;
    r[4 * placed + 2] = b.sx + w / 2;
    r[4 * placed + 3] = y;
    placed++;
    if (mode === 'full') full++;
    b.outMode = mode;
    b.outY = y;
  }
  return full;
}

// ---------------------------------------------------------------- kill feed

export type KillTag = 'kill' | 'death' | null;
/** a named line (killer ⟫ victim), or an army line for a map cell: allies and enemies down there lately */
export interface KillLine {
  at: number; killer: string; victim: string; tag: KillTag; killerTeam: number; victimTeam: number;
  cell?: string; first?: number; allyDown?: number; enemyDown?: number;
}

/**
 * The kill feed, newest first, at most feed_max lines, each for feed_ms. My own kills and deaths are always named
 * lines. Others' kills in one map cell within feed_group_ms of that cell's first: the first is a named line, the
 * second turns it into the cell's army line ("ほ5　味方 2 倒れた／敵 3 倒れた"), which counts on and moves to the top.
 */
export class KillFeed {
  readonly lines: KillLine[] = [];

  constructor(private readonly myTeam = -1) {}

  add(now: number, killer: string, victim: string, tag: KillTag, killerTeam = -1, victimTeam = -1, cell = ''): void {
    if (!tag && cell) {
      const i = this.lines.findIndex((l) => l.cell === cell && !l.tag && now - (l.first ?? l.at) <= FB.feed_group_ms);
      if (i >= 0) {
        const l = this.lines[i];
        if (l.allyDown === undefined) {
          l.allyDown = l.victimTeam === this.myTeam ? 1 : 0;
          l.enemyDown = l.victimTeam === this.myTeam ? 0 : 1;
        }
        if (victimTeam === this.myTeam) l.allyDown!++;
        else l.enemyDown!++;
        l.at = now;
        this.lines.splice(i, 1);
        this.lines.unshift(l);
        return;
      }
    }
    this.lines.unshift({ at: now, killer, victim, tag, killerTeam, victimTeam, cell: cell || undefined, first: now });
    if (this.lines.length > FB.feed_max) this.lines.length = FB.feed_max;
  }

  /** drops the expired lines; true when the feed changed */
  prune(now: number): boolean {
    let n = this.lines.length;
    while (n > 0 && now - this.lines[n - 1].at > FB.feed_ms) n--;
    if (n === this.lines.length) return false;
    this.lines.length = n;
    return true;
  }
}

// ---------------------------------------------------------------- being hit

/**
 * Where (dx, dz) — the attacker minus me — lies on screen for a camera looking along (fx, fz) on the
 * ground: 0 = straight ahead (top of the screen), +π/2 = right, ±π = behind (bottom). Screen right is
 * forward × up = (−fz, fx).
 */
export const screenAngle = (fx: number, fz: number, dx: number, dz: number): number => Math.atan2(dx * -fz + dz * fx, dx * fx + dz * fz);

/** the red edge's strength for a hit of dmg on maxHp: vignette_min, growing with the damage share, ≤ 1 */
export const vignetteStrength = (dmg: number, maxHp: number): number =>
  Math.min(1, FB.vignette_min + FB.vignette_gain * (maxHp > 0 ? Math.max(0, dmg) / maxHp : 0));

/** the edge sinceMs after a hit of the given strength: an ease-out to 0 over vignette_ms */
export function vignetteAt(strength: number, sinceMs: number): number {
  if (sinceMs < 0 || sinceMs >= FB.vignette_ms) return 0;
  const k = 1 - sinceMs / FB.vignette_ms;
  return strength * k * k;
}

/** the low-HP edge: under low_hp, a double beat each heartbeat_ms, harder the lower the HP; 0 otherwise and when dead */
export function heartbeat(hp: number, maxHp: number, now: number): number {
  const share = maxHp > 0 ? hp / maxHp : 1;
  if (hp <= 0 || share >= FB.low_hp) return 0;
  const depth = 0.45 + 0.55 * (1 - share / FB.low_hp);
  const p = (now % FB.heartbeat_ms) / FB.heartbeat_ms;
  // lub (p≈0.05) and dub (p≈0.25) over a low floor
  const beat = Math.max(Math.exp(-((p - 0.05) ** 2) / 0.003), 0.7 * Math.exp(-((p - 0.25) ** 2) / 0.003));
  return depth * (0.2 + 0.8 * beat);
}

// ---------------------------------------------------------------- enemy HP trail

/**
 * The white lost-chunk bar behind an HP bar (shares of max HP): it never stays below the HP (healing pulls
 * it up at once), holds trail_hold_ms after a drop, then falls at trail_fall_per_s down to the HP.
 */
export function trailStep(trail: number, hp: number, sinceDropMs: number, dt: number): number {
  if (trail <= hp) return hp;
  if (sinceDropMs < FB.trail_hold_ms) return trail;
  return Math.max(hp, trail - FB.trail_fall_per_s * dt);
}

interface FocusEntry { until: number; hp: number; trail: number; dropAt: number }

/** Per body: whether I hit it lately (its HP bar is shown big) and its trail, fed with the drawn HP each frame. */
export class EnemyFocus {
  private readonly m = new Map<number, FocusEntry>();

  private entry(id: number): FocusEntry {
    let e = this.m.get(id);
    if (!e) {
      e = { until: -Infinity, hp: 1, trail: 1, dropAt: -Infinity };
      this.m.set(id, e);
    }
    return e;
  }

  mark(id: number, now: number): void {
    this.entry(id).until = now + FB.focus_ms;
  }

  focused(id: number, now: number): boolean {
    const e = this.m.get(id);
    return !!e && now <= e.until;
  }

  /** the trail share after this frame's drawn HP share */
  step(id: number, hp: number, now: number, dt: number): number {
    const e = this.entry(id);
    if (hp < e.hp - 1e-6) {
      e.trail = Math.max(e.trail, e.hp);
      e.dropAt = now;
    }
    e.hp = hp;
    e.trail = trailStep(e.trail, hp, now - e.dropAt, dt);
    return e.trail;
  }

  forget(id: number): void {
    this.m.delete(id);
  }
}

// ---------------------------------------------------------------- DOM layer

const el = (tag: string, cls: string, parent?: HTMLElement, text?: string) => {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  parent?.appendChild(e);
  return e;
};

interface Arc { e: HTMLElement; at: number; x: number; z: number; strength: number }

/**
 * The hit feedback HUD: the hit marker over the crosshair (with its ×count), the kill feed (top right, fed by
 * the message log's kill lines: one buffer), the
 * red edge and the low-HP beat, the direction arcs to attackers, and the target ring. Writes styles only
 * while something shows; the kill feed is rebuilt only when it changes.
 */
export class FeedbackHud {
  readonly marker = new HitMarker();
  readonly feed: KillFeed;
  private readonly markerEl: HTMLElement;
  private readonly countEl: HTMLElement;
  private readonly feedEl: HTMLElement;
  private readonly edgeEl: HTMLElement;
  private readonly arcsEl: HTMLElement;
  private readonly arcs: Arc[] = [];
  private readonly ringEl: HTMLElement;
  private nextArc = 0;
  private edgeStrength = 0;
  private edgeAt = -Infinity;
  private shownMarker = false;
  private shownEdge = -1;
  private feedDirty = false;
  private ringShown = false;

  constructor(parent: HTMLElement, private readonly crosshair: HTMLElement, feedParent: HTMLElement, log: MessageLog, myTeam = -1) {
    this.feed = new KillFeed(myTeam);
    // the edge and the ring sit under the rest of the HUD (plates, numbers, bars)
    this.ringEl = el('div', 'fb-ring');
    this.edgeEl = el('div', 'fb-edge');
    parent.prepend(this.edgeEl, this.ringEl);
    this.arcsEl = el('div', 'fb-arcs', parent);
    for (let i = 0; i < FB.arcs; i++) {
      const e = el('div', 'fb-arc', this.arcsEl);
      this.arcs.push({ e, at: -Infinity, x: 0, z: 0, strength: 0 });
    }
    this.markerEl = el('div', 'fb-marker', parent);
    for (let i = 0; i < 4; i++) el('i', '', this.markerEl);
    this.countEl = el('div', 'fb-count', this.markerEl);
    this.feedEl = el('div', 'fb-feed', feedParent);
    log.onKill = (l) => {
      this.feed.add(l.at, l.killer?.name ?? '', l.victim?.name ?? '', l.tag ?? null, l.killer?.team ?? -1, l.victim?.team ?? -1, l.cell ?? '');
      this.feedDirty = true;
    };
  }

  /** my hit landed (kind by power tier) */
  hit(now: number, kind: MarkerKind): void {
    this.marker.hit(now, kind);
  }

  /** my hit killed */
  kill(now: number): void {
    this.marker.kill(now);
  }

  /** I was hit for dmg of maxHp; the attacker stands at (x, z) (null: unknown, no arc) */
  hurt(now: number, dmg: number, maxHp: number, from: readonly number[] | null): void {
    const s = vignetteStrength(dmg, maxHp);
    // a new hit never weakens a stronger edge that is still showing
    this.edgeStrength = Math.max(s, vignetteAt(this.edgeStrength, now - this.edgeAt));
    this.edgeAt = now;
    if (!from) return;
    // the same attacker within the arc time refreshes its arc
    let a = this.arcs.find((r) => now - r.at < FB.arc_ms && Math.hypot(r.x - from[0], r.z - from[2]) < 1.5);
    if (!a) {
      a = this.arcs[this.nextArc];
      this.nextArc = (this.nextArc + 1) % this.arcs.length;
    }
    a.at = now;
    a.x = from[0];
    a.z = from[2];
    a.strength = s;
  }

  /** the ground ring under the target: centre (sx, sy), radii in px and opacity (ringAlpha); alpha 0 hides it.
   * Writes styles only when a rounded value changes. */
  ring(sx: number, sy: number, rx: number, ry: number, enemy: boolean, alpha = 1): void {
    if (alpha <= 0) return this.hideRing();
    const s = this.ringEl.style;
    if (!this.ringShown) {
      this.ringShown = true;
      s.display = 'block';
    }
    const w = `${Math.round(2 * rx)}px`, h = `${Math.round(2 * ry)}px`;
    const t = `translate(${Math.round(sx - rx)}px, ${Math.round(sy - ry)}px)`, o = String(Math.round(alpha * 50) / 50);
    if (s.width !== w) s.width = w;
    if (s.height !== h) s.height = h;
    if (s.transform !== t) s.transform = t;
    if (s.opacity !== o) s.opacity = o;
    if (this.ringEl.classList.contains('ally') === enemy) this.ringEl.classList.toggle('ally', !enemy);
  }

  hideRing(): void {
    if (!this.ringShown) return;
    this.ringShown = false;
    this.ringEl.style.display = 'none';
  }

  /**
   * once per frame: me at (mx, mz) seen by a camera looking along (fx, fz); my HP for the low-HP beat
   */
  frame(now: number, mx: number, mz: number, fx: number, fz: number, hp: number, maxHp: number): void {
    const m = this.marker;
    if (m.visible(now)) {
      this.shownMarker = true;
      const ms = this.markerEl.style;
      ms.display = 'block';
      ms.opacity = String(m.fade(now));
      const p = m.pulse(now);
      ms.transform = `translate(-50%, -50%) scale(${p})`;
      this.crosshair.style.transform = `scale(${p})`;
      if (this.markerEl.dataset.kind !== m.kind) this.markerEl.dataset.kind = m.kind;
      const c = m.count > 1 ? `×${m.count}` : '';
      if (this.countEl.textContent !== c) this.countEl.textContent = c;
    } else if (this.shownMarker) {
      this.shownMarker = false;
      this.markerEl.style.display = 'none';
      this.crosshair.style.transform = '';
    }

    const edge = Math.min(1, Math.max(vignetteAt(this.edgeStrength, now - this.edgeAt), heartbeat(hp, maxHp, now) * 0.55));
    const q = Math.round(edge * 50) / 50;
    if (q !== this.shownEdge) {
      this.shownEdge = q;
      this.edgeEl.style.opacity = String(q);
    }

    for (const a of this.arcs) {
      const age = now - a.at;
      if (age > FB.arc_ms) {
        if (a.e.style.display !== 'none') a.e.style.display = 'none';
        continue;
      }
      const ang = screenAngle(fx, fz, a.x - mx, a.z - mz);
      const k = 1 - age / FB.arc_ms;
      a.e.style.display = 'block';
      a.e.style.opacity = String(Math.min(1, 0.35 + a.strength) * Math.min(1, k * 1.6));
      a.e.style.transform = `translate(-50%, -50%) rotate(${ang}rad)`;
    }

    if (this.feed.prune(now)) this.feedDirty = true;
    if (this.feedDirty) {
      this.feedDirty = false;
      this.feedEl.replaceChildren();
      for (const l of this.feed.lines) {
        if (l.allyDown !== undefined) {
          // an army line: where, and who fell there lately
          const row = el('div', 'fb-line army', this.feedEl);
          el('span', 'cell', row, l.cell ?? '');
          if (l.allyDown) el('span', 'down ally', row, `味方 ${l.allyDown} 倒れた`);
          if (l.allyDown && l.enemyDown) el('span', 'sep', row, '／');
          if (l.enemyDown) el('span', 'down enemy', row, `敵 ${l.enemyDown} 倒れた`);
          continue;
        }
        const row = el('div', `fb-line${l.tag ? ' ' + l.tag : ''}`, this.feedEl);
        if (l.killerTeam >= 0) flagEl(row, l.killerTeam);
        el('span', `k team${l.killerTeam}`, row, l.killer);
        row.appendChild(iconEl('actions', 'kill', 64, '⟫', 'x'));
        if (l.victimTeam >= 0) flagEl(row, l.victimTeam);
        el('span', `v team${l.victimTeam}`, row, l.victim);
      }
    }
  }
}

/**
 * Mass war: whether a word over a body (a status name, 無効, 痺れ, 盾) is drawn. As with the numbers, only where I am
 * involved: on me, on my target, or from me (src −1: unknown). Others' statuses on others stay on their bodies' looks.
 */
export function wordFloatShows(me: number, target: number, dst: number, src: number): boolean {
  return dst === me || src === me || (target >= 0 && dst === target);
}
