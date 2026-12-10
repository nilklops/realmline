// HorseRig (M14): the riding horse as one skinned voxel mesh (model.ts), posed in code every frame
// from the ride's speed, turn rate, vertical speed and the slope. Nothing is baked: the gait cycle is a
// phase that runs at a stride rate set by the speed, and each gait (walk, trot, canter, gallop) is a
// set of footfall offsets per leg, a stance share and amplitudes; the gaits blend by speed with the
// one phase, so a change of speed never pops. One-shot events (appear, mount, dismount, rear,
// stumble, fall) lay over the locomotion by their own clocks.
//
// Graph: root (group: the rider's feet position and heading, set by the caller) > mesh
// (THREE.SkinnedMesh) > the skeleton's root bone (lean, pitch, event tilts about the right pivots) >
// body > neck > head, body > tail, body > upper leg > lower leg. The blob shadow sits under root.
//
// Footfall patterns (leg phase 0 = the hoof strikes; offsets of FL, FR, BL, BR):
//   walk    4-beat lateral    BL 0, FL .25, BR .5, FR .75         stance .62
//   trot    2-beat diagonal   FL+BR 0, FR+BL .5                   stance .45
//   canter  3-beat (right lead) BL 0, BR+FL .3, FR .6, suspension stance .38
//   gallop  4-beat transverse BL 0, BR .1, FL .38, FR .5, suspension stance .30
import * as THREE from 'three/webgpu';
import { FLASH_RGB } from '../hitfx';
import { POSE_SLACK_MS, animUpdateHz } from '../anim/lod';
import { makeSkeleton, type RigSkeleton } from '../anim/skin';
import type { V3 } from '../anim/bones';
import { type HorseLook, type HorseModel, HORSE_BONES, horseLookKey, horseModel, normLook, requestHorseModel, starterLook } from './model';

export type Gait = 'idle' | 'walk' | 'trot' | 'canter' | 'gallop';
export const GAITS: readonly Gait[] = ['idle', 'walk', 'trot', 'canter', 'gallop'];
type Moving = Exclude<Gait, 'idle'>;

/** the speeds (m/s) where one gait gives way to the next (the blend spans ±GAIT_BLEND around each) */
export const GAIT_SPEEDS: Readonly<Record<Moving, number>> = { walk: 0.45, trot: 2.2, canter: 5.5, gallop: 8.5 };
const GAIT_BLEND = 1;
const IDLE_BLEND = 0.4;

export interface HorseFrame {
  nowMs: number;
  /** horizontal m/s */
  speed: number;
  /** top ride speed m/s (~11.7) */
  top: number;
  /** yaw rate rad/s, + = left */
  turn: number;
  /** vertical m/s */
  vy: number;
  onGround: boolean;
  /** ground pitch along the heading, rad, + = uphill */
  slope: number;
}

export type HorseEvent = 'mount' | 'dismount' | 'rear' | 'stumble' | 'fall' | 'appear';

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const TAU = Math.PI * 2;
const frac = (x: number) => x - Math.floor(x);

/** each gait's share at a speed (they sum to 1) */
export function gaitWeights(speed: number): Record<Gait, number> {
  const s = Math.max(0, speed);
  const up = (at: number, w: number) => smooth(at - w, at + w, s);
  const walk = up(GAIT_SPEEDS.walk, IDLE_BLEND), trot = up(GAIT_SPEEDS.trot, GAIT_BLEND);
  const canter = up(GAIT_SPEEDS.canter, GAIT_BLEND), gallop = up(GAIT_SPEEDS.gallop, GAIT_BLEND);
  return { idle: 1 - walk, walk: walk - trot, trot: trot - canter, canter: canter - gallop, gallop };
}

/** the gait with the largest share */
export function gaitOf(speed: number): Gait {
  const w = gaitWeights(speed);
  let best: Gait = 'idle';
  for (const g of GAITS) if (w[g] > w[best]) best = g;
  return best;
}

/** strides per second at a speed (0 when standing) */
export function strideHz(speed: number): number {
  return speed < 0.05 ? 0 : 0.45 + 0.5 * Math.sqrt(speed);
}

interface GaitDef { off: [number, number, number, number]; duty: number; hip: number; knee: number; hoof: number }
/** legs in LEGS order: FL, FR, BL, BR */
export const GAIT_DEFS: Readonly<Record<Moving, GaitDef>> = {
  walk: { off: [0.25, 0.75, 0, 0.5], duty: 0.62, hip: 0.3, knee: 0.9, hoof: 0.35 },
  trot: { off: [0, 0.5, 0.5, 0], duty: 0.45, hip: 0.42, knee: 1.2, hoof: 0.55 },
  canter: { off: [0.3, 0.6, 0, 0.3], duty: 0.38, hip: 0.55, knee: 1.35, hoof: 0.75 },
  gallop: { off: [0.38, 0.5, 0, 0.1], duty: 0.3, hip: 0.7, knee: 1.55, hoof: 1 },
};
const MOVING: readonly Moving[] = ['walk', 'trot', 'canter', 'gallop'];

/** one leg's hip swing (+ = hoof forward) and lift (0..1, the swing's height) at leg phase q */
export function legSwing(q: number, d: GaitDef): { hip: number; lift: number } {
  if (q < d.duty) return { hip: d.hip * (1 - (2 * q) / d.duty), lift: 0 };
  const u = (q - d.duty) / (1 - d.duty);
  return { hip: -d.hip + 2 * d.hip * smooth(0, 1, u), lift: Math.sin(Math.PI * u) };
}

// the pivots of the event tilts, in model space (m)
const HIND_HOOF_Z = 0.66, FRONT_HOOF_Z = -0.5, SIDE_X = 0.27;
const EVENT_MS: Record<HorseEvent, number> = { appear: 1500, mount: 400, dismount: 800, rear: 700, stumble: 450, fall: 2500 };
/** the coarse model beyond this (m), the fine one again within COARSE_IN_M */
export const COARSE_OUT_M = 37, COARSE_IN_M = 33;

const LEG_BONES = [['legFL', 'legFLlo'], ['legFR', 'legFRlo'], ['legBL', 'legBLlo'], ['legBR', 'legBRlo']] as const;

const _m = new THREE.Matrix4(), _r = new THREE.Matrix4(), _t = new THREE.Matrix4(), _s = new THREE.Vector3(), _e = new THREE.Euler();

export class HorseRig {
  readonly root = new THREE.Group();
  readonly mesh: THREE.SkinnedMesh;
  readonly shadow: THREE.Mesh;
  /** the rider's hips in model space at rest (the shown saddle's seat) */
  seatRest: V3;
  /** called on each hoof strike (strength 0..1 by gait) */
  onHoof?: (strength: number, gait: string) => void;

  private readonly skel: RigSkeleton;
  private readonly mat: THREE.MeshLambertMaterial;
  private readonly rest = new Map<string, THREE.Vector3>();
  private look: HorseLook;
  private shownKey: string;
  private wantKey: string;
  private coarse = false;
  private hz = Infinity;
  private lastPose = -Infinity;
  private lastT: number | null = null;
  /** the gait cycle (cycles, not wrapped) */
  phase = 0;
  private roll = 0;
  private pitch = 0;
  private air = 0;
  private airSince = 0;
  private landAt = -Infinity;
  private wasGround = true;
  private ev: { kind: HorseEvent; t0: number; dur: number } | null = null;
  private mountAt = -Infinity;
  private finished = false;
  private userOpacity = 1;
  private fade = 1;
  private shownOpacity = -1;

  constructor(look: HorseLook) {
    this.look = normLook(look);
    this.wantKey = horseLookKey(this.look);
    const shown = requestHorseModel(this.look) ? this.look : starterLook(this.look.team);
    this.shownKey = horseLookKey(shown);
    const m = horseModel(shown, false);
    this.seatRest = [...m.seat];
    this.skel = makeSkeleton(HORSE_BONES);
    for (const d of HORSE_BONES) this.rest.set(d.name, this.skel.bones[d.name].position.clone());
    this.mat = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.mesh = new THREE.SkinnedMesh(m.geometry, this.mat);
    this.mesh.name = 'horse';
    this.mesh.frustumCulled = false; // a fallen or rearing horse leaves its rest bounds
    this.mesh.add(this.skel.root);
    this.mesh.bind(this.skel.skeleton, new THREE.Matrix4());
    this.root.add(this.mesh);
    this.shadow = new THREE.Mesh(
      new THREE.CircleGeometry(0.5, 16).rotateX(-Math.PI / 2).scale(0.8, 1, 1.9),
      new THREE.MeshBasicMaterial({ color: '#1d2433', transparent: true, opacity: 0.32, depthWrite: false }),
    );
    this.shadow.position.y = 0.02;
    this.shadow.renderOrder = 2;
    this.root.add(this.shadow);
  }

  get coarseShown(): boolean {
    return this.coarse;
  }

  /** the look on screen (horseLookKey): the asked-for one once built, the team's starter until then */
  get shownLook(): string {
    return this.shownKey;
  }

  private model(): HorseModel {
    const shown = this.shownKey === this.wantKey ? this.look : starterLook(this.look.team);
    return horseModel(shown, this.coarse);
  }

  setLook(look: HorseLook): void {
    const l = normLook(look), k = horseLookKey(l);
    if (k === this.wantKey) return;
    this.look = l;
    this.wantKey = k;
    requestHorseModel(l);
    this.pollLook(true);
  }

  private pollLook(force = false): void {
    if (!force && this.shownKey === this.wantKey) return;
    const ready = requestHorseModel(this.look);
    const key = ready ? this.wantKey : horseLookKey(starterLook(this.look.team));
    if (key === this.shownKey && !force) return;
    this.shownKey = key;
    const m = this.model();
    this.mesh.geometry = m.geometry;
    this.seatRest = [...horseModel(ready ? this.look : starterLook(this.look.team), false).seat];
  }

  /** coarse model and slower posing when far; no posing when out of view */
  setDistance(d: number, inView: boolean): void {
    this.hz = animUpdateHz(d, inView);
    const coarse = this.coarse ? d > COARSE_IN_M : d > COARSE_OUT_M;
    if (coarse !== this.coarse) {
      this.coarse = coarse;
      this.mesh.geometry = this.model().geometry;
    }
  }

  /** a one-shot: appear (the mount cast; durMs = the cast), mount, dismount, rear, stumble, fall */
  event(kind: HorseEvent, nowMs: number, durMs?: number): void {
    if (this.ev?.kind === 'fall' && kind !== 'appear') return; // a fallen horse stays down
    if (kind === 'mount') {
      this.mountAt = nowMs;
      if (this.ev?.kind === 'appear' || this.ev?.kind === 'dismount') this.ev = null;
      this.fade = 1;
      this.finished = false;
      return;
    }
    this.ev = { kind, t0: nowMs, dur: durMs ?? EVENT_MS[kind] };
    if (kind === 'appear') {
      this.finished = false;
      this.fade = 0;
    }
  }

  /** a dismount or fall has played out (the caller removes the rig) */
  done(): boolean {
    return this.finished;
  }

  setOpacity(o: number): void {
    this.userOpacity = clamp(o, 0, 1);
    this.applyOpacity();
  }

  private applyOpacity(): void {
    const o = this.userOpacity * this.fade;
    if (Math.abs(o - this.shownOpacity) < 1e-3) return;
    this.shownOpacity = o;
    const see = o < 0.999;
    if (this.mat.transparent !== see) {
      this.mat.transparent = see;
      this.mat.needsUpdate = true;
    }
    this.mat.opacity = o;
    this.mat.depthWrite = !see;
    this.mesh.visible = o > 0.01;
    (this.shadow.material as THREE.MeshBasicMaterial).opacity = 0.32 * o;
    this.shadow.visible = o > 0.01;
  }

  flash(k: number): void {
    this.mat.emissive.setRGB(FLASH_RGB[0] * k, FLASH_RGB[1] * k, FLASH_RGB[2] * k);
  }

  private bone(n: string): THREE.Bone {
    return this.skel.bones[n];
  }

  update(f: HorseFrame): void {
    const now = f.nowMs;
    this.pollLook();
    if (this.hz === 0) return;
    if (Number.isFinite(this.hz) && now - this.lastPose < 1000 / this.hz - POSE_SLACK_MS) return;
    this.lastPose = now;
    const dt = this.lastT === null ? 0 : clamp((now - this.lastT) / 1000, 0, 0.5);
    this.lastT = now;

    // ---- events: their clocks, what they do to the speed and the fade
    let speed = Math.max(0, f.speed), u = 0, kind: HorseEvent | null = null;
    let slideZ = 0;
    const ev = this.ev;
    if (ev) {
      u = clamp((now - ev.t0) / ev.dur, 0, 1);
      kind = ev.kind;
      switch (kind) {
        case 'appear': // walks in from behind as the cast runs, fading in
          slideZ = (1 - smooth(0, 1, u)) * 2.2;
          speed = Math.max(speed, 1.5 * (1 - u));
          this.fade = smooth(0, 0.5, u);
          break;
        case 'dismount': // shakes its head and walks off, fading
          slideZ = -1.1 * u;
          speed = 1.5;
          this.fade = 1 - smooth(0.35, 1, u);
          break;
        case 'fall':
          speed = 0;
          this.fade = 1 - smooth(0.6, 1, u);
          break;
        default:
          break;
      }
      if (u >= 1) {
        if (kind === 'dismount' || kind === 'fall') this.finished = true;
        else if (kind === 'appear') this.fade = 1;
        if (kind !== 'fall' && kind !== 'dismount') this.ev = null;
      }
    }
    this.applyOpacity();

    // ---- the gait cycle
    const prev = this.phase;
    this.phase += strideHz(speed) * dt;
    const w = gaitWeights(speed);
    const t = now / 1000;
    let lead: Moving | null = null;
    for (const g of MOVING) if (w[g] > 0.3 && (!lead || w[g] > w[lead])) lead = g;
    if (lead && this.onHoof && this.phase - prev < 1 && f.onGround && kind !== 'fall') {
      const d = GAIT_DEFS[lead];
      for (let i = 0; i < 4; i++) if (Math.floor(prev - d.off[i]) !== Math.floor(this.phase - d.off[i])) this.onHoof(d.hoof * Math.min(1, w[lead] + 0.3), lead);
    }

    // ---- air and landing
    const airTarget = f.onGround ? 0 : 1;
    this.air += (airTarget - this.air) * (1 - Math.exp(-dt / 0.08));
    if (!f.onGround && this.wasGround) this.airSince = now;
    if (f.onGround && !this.wasGround && now - this.airSince > 120) this.landAt = now;
    this.wasGround = f.onGround;
    const land = now - this.landAt < 400 ? Math.exp(-(now - this.landAt) / 120) * Math.sin(Math.min(1, (now - this.landAt) / 60) * Math.PI * 0.5) : 0;

    // ---- legs, body bob and pitch, neck, tail from the blended gaits
    const legHip = [0, 0, 0, 0], legLo = [0, 0, 0, 0];
    let bobY = 0, bodyPitch = 0, neck = 0, head = 0, tailSwish = 0;
    const p = this.phase;
    for (const g of MOVING) {
      const k = w[g];
      if (k <= 0) continue;
      const d = GAIT_DEFS[g];
      // short, low steps when just starting off
      const ks = g === 'walk' ? k * smooth(0, 1.2, speed) : k;
      for (let i = 0; i < 4; i++) {
        const s = legSwing(frac(p - d.off[i]), d), front = i < 2;
        legHip[i] += ks * (front ? s.hip : s.hip * 0.9);
        legLo[i] += ks * (front ? -d.knee * s.lift : 0.8 * d.knee * s.lift);
      }
      switch (g) {
        case 'walk':
          bobY += k * 0.012 * Math.cos(2 * TAU * p);
          neck += k * 0.07 * Math.sin(2 * TAU * p);
          break;
        case 'trot':
          bobY += k * -0.035 * Math.cos(2 * TAU * p);
          neck += k * 0.03 * Math.sin(2 * TAU * p);
          break;
        case 'canter':
          bobY += k * 0.05 * Math.sin(TAU * p);
          bodyPitch += k * 0.07 * Math.cos(TAU * p);
          neck += k * (0.12 * Math.sin(TAU * p + Math.PI / 2) - 0.08);
          break;
        case 'gallop':
          bobY += k * 0.06 * Math.sin(TAU * p);
          bodyPitch += k * 0.09 * Math.cos(TAU * p);
          neck += k * (0.14 * Math.sin(TAU * p + Math.PI / 2) - 0.22);
          head += k * 0.12;
          break;
      }
      tailSwish += k * 0.12 * Math.sin(TAU * p);
    }
    // standing: breathing, the head moving a little, a hind leg cocked now and then, the tail swishing
    const idle = w.idle;
    if (idle > 0) {
      bobY += idle * 0.004 * Math.sin(t * 1.6);
      neck += idle * (0.05 * Math.sin(t * 0.55) + 0.03 * Math.sin(t * 1.9));
      head += idle * 0.06 * Math.sin(t * 0.8 + 1);
      const cock = smooth(0.35, 0.45, frac(t / 9)) * (1 - smooth(0.8, 0.9, frac(t / 9)));
      legLo[3] += idle * cock * 0.55;
      legHip[3] += idle * cock * 0.08;
      tailSwish += idle * (0.2 * Math.sin(t * 1.3) * smooth(0.2, 0.6, Math.abs(Math.sin(t * 0.21))));
    }
    // airborne: legs tucked; a landing compresses the body
    if (this.air > 0.01) {
      const a = this.air;
      legHip[0] = legHip[0] * (1 - a) + 0.45 * a;
      legHip[1] = legHip[1] * (1 - a) + 0.35 * a;
      legLo[0] = legLo[0] * (1 - a) - 1.3 * a;
      legLo[1] = legLo[1] * (1 - a) - 1.2 * a;
      legHip[2] = legHip[2] * (1 - a) - 0.35 * a;
      legHip[3] = legHip[3] * (1 - a) - 0.45 * a;
      legLo[2] = legLo[2] * (1 - a) + 0.8 * a;
      legLo[3] = legLo[3] * (1 - a) + 0.9 * a;
      bodyPitch += a * clamp(f.vy * 0.04, -0.15, 0.15);
    }
    bobY -= land * 0.08;
    neck -= land * 0.12;
    // a rider landing in the saddle
    const mt = now - this.mountAt;
    if (mt >= 0 && mt < EVENT_MS.mount) {
      const e = Math.sin((Math.PI * mt) / EVENT_MS.mount);
      bobY -= 0.05 * e;
      neck += 0.1 * e;
    }

    // the tail lifts with speed
    const sf = clamp(speed / Math.max(1, f.top), 0, 1);
    const tailLift = -(0.1 + 0.55 * sf * sf);

    // ---- lean into turns, pitch to the slope (eased)
    const rollTarget = kind === 'fall' ? 0 : clamp(0.02 * speed * f.turn, -0.22, 0.22);
    const pitchTarget = clamp(f.slope, -0.35, 0.35) * (1 - this.air);
    const ease = 1 - Math.exp(-dt / 0.15);
    this.roll += (rollTarget - this.roll) * ease;
    this.pitch += (pitchTarget - this.pitch) * ease;

    // ---- event poses
    let rear = 0, stumble = 0, fallRoll = 0, shake = 0, splay = 0;
    if (kind && ev) {
      const env = Math.sin(Math.PI * u);
      switch (kind) {
        case 'rear':
          rear = Math.pow(Math.min(1, u / 0.35), 0.8) * (1 - smooth(0.6, 1, u));
          break;
        case 'stumble':
          stumble = env;
          break;
        case 'fall': {
          const c = smooth(0, 0.24, u); // 600 ms of a 2.5 s event
          fallRoll = c;
          splay = c;
          break;
        }
        case 'dismount':
          shake = Math.sin(u * 6 * Math.PI) * (1 - u);
          break;
        default:
          break;
      }
    }
    legHip[0] += rear * 0.95 - stumble * 0.25;
    legHip[1] += rear * 0.75 - stumble * 0.15;
    legLo[0] += -rear * 1.6 - stumble * 0.7;
    legLo[1] += -rear * 1.3 - stumble * 0.5;
    legHip[2] += rear * 0.35;
    legHip[3] += rear * 0.3;
    neck += rear * 0.35 - stumble * 0.4;
    for (let i = 0; i < 4; i++) {
      legHip[i] = legHip[i] * (1 - splay) + splay * (i % 2 === 0 ? 0.25 : -0.2) * (i < 2 ? 1 : -1);
      legLo[i] = legLo[i] * (1 - splay) + splay * (i < 2 ? -0.5 : 0.4);
    }

    // ---- the skeleton's root: slope and rear/stumble pitch, turn lean and fall roll, about their pivots
    const rb = this.bone('root');
    _m.identity();
    const about = (rot: THREE.Matrix4, px: number, py: number, pz: number) => {
      _t.makeTranslation(-px, -py, -pz);
      _m.premultiply(_t).premultiply(rot);
      _t.makeTranslation(px, py, pz);
      _m.premultiply(_t);
    };
    if (this.pitch !== 0) about(_r.makeRotationX(this.pitch), 0, 0, 0);
    if (this.roll !== 0) about(_r.makeRotationZ(this.roll), 0, 0, 0);
    if (rear > 0) about(_r.makeRotationX(0.62 * rear), 0, 0, HIND_HOOF_Z);
    if (stumble > 0) about(_r.makeRotationX(-0.17 * stumble), 0, 0, FRONT_HOOF_Z);
    if (fallRoll > 0) about(_r.makeRotationZ(-1.45 * fallRoll), SIDE_X, 0, 0);
    _t.makeTranslation(0, 0, slideZ);
    _m.premultiply(_t);
    _m.decompose(rb.position, rb.quaternion, _s);

    // ---- body, neck, head, tail, legs (local rotations on rest positions)
    const body = this.bone('body');
    body.position.copy(this.rest.get('body')!);
    body.position.y += bobY;
    body.quaternion.setFromEuler(_e.set(bodyPitch, 0, 0));
    this.bone('neck').quaternion.setFromEuler(_e.set(neck, shake * 0.25, 0));
    this.bone('head').quaternion.setFromEuler(_e.set(head - neck * 0.35, shake * 0.3, shake * 0.2));
    this.bone('tail').quaternion.setFromEuler(_e.set(tailLift, tailSwish, 0));
    for (let i = 0; i < 4; i++) {
      const [up, lo] = LEG_BONES[i];
      this.bone(up).quaternion.setFromEuler(_e.set(legHip[i] - bodyPitch, 0, 0));
      this.bone(lo).quaternion.setFromEuler(_e.set(legLo[i], 0, 0));
    }
    this.shadow.scale.setScalar(1 - 0.25 * this.air);
  }

  /** the rider's hips this frame, in root-local space (body bob, pitch, lean, event tilts) */
  seat(out: THREE.Matrix4): void {
    const rb = this.bone('root'), body = this.bone('body');
    rb.updateMatrix();
    body.updateMatrix();
    const at = HORSE_BONES[1].at;
    _t.makeTranslation(this.seatRest[0] - at[0], this.seatRest[1] - at[1], this.seatRest[2] - at[2]);
    out.multiplyMatrices(rb.matrix, body.matrix).multiply(_t);
  }

  dispose(): void {
    this.mat.dispose();
    (this.shadow.material as THREE.Material).dispose();
    this.shadow.geometry.dispose();
    this.skel.skeleton.dispose();
  }
}
