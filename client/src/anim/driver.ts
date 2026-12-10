// AnimDriver: a pure layer planner. From the body's sim state (position, facing, state,
// flags, action) it decides which clips play, at what clip time and with what final
// mixer weight, on three layers: base (locomotion), full (reactions, skills, steps;
// they cover the base, plan D4) and additive (hit jolts). It owns no three.js objects.
import type { Action } from '../actors';
import { ANIM, FXT, skill, stepTiming } from '../master';
import { St } from '../protocol';
import type { Grip } from './bones';
import { GATHER_HOLD_CLIP } from './gatherkinds';
import { type ClipEntry, clipEntry, hasClip } from './library';
import { clipForSkill } from './skillclips';
import { type HitCue, MotionEstimator, type Side4, sideOf, stepSideOf } from './motion';
import { type StopE, effectiveActive, fadeWeight, mapSkillTime, skillClock, slowedElapsed, walkClipTime } from './timing';

export interface AnimInput {
  now: number; dt: number;                  // rig clock ms (self performance.now, remote drawT), seconds
  x: number; y: number; z: number; facing: number;
  state: number; flags: number; ground: number;
  vy: number | null;                        // self: S.VY; remote: null → estimator
  stepSide: 'L' | 'R' | null;               // self: stepSideOf(StepDir); remote: null → sideways displacement since the step began
  action: Action | null;
  gateByState: boolean;                     // remote: true (clip only while state ∈ Startup/Active/Recovery, 100 ms grace); self: false
  frozen: boolean;                          // statusBits freeze
  /** Task 39: a live crystal node is in mining range (the scene's nodeHere); with crouch, on the ground and still, the body mines */
  mine?: boolean;
  /**
   * P2 (open world): the gather clip this body plays (clips/gather.ts GATHER_CLIP: mine, chop, sickle, fish_cast,
   * forage, scoop), null/absent = none; on the ground and still it plays without the crouch flag (fish_cast goes on
   * into fish_hold); a change restarts it
   */
  gather?: string | null;
  /** Task 11, town: the emote id (TOWN.emotes) the body shows, null/absent = none; its clip is `emote_<id>` */
  emote?: string | null;
  /** Task 11, town: our own emote key presses so far; a change restarts the emote even with the same id (a remote: absent) */
  emotePress?: number;
}
export interface LayerSample { clip: string; time: number; weight: number }  // time in clip seconds
export interface LayerPlan { base: LayerSample[]; full: LayerSample[]; additive: LayerSample[]; frozen: boolean }

/** the speed estimate approaches a steady speed from below and never reaches it; this much under walk_min_mps still walks */
const WALK_EPS_MPS = 0.01;
const JUMP_UP_MS = 150;        // jump_up plays only this long after takeoff
const LAND_VY_WINDOW_MS = 150; // the lowest vy over this much of the air decides heavy vs light
const LAND_OUT_MS = 100;       // landing → locomotion crossfade
const DOWN_MS = 350;           // down_<s>, then lie_<s>
const GETUP_MS = 450, GETUP_FADE_MS = 150;
/** the step_ready clip covers the sim's still startup (tuned 60 ms, Task 38); the side clip starts with the move */
const STEP_READY_MS = stepTiming().startupMs;
/** a remote's step side locks once it has moved this far sideways (its facing's right axis) since the step began */
const STEP_SIDE_LOCK_M = 0.2;
const SKILL_GRACE_MS = 100;    // gateByState: a fresh action shows before its state arrives
const LATE_SIGHT_MS = 50, LATE_FADE_MS = 80;
const FULL_OUT_MS = 150;       // a full-layer sample that is cut short fades out over this
const MAX_ADDITIVE = 2;
/** hitstops further than this from the rig clock (either side) are dropped: old, or on another clock */
const STOP_KEEP_MS = 5000;

type BaseMode = 'jump_up' | 'fall' | 'land' | 'mine' | 'gather' | 'emote' | 'crouch' | 'crouch_walk' | 'idle' | 'walk';
/** a mine sample at or above this weight shows the pickaxe and counts its strikes */
export const MINE_SHOW_W = 0.5;
/** an emote sample at or above this weight stows the held items (the hands are empty in every emote) */
export const EMOTE_SHOW_W = 0.5;
/** the current full-layer rule: key changes when the rule or its edge changes */
interface FullCur { key: string; kind: 'dead' | 'other'; sample: LayerSample; endsAt: number }
interface FullPrev extends FullCur { at: number }
interface Outgoing { sample: LayerSample; at: number }
interface Pending extends HitCue { seq: number }
interface Playing { clip: string; at: number; dur: number }

const mod = (a: number, m: number): number => ((a % m) + m) % m;
const wrapPi = (a: number): number => mod(a + Math.PI, 2 * Math.PI) - Math.PI;

/** sum the weights of samples with the same clip; the first one's time wins */
function merge(list: LayerSample[]): LayerSample[] {
  const out: LayerSample[] = [];
  for (const s of list) {
    const o = out.find((x) => x.clip === s.clip);
    if (o) o.weight = Math.min(1, o.weight + s.weight); else out.push({ ...s });
  }
  return out;
}

export class AnimDriver {
  private readonly dummy: boolean;
  private est!: MotionEstimator;
  private fresh = true;
  private prevState = St.Idle as number;
  private prevGrounded = true; private prevCrouch = false; private prevStepping = false;
  // edge times (rig clock ms)
  private airAt = 0; private landAt = -Infinity; private landClip = 'land_light';
  private crouchAt = 0; private stepAt = 0; private stepLock: 'L' | 'R' | null = null; private stepX = 0; private stepZ = 0;
  private deadAt = 0; private downAt = 0; private stunAt = 0; private getupAt = -Infinity;
  private fallSide: 'F' | 'B' = 'F';
  private vyHist: [number, number][] = [];
  // fall side source: the latest of setFallFrom and fired cues, by call order
  private fallFrom: { x: number; z: number } | null = null; private fallSeq = -1; private seq = 0;
  // skill identity
  private actKey: string | null = null; private actSeen = 0; private actLate = false;
  // base crossfade
  private mode: BaseMode | null = null; private modeKey = ''; private modeAt = 0; private modeFadeMs = 0;
  private fromBase: LayerSample[] = []; private lastBase: LayerSample[] = [];
  // full layer
  private prevFull: FullPrev | null = null; private outgoing: Outgoing[] = [];
  // additive
  private pending: Pending[] = []; private playing: Playing[] = [];
  // hitstops on the rig clock (M3 decision 2); kept across reset, every layer only reads its own window
  private stops: StopE[] = [];
  // mining (Task 39): when the loop started, its clip time in the last plan (null: not shown), the strikes so far
  private mineAt = 0; private mineT: number | null = null; private mineN = 0;
  // P2 gathering: the clip followed and when it began; the tool clip shown in the last plan (weight ≥ MINE_SHOW_W)
  private gatherClip: string | null = null; private gatherAt = 0; private gatherShown: string | null = null;
  // town emotes (Task 11): the id and press followed, when it began, whether it is over (moved, or a one-shot
  // seen mid-way), whether this plan shows it, and whether the last plan drew it at EMOTE_SHOW_W or more
  private emoteId: string | null = null; private emotePress = 0; private emoteAt = 0; private emoteOff = false; private emoteOn = false; private emoteW = 0;

  constructor(private readonly grip: Grip | 'dummy') {
    this.dummy = grip === 'dummy';
    this.reset();
  }

  /** teleport, revive, rig rebuilt, shown again after being hidden: the next plan starts clean */
  reset(): void {
    this.est = new MotionEstimator(ANIM.speed_smooth_ms);
    this.fresh = true;
    this.landAt = -Infinity; this.getupAt = -Infinity; this.stepLock = null; this.vyHist = [];
    this.actKey = null;
    this.mode = null; this.modeKey = ''; this.fromBase = []; this.lastBase = [];
    this.prevFull = null; this.outgoing = [];
    this.pending = []; this.playing = [];
    this.mineT = null;
    this.gatherClip = null; this.gatherShown = null;
    this.emoteId = null; this.emotePress = 0; this.emoteOn = false; this.emoteW = 0;
  }

  /** whether the last plan drew an emote at EMOTE_SHOW_W or more (the held items are stowed then) */
  get emoteShown(): boolean { return this.emoteW >= EMOTE_SHOW_W; }

  /** whether the last plan plays the emote: a loop while it shows, a one-shot until its clip ends (the plate label) */
  get emotePlaying(): boolean { return this.emoteOn; }

  /** the mine clip time of the last plan while the pickaxe shows (mine weight ≥ MINE_SHOW_W), else null */
  get mineTime(): number | null { return this.mineT; }
  /** how many strikes (the mine clip crossing its contact marker while shown) the plans have passed */
  get mineStrikes(): number { return this.mineN; }

  /** fires at min(state enters Hitstun, h.due) (a held cue only at h.due); dropped when it arrives while dead */
  queueHit(h: HitCue): void {
    if (!this.fresh && this.prevState === St.Dead) return;
    this.pending.push({ ...h, seq: this.seq++ });
  }

  /**
   * A hitstop at `at` (this rig's clock: self performance.now, remote drawT) for `ms`. It slows only the
   * layer whose own window holds `at`: the skill layer (with catch-up) or a reaction layer (without).
   * The base layer never sees it, and a stop on the wrong clock lies outside every window.
   */
  addHitStop(at: number, ms: number): void {
    if (ms > 0) this.stops.push({ at, ms });
  }

  /** the stops inside the window [start, end), relative to start */
  private stopsIn(start: number, end: number): StopE[] {
    const out: StopE[] = [];
    for (const s of this.stops) if (s.at >= start && s.at < end) out.push({ at: s.at - start, ms: s.ms });
    return out;
  }

  /** ms of reaction-layer time since `start` (window [start, end)): slowed by its stops, no catch-up */
  private slowed(now: number, start: number, end: number): number {
    if (this.stops.length === 0) return now - start;
    return slowedElapsed(now - start, this.stopsIn(start, end), FXT.hitstop_rate);
  }

  /** side for down/death */
  setFallFrom(x: number, z: number): void {
    this.fallFrom = { x, z }; this.fallSeq = this.seq++;
  }

  /** the full-layer sample the current rule chose in the last plan (not a fading-out one), or null */
  /** P2: the gather clip (its first clip: fish_cast for the cast and the hold) the last plan showed at MINE_SHOW_W or more, else null */
  get gatherShownClip(): string | null { return this.gatherShown; }

  get currentFull(): LayerSample | null { return this.prevFull?.sample ?? null; }
  /** the drawn horizontal speed estimate (m/s; the sprint look, anim/sprint.ts) */
  get speed(): number { return this.est?.speed ?? 0; }

  private entry(name: string): ClipEntry { return clipEntry(this.grip, name); }
  private ms(name: string): number { return this.entry(name).duration * 1000; }

  plan(i: AnimInput): LayerPlan {
    const now = i.now;
    if (this.stops.length) this.stops = this.stops.filter((s) => s.at + s.ms >= now - STOP_KEEP_MS && s.at <= now + STOP_KEEP_MS);
    this.est.push(now, i.x, i.y, i.z);
    const vy = i.vy ?? this.est.vy;
    const grounded = (i.flags & 2) !== 0, crouch = (i.flags & 1) !== 0;
    const stepping = (i.flags & 4) !== 0 || i.state === St.Step;
    const moving = this.est.speed >= ANIM.walk_min_mps - WALK_EPS_MPS;
    this.edges(i, now, vy, grounded, crouch, stepping);
    this.cues(i, now);
    this.noteEmote(i, now, grounded, crouch, moving);
    const g = this.dummy ? null : i.gather ?? null;
    if (g !== this.gatherClip) { this.gatherClip = g; this.gatherAt = now; }
    const full = this.full(i, now, stepping);
    const W = Math.min(1, full.reduce((s, x) => s + x.weight, 0));
    const base = this.base(i, now, vy, grounded, crouch, moving)
      .map((s) => ({ ...s, weight: s.weight * (1 - W) })).filter((s) => s.weight > 0);
    this.noteMine(base);
    const gs = this.gatherClip ? base.find((s) => s.weight >= MINE_SHOW_W && (s.clip === this.gatherClip || s.clip === GATHER_HOLD_CLIP[this.gatherClip!])) : undefined;
    this.gatherShown = gs ? this.gatherClip : null;
    this.emoteW = base.find((s) => s.clip.startsWith('emote_'))?.weight ?? 0;
    this.fresh = false;
    return { base, full, additive: this.additive(now), frozen: i.frozen };
  }

  /**
   * The emote rule (town): a new id, or a new press of the same id (emotePress), starts its clip now (a
   * one-shot first seen on a fresh rig is not replayed); the first movement ends it until the id or the
   * press changes; it shows on the ground, standing and still, while a loop lasts or a one-shot has time
   * left.
   */
  private noteEmote(i: AnimInput, now: number, grounded: boolean, crouch: boolean, moving: boolean): void {
    const id = this.dummy ? null : i.emote ?? null;
    const clip = id ? `emote_${id}` : '';
    const has = id !== null && hasClip(this.grip, clip);
    const press = i.emotePress ?? 0;
    if (id !== this.emoteId || press !== this.emotePress) {
      this.emoteId = id;
      this.emotePress = press;
      this.emoteAt = now;
      this.emoteOff = has && this.fresh && !this.entry(clip).loop;
    }
    if (id && moving) this.emoteOff = true;
    this.emoteOn = has && !this.emoteOff && grounded && !crouch && !moving && (this.entry(clip).loop || now - this.emoteAt < this.ms(clip));
  }

  /** the strike count: the shown mine clip crossing its contact marker (also across the loop's wrap) */
  private noteMine(base: LayerSample[]): void {
    const m = base.find((s) => s.clip === 'mine');
    if (!m || m.weight < MINE_SHOW_W) { this.mineT = null; return; }
    const c = this.entry('mine').markers?.contact[0];
    const prev = this.mineT, t = m.time;
    if (c !== undefined && prev !== null && (prev <= t ? prev < c && t >= c : prev < c || t >= c)) this.mineN++;
    this.mineT = t;
  }

  /** record edges with their time; a second plan at the same now sees no edge */
  private edges(i: AnimInput, now: number, vy: number, grounded: boolean, crouch: boolean, stepping: boolean): void {
    const st = i.state;
    if (this.fresh) {
      // shown mid-state: show the pose for now, not a replay of an edge we never saw
      if (!grounded) this.airAt = now - JUMP_UP_MS;
      if (crouch && !this.dummy) this.crouchAt = now - this.ms('crouch');
      if (stepping) { this.stepAt = now; this.stepLock = null; this.stepX = i.x; this.stepZ = i.z; }
      if (st === St.Dead) { this.deadAt = now - this.ms(this.dummy ? 'death' : 'death_F'); this.fallSide = this.sideNow(i); }
      if (st === St.Down) { this.downAt = now - DOWN_MS; this.fallSide = this.sideNow(i); }
      if (st === St.Stun) this.stunAt = now - (this.dummy ? 0 : this.entry('stun').fadeInMs);
    } else {
      if (this.prevGrounded && !grounded) { this.airAt = now; this.vyHist = []; this.landAt = -Infinity; }
      if (!this.prevGrounded && grounded) {
        let low = Infinity;
        for (const [t, v] of this.vyHist) if (t >= now - LAND_VY_WINDOW_MS) low = Math.min(low, v);
        this.landClip = low <= -ANIM.heavy_land_vy ? 'land_heavy' : 'land_light';
        this.landAt = now;
      }
      if (crouch && !this.prevCrouch) this.crouchAt = now;
      if (stepping && !this.prevStepping) { this.stepAt = now; this.stepLock = null; this.stepX = i.x; this.stepZ = i.z; }
      if (st !== this.prevState) {
        if (st === St.Dead) { this.deadAt = now; this.fallSide = this.sideNow(i); }
        if (st === St.Down) { this.downAt = now; this.fallSide = this.sideNow(i); }
        if (st === St.Stun) this.stunAt = now;
        if (this.prevState === St.Down && st !== St.Dead) this.getupAt = now;
      }
    }
    if (!grounded) {
      const last = this.vyHist[this.vyHist.length - 1];
      if (last && last[0] === now) last[1] = vy; else this.vyHist.push([now, vy]);
      while (this.vyHist.length && this.vyHist[0][0] < now - LAND_VY_WINDOW_MS) this.vyHist.shift();
    }
    this.prevGrounded = grounded; this.prevCrouch = crouch; this.prevStepping = stepping;
  }

  private sideNow(i: AnimInput): 'F' | 'B' {
    if (!this.fallFrom) return 'F';
    return sideOf(i.facing, i.x, i.z, this.fallFrom.x, this.fallFrom.z) === 'B' ? 'B' : 'F';
  }

  private cues(i: AnimInput, now: number): void {
    const st = i.state;
    const hitstunEdge = !this.fresh && st === St.Hitstun && this.prevState !== St.Hitstun;
    if (!this.fresh && this.prevState === St.Dead && st !== St.Dead) this.outgoing = [];
    this.prevState = st;
    if (st === St.Dead) this.pending = this.pending.filter((c) => c.due > now);
    if (hitstunEdge) {
      const k = this.pending.findIndex((c) => !c.hold);
      if (k >= 0) this.fire(i, this.pending.splice(k, 1)[0], now);
      else if (this.pending.length === 0) this.play('hit_F', now); // D1
      // else: only held cues wait, each fires at its own due (Task 34)
    }
    const due = this.pending.filter((c) => c.due <= now);
    this.pending = this.pending.filter((c) => c.due > now);
    for (const c of due) this.fire(i, c, c.due);
  }

  private fire(i: AnimInput, c: Pending, at: number): void {
    const side: Side4 = sideOf(i.facing, i.x, i.z, c.fromX, c.fromZ);
    this.play(`hit_${side}`, at);
    if (c.seq > this.fallSeq) { this.fallFrom = { x: c.fromX, z: c.fromZ }; this.fallSeq = c.seq; }
  }

  private play(clip: string, at: number): void {
    if (!hasClip(this.grip, clip)) return;
    this.playing.push({ clip, at, dur: this.ms(clip) });
  }

  private additive(now: number): LayerSample[] {
    // a slowed reaction plays to its end: it lasts until its own (slowed) time reaches the clip length
    const live: { p: Playing; el: number }[] = [];
    for (const p of this.playing) {
      const el = this.slowed(now, p.at, p.at + p.dur);
      if (el < p.dur) live.push({ p, el });
    }
    this.playing = live.map((x) => x.p);
    const out: LayerSample[] = [];
    for (const { p, el } of live.sort((a, b) => b.p.at - a.p.at)) {
      if (out.length >= MAX_ADDITIVE) break;
      if (out.some((s) => s.clip === p.clip)) continue;
      out.push({ clip: p.clip, time: el / 1000, weight: 1 });
    }
    return out;
  }

  private full(i: AnimInput, now: number, stepping: boolean): LayerSample[] {
    const a = i.action;
    const aKey = a ? `${a.skill}@${a.t0}` : null;
    if (aKey !== this.actKey) {
      this.actKey = aKey;
      if (a) { this.actSeen = now; this.actLate = now - a.t0 > LATE_SIGHT_MS; }
    }
    const cur = this.fullRule(i, now, stepping);
    const prev = this.prevFull;
    if (prev && cur?.key !== prev.key && prev.kind !== 'dead' && now < prev.endsAt) {
      this.outgoing.push({ sample: prev.sample, at: prev.at }); // T10a: fades from the last plan it was in
    }
    this.prevFull = cur ? { ...cur, at: now } : null;
    const out: LayerSample[] = cur ? [cur.sample] : [];
    this.outgoing = this.outgoing.filter((o) => now - o.at < FULL_OUT_MS);
    for (const o of this.outgoing) out.push({ ...o.sample, weight: o.sample.weight * (1 - fadeWeight(now - o.at, FULL_OUT_MS)) });
    return merge(out).filter((s) => s.weight > 0);
  }

  /** the first matching full-layer rule */
  private fullRule(i: AnimInput, now: number, stepping: boolean): FullCur | null {
    const st = i.state, d = this.dummy, s = this.fallSide;
    const smp = (clip: string, time: number, weight: number): LayerSample => ({ clip, time, weight });
    if (st === St.Dead) {
      const name = d ? 'death' : `death_${s}`, e = this.entry(name), el = now - this.deadAt;
      const t = this.slowed(now, this.deadAt, Infinity);
      return { key: `dead@${this.deadAt}`, kind: 'dead', sample: smp(name, Math.min(t / 1000, e.duration), fadeWeight(el, e.fadeInMs)), endsAt: Infinity };
    }
    if (!d && st === St.Down) {
      const el = now - this.downAt, down = this.entry(`down_${s}`);
      const t = this.slowed(now, this.downAt, Infinity);
      const sample = t < DOWN_MS
        ? smp(`down_${s}`, Math.min(t / 1000, down.duration), 0)
        : smp(`lie_${s}`, mod((t - DOWN_MS) / 1000, this.entry(`lie_${s}`).duration), 0);
      sample.weight = fadeWeight(el, down.fadeInMs);
      return { key: `down@${this.downAt}`, kind: 'other', sample, endsAt: Infinity };
    }
    if (!d && now - this.getupAt < GETUP_MS) {
      const el = now - this.getupAt, e = this.entry(`getup_${s}`);
      const w = fadeWeight(el, e.fadeInMs) * (1 - fadeWeight(el - (GETUP_MS - GETUP_FADE_MS), GETUP_FADE_MS));
      const t = this.slowed(now, this.getupAt, this.getupAt + GETUP_MS);
      return { key: `getup@${this.getupAt}`, kind: 'other', sample: smp(`getup_${s}`, Math.min(t / 1000, e.duration), w), endsAt: this.getupAt + GETUP_MS };
    }
    if (!d && st === St.Stun) {
      const e = this.entry('stun'), el = now - this.stunAt;
      const t = this.slowed(now, this.stunAt, Infinity);
      return { key: `stun@${this.stunAt}`, kind: 'other', sample: smp('stun', mod(t / 1000, e.duration), fadeWeight(el, e.fadeInMs)), endsAt: Infinity };
    }
    const a = i.action;
    if (a) {
      const sk = skill(a.skill);
      const n = Math.max(1, sk?.hit_count ?? 1), iv = sk?.hit_interval_ms ?? 0;
      const S = a.startup, Aeff = effectiveActive(a.active, n, iv), R = a.recovery, end = S + Aeff + R;
      const e = now - a.t0;
      const phase = st === St.Startup || st === St.Active || st === St.Recovery;
      if (e >= 0 && e < end && (!i.gateByState || phase || now - this.actSeen <= SKILL_GRACE_MS)) {
        const name = d ? 'swing' : clipForSkill(a.skill, a.geometry, this.grip as Grip), en = this.entry(name);
        // the skill clock: slowed by this action's own stops, caught up in recovery (M3 decision 2)
        const eClock = this.stops.length
          ? skillClock(e, S, Aeff, R, this.stopsIn(a.t0, a.t0 + end), FXT.hitstop_rate, FXT.hitstop_catchup_max)
          : e;
        const time = en.markers
          ? mapSkillTime(eClock, S, Aeff, R, n, iv, { duration: en.duration, markers: en.markers })
          : (eClock / end) * en.duration;
        const w = fadeWeight(now - this.actSeen, this.actLate ? LATE_FADE_MS : en.fadeInMs);
        return { key: `skill@${this.actKey}`, kind: 'other', sample: smp(name, time, w), endsAt: a.t0 + end };
      }
    }
    if (!d && stepping) {
      const el = now - this.stepAt, ready = this.entry('step_ready');
      const w = fadeWeight(el, ready.fadeInMs);
      let sample = smp('step_ready', Math.min(el / 1000, ready.duration), w);
      if (el >= STEP_READY_MS) {
        // a remote: the side it has moved to since the step began. Not the speed estimate's direction: with
        // a 60 ms startup that still points where the body was walking before the step.
        if (!i.stepSide && !this.stepLock) {
          const dx = i.x - this.stepX, dz = i.z - this.stepZ;
          if (Math.abs(Math.cos(i.facing) * dx - Math.sin(i.facing) * dz) >= STEP_SIDE_LOCK_M) this.stepLock = stepSideOf(i.facing, dx, dz);
        }
        const side = i.stepSide ?? this.stepLock;
        if (side) sample = smp(`step_${side}`, Math.min((el - STEP_READY_MS) / 1000, this.entry(`step_${side}`).duration), w);
        else sample.time = ready.duration; // side unknown: hold the ready pose
      }
      return { key: `step@${this.stepAt}`, kind: 'other', sample, endsAt: Infinity };
    }
    return null;
  }

  private base(i: AnimInput, now: number, vy: number, grounded: boolean, crouch: boolean, moving: boolean): LayerSample[] {
    const mode: BaseMode = this.dummy ? 'idle'
      : !grounded ? (vy > 0 && now - this.airAt < JUMP_UP_MS ? 'jump_up' : 'fall')
      : now - this.landAt < this.ms(this.landClip) ? 'land'
      : this.emoteOn ? 'emote'
      : !moving && this.gatherClip && hasClip(this.grip, this.gatherClip) ? 'gather'
      : crouch ? (moving ? 'crouch_walk' : i.mine && hasClip(this.grip, 'mine') ? 'mine' : 'crouch')
      : moving ? 'walk' : 'idle';
    // an emote is its own mode per id and start, so one emote crossfades into the next
    const key = mode === 'emote' ? `emote_${this.emoteId}@${this.emoteAt}` : mode === 'gather' ? `gather_${this.gatherClip}@${this.gatherAt}` : mode;
    if (key !== this.modeKey) {
      if (this.mode === null) { this.fromBase = []; this.modeFadeMs = 0; }
      else {
        this.fromBase = this.lastBase;
        this.modeFadeMs = mode === 'land' ? 0 : this.mode === 'land' ? LAND_OUT_MS : this.entry(mode === 'emote' ? `emote_${this.emoteId}` : mode === 'gather' ? this.gatherClip! : mode).fadeInMs;
      }
      this.mode = mode; this.modeKey = key; this.modeAt = now;
      if (mode === 'mine') this.mineAt = now;
    }
    const cur = this.modeSamples(i, now, mode);
    const k = fadeWeight(now - this.modeAt, this.modeFadeMs);
    const out = merge([
      ...cur.map((s) => ({ ...s, weight: s.weight * k })),
      ...this.fromBase.map((s) => ({ ...s, weight: s.weight * (1 - k) })),
    ]).filter((s) => s.weight > 0);
    if (k >= 1) this.fromBase = [];
    this.lastBase = out;
    return out;
  }

  private modeSamples(i: AnimInput, now: number, mode: BaseMode): LayerSample[] {
    const one = (clip: string, time: number): LayerSample[] => [{ clip, time, weight: 1 }];
    switch (mode) {
      case 'jump_up': return one('jump_up', Math.min((now - this.airAt) / 1000, this.entry('jump_up').duration));
      case 'fall': return one('fall', mod((now - this.airAt) / 1000, this.entry('fall').duration));
      case 'land': return one(this.landClip, Math.min((now - this.landAt) / 1000, this.entry(this.landClip).duration));
      // one swing per loop from the moment mining began, at a steady rhythm
      case 'mine': return one('mine', mod((now - this.mineAt) / 1000, this.entry('mine').duration));
      case 'gather': {
        // a one-shot (the cast) goes on into its hold loop; the mine clip keeps its strike rhythm from the start
        const clip = this.gatherClip!, e = this.entry(clip), t = (now - this.gatherAt) / 1000;
        if (e.loop) return one(clip, mod(t, e.duration));
        const hold = GATHER_HOLD_CLIP[clip];
        if (t < e.duration || !hold || !hasClip(this.grip, hold)) return one(clip, Math.min(t, e.duration));
        return one(hold, mod(t - e.duration, this.entry(hold).duration));
      }
      case 'emote': {
        const clip = `emote_${this.emoteId}`, e = this.entry(clip), t = (now - this.emoteAt) / 1000;
        return one(clip, e.loop ? mod(t, e.duration) : Math.min(t, e.duration));
      }
      case 'crouch': return one('crouch', Math.min((now - this.crouchAt) / 1000, this.entry('crouch').duration));
      case 'crouch_walk': return one('crouch_walk', walkClipTime(this.est.dist));
      case 'idle': return one('idle', mod(now / 1000, this.entry('idle').duration));
      case 'walk': {
        const a = wrapPi(Math.atan2(-this.est.dirX, -this.est.dirZ) - i.facing);
        const c = Math.cos(a), s = Math.sin(a), t = walkClipTime(this.est.dist);
        const ws: [string, number][] = [['walk', Math.max(0, c)], ['walk_back', Math.max(0, -c)], ['strafe_R', Math.max(0, -s)], ['strafe_L', Math.max(0, s)]];
        const sum = ws.reduce((x, [, w]) => x + w, 0);
        return ws.filter(([, w]) => w > 0).map(([clip, w]) => ({ clip, time: t, weight: w / sum }));
      }
    }
  }
}
