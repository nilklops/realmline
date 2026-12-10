// Actors drawn as voxel models (voxchars.ts): a torso part (legs, body, head,
// hat), a main arm and an off arm, each holding its items. Teams differ in the
// cloth colour and in the emblem on the chest and back (team 0: a pennant
// triangle, team 1: a swallowtail). Far actors swap to the coarse model.
//
// Local frame: the actor faces -Z. The arms hang along -Y from their shoulder
// pivots, so a positive X rotation swings them forward and up.
//
// Poses: a wind-up stance per skill geometry during Startup (so a skill can
// be read before it lands), a strike during Active, recovery, plus hitstun,
// stun, down, dead, step, crouch and a walking bob.
//
// A summoned player is drawn as its summon (voxsummons.ts) with the same
// parts: the cavalier's lance arm and the siege beast's cannon and head get
// their own strikes; four-legged bodies trot with the diagonal legs together
// (front left with back right); the war spirit floats, bobbing, with dark
// motes circling it; the unsummon action is a low, swaying stance.
import { contactShadowMaterial } from './look/sun';
import type { Look } from './visibility';
import type { ActorRig, SelfMotion } from './rigs';
import type { HitCue } from './anim/motion';
import * as THREE from 'three/webgpu';
import { type Geometry, TUNING } from './master';
import { VOX, footOffset } from './voxlook';
import { type CharModel, TEAM_COLOURS, TEAM_DARK, type V3, burnFlameGeometry, charModel } from './voxchars';
import { moteGeometry, summonModel } from './voxsummons';
import { FLASH_RGB, flashAt } from './hitfx';
import { St } from './protocol';
import { wrapAngle } from './camera';
import { easeDelay, nextGap, targetDelay } from './interpdelay';

export { TEAM_COLOURS, TEAM_DARK };

/** coarse model past VOX.charCoarseM, with this much slack (m) so an actor at the edge does not flicker */
export const COARSE_SLACK_M = 0.5;
/** a staff stays upright in the hand; a raised arm tips its head forward by this share of the arm's angle */
const STAFF_LEAN = 0.1;
/** the see-through ghost horse: its opacity and a pale glow of its own */
const GHOST_OPACITY = 0.5;
const GHOST_GLOW = '#3d7aa6';
/** per summon: walk cycle per metre (relative to a character's), leg swing (rad), body bob (m) */
const GAIT: Record<string, { stride: number; swing: number; bob: number }> = {
  cavalier: { stride: 0.8, swing: 0.6, bob: 0.07 },
  siege_beast: { stride: 0.5, swing: 0.34, bob: 0.05 },
  war_spirit: { stride: 1, swing: 0, bob: 0 },
};

let haloTex: THREE.DataTexture | null = null;
/** a soft round glow for halo sprites (made from data, no canvas); shared by every rig */
export function haloTexture(): THREE.DataTexture {
  if (haloTex) return haloTex;
  const n = 32, d = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const r = Math.hypot(x + 0.5 - n / 2, y + 0.5 - n / 2) / (n / 2);
      const a = Math.max(0, 1 - r) ** 2;
      d.set([255, 255, 255, Math.round(a * 255)], (y * n + x) * 4);
    }
  haloTex = new THREE.DataTexture(d, n, n);
  haloTex.needsUpdate = true;
  return haloTex;
}

const moteTmp = new THREE.Object3D();

/**
 * The smoothed visual-vs-sim ground gap (see footOffset), eased toward `target` over
 * VOX.footSmoothS; a move of more than 2 m (a teleport, a respawn) snaps instead of easing across the map.
 */
export function easeFootOffset(prev: number, target: number, moved: number, dt: number): number {
  if (moved > 2) return target;
  return prev + (target - prev) * (1 - Math.exp(-dt / (VOX.footSmoothS / 3)));
}

/** One sample of an interpolated actor. */
export interface ActorSample {
  x: number;
  y: number;
  z: number;
  yaw: number;
  state: number;
  flags: number;
  hp: number;
  maxHp: number;
  statusBits: number;
}

/**
 * Snapshot interpolation buffer: samples keyed by server time (ms); sample(t)
 * blends the two around t, holding the newest one past the end. drawTime gives the
 * time to sample at: the body's own delay behind the server clock, long enough for
 * the spacing its samples come at (interpdelay.ts), so a far body does not run dry.
 */
export class Interp {
  private buf: { t: number; s: ActorSample }[] = [];
  /** the body's snapshot spacing (server ms): its largest recent gap, decaying slowly (interpdelay.ts) */
  gapMs = 0;
  /** the body's own interpolation delay (ms), eased by drawTime; NaN until the first drawTime */
  delayMs = NaN;

  push(t: number, s: ActorSample): void {
    const b = this.buf;
    if (b.length && t <= b[b.length - 1].t) {
      if (t === b[b.length - 1].t) b[b.length - 1].s = s;
      return;
    }
    if (b.length) this.gapMs = nextGap(this.gapMs, t - b[b.length - 1].t);
    b.push({ t, s });
    if (b.length > 40) b.shift();
  }

  get newestTime(): number {
    return this.buf.length ? this.buf[this.buf.length - 1].t : -Infinity;
  }

  /** the newest sample (where the server last put the body), or null */
  get newest(): ActorSample | null {
    return this.buf.length ? this.buf[this.buf.length - 1].s : null;
  }

  /**
   * The server time to draw this body at, `dtMs` of wall time after the last call: serverNow minus its own delay,
   * which eases toward the delay its spacing wants (the measured one, or `expectGapMs` when that is longer: a body
   * about to be sent at the far rate).
   */
  drawTime(serverNow: number, dtMs: number, expectGapMs = 0): number {
    this.delayMs = easeDelay(this.delayMs, targetDelay(Math.max(this.gapMs, expectGapMs)), dtMs);
    return serverNow - this.delayMs;
  }

  sample(t: number): ActorSample | null {
    const b = this.buf;
    if (!b.length) return null;
    if (t <= b[0].t) return b[0].s;
    for (let i = b.length - 1; i > 0; i--) {
      const a = b[i - 1], c = b[i];
      if (t >= a.t && t <= c.t) {
        // drop samples that are no longer needed
        if (i > 2) b.splice(0, i - 2);
        const k = (t - a.t) / (c.t - a.t || 1);
        const big = Math.hypot(c.s.x - a.s.x, c.s.z - a.s.z) > TUNING.interp_teleport_m; // teleport (respawn): no sliding across the map
        if (big) return k < 1 ? a.s : c.s;
        return {
          ...(k < 0.5 ? a.s : c.s),
          x: a.s.x + (c.s.x - a.s.x) * k,
          y: a.s.y + (c.s.y - a.s.y) * k,
          z: a.s.z + (c.s.z - a.s.z) * k,
          yaw: a.s.yaw + wrapAngle(c.s.yaw - a.s.yaw) * k,
        };
      }
    }
    return b[b.length - 1].s;
  }
}

/** The action an actor is performing (from a cast message or a local press). */
export interface Action {
  /** skill id */
  skill: string;
  geometry: Geometry;
  /** start of Startup on the actor's clock (ms) */
  t0: number;
  startup: number;
  active: number;
  recovery: number;
  yaw: number;
}

/** The part-based visual of one actor; makeRig (rigs.ts) uses it for summons, infantry get a SkinRig. */
export class Rig implements ActorRig {
  readonly root = new THREE.Group();
  /** summons (and the legacy part-based body) wear no cosmetics */
  readonly cosLook = '';
  /** rotates with facing; leans for poses */
  private readonly body = new THREE.Group();
  private readonly torso = new THREE.Group();
  private readonly arm = new THREE.Group();
  private readonly offArm = new THREE.Group();
  readonly shadow: THREE.Mesh;
  /** a small fire over the head while burning (one per rig, toggled) */
  private readonly burnFlame: THREE.Mesh;
  /** the part meshes whose geometry swaps between the fine and coarse model */
  private readonly parts: { mesh: THREE.Mesh; geo: (m: CharModel) => THREE.BufferGeometry | undefined }[] = [];
  /** a staff held upright at the wrist (casters) */
  private readonly staff: THREE.Group | null = null;
  private readonly halo: THREE.Sprite | null = null;
  /** four-legged summons: each leg's hip group (front left, front right, back left, back right) */
  private readonly legs: THREE.Group[] = [];
  /** the dark motes circling a war spirit (one InstancedMesh) */
  private readonly motes: { mesh: THREE.InstancedMesh; radius: number; top: number } | null = null;
  /** materials that keep their own base opacity (see-through parts): faded with the look from that base */
  private readonly ownOpacity: { mat: THREE.Material; base: number }[] = [];
  /** the main arm's pivot (a summon's strikes move the arm; each frame starts from here) */
  private readonly armBase: V3;
  /** the shadow's half size (m) along x and z, and the body's half width for lying on its side */
  private readonly shadowSize: [number, number];
  private readonly halfWidth: number;
  private readonly hover: number;
  private far = false;
  private walk = 0;
  private lastX = 0;
  private lastZ = 0;
  private facing = 0;
  /** smoothed visual-vs-sim ground gap added to root.y (see footOffset) */
  private footOff = 0;
  private dead = false;
  private look: Look = 'normal';
  private lookMats: THREE.Material[] | null = null;
  /** the hit flash (ms, strength), the lit materials it lights with their base emissive (collected once), and whether it is lit now */
  private flashT = -Infinity;
  private flashS = 0;
  private flashMats: { mat: THREE.MeshLambertMaterial; base: THREE.Color }[] | null = null;
  private flashLit = false;

  constructor(
    readonly team: number,
    readonly style: string | undefined,
    readonly dummy: boolean,
    /** the summon this player is (then the summon's model is drawn, not the style's) */
    readonly summon: string | undefined = undefined,
  ) {
    const m = this.model(false);
    this.armBase = [...m.armPivot];
    this.hover = m.hover ?? 0;
    // per-rig materials: opacity (stealth, death) is per actor; the geometry is shared
    const lit = () => new THREE.MeshLambertMaterial({ vertexColors: true });
    const part = (name: string, geo: (m: CharModel) => THREE.BufferGeometry | undefined, mat: THREE.Material) => {
      const mesh = new THREE.Mesh(geo(m), mat);
      mesh.name = name;
      this.parts.push({ mesh, geo });
      return mesh;
    };
    this.torso.add(part('torsoMesh', (c) => c.torso, lit()));
    this.arm.position.set(...m.armPivot);
    const weapon = new THREE.Group();
    weapon.name = 'weapon';
    weapon.add(part('armMesh', (c) => c.arm, lit()));
    this.arm.add(weapon);
    this.offArm.position.set(...m.offArmPivot);
    this.offArm.add(part('offArmMesh', (c) => c.offArm, lit()));
    // see-through parts (the ghost horse) share one material of the rig, faded from its own opacity
    let ghostMat: THREE.Material | null = null;
    const ghost = () => {
      if (!ghostMat) {
        ghostMat = new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: GHOST_OPACITY, depthWrite: false, emissive: new THREE.Color(GHOST_GLOW) });
        this.ownOpacity.push({ mat: ghostMat, base: GHOST_OPACITY });
      }
      return ghostMat;
    };
    if (m.translucent) {
      const mesh = part('ghostMesh', (c) => c.translucent, ghost());
      mesh.userData.ownOpacity = true;
      this.torso.add(mesh);
    }
    (m.legs ?? []).forEach((l, i) => {
      const hip = new THREE.Group();
      hip.name = `leg${i}`;
      hip.position.set(...l.pivot);
      const mesh = part(`leg${i}Mesh`, (c) => c.legs?.[i]?.geo, l.translucent ? ghost() : lit());
      if (l.translucent) mesh.userData.ownOpacity = true;
      hip.add(mesh);
      this.torso.add(hip);
      this.legs.push(hip);
    });
    if (m.motes) {
      const mesh = new THREE.InstancedMesh(moteGeometry(), new THREE.MeshBasicMaterial({ color: '#ffffff' }), m.motes.count); // white: the instance colours are the colours
      mesh.name = 'motes';
      mesh.frustumCulled = false;
      const glint = new THREE.Color('#6a3aa0');
      for (let i = 0; i < m.motes.count; i++) if (i % 4 === 0) mesh.setColorAt(i, glint);
      else mesh.setColorAt(i, new THREE.Color(m.motes.colour));
      this.motes = { mesh, radius: m.motes.radius, top: m.height - this.hover };
      this.body.add(mesh);
    }
    if (m.staff) {
      this.staff = new THREE.Group();
      this.staff.name = 'staff';
      this.staff.position.set(...m.staff.hand);
      this.staff.rotation.order = 'ZYX'; // undoes the arm's X·Z turn (see update)
      this.staff.add(part('staffMesh', (c) => c.staff?.geo, lit()));
      weapon.add(this.staff);
    }
    if (m.glow) {
      // only staffs glow (CharModel.glow); fail loudly rather than drop a glow that has no staff
      const holder = this.staff;
      if (!holder) throw new Error(`glow without a staff: ${style}`);
      holder.add(part('glow', (c) => c.glow?.geo, new THREE.MeshBasicMaterial({ vertexColors: true })));
      this.halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: haloTexture(), color: m.glow.colour, transparent: true, opacity: 0.6, blending: THREE.AdditiveBlending, depthWrite: false }));
      this.halo.userData.ownOpacity = true; // kept transparent; faded with the look in applyOpacity
      this.halo.position.set(...m.glow.at);
      this.halo.scale.setScalar(0.75);
      holder.add(this.halo);
    }
    this.burnFlame = new THREE.Mesh(burnFlameGeometry(), new THREE.MeshBasicMaterial({ vertexColors: true }));
    this.burnFlame.name = 'burn';
    this.burnFlame.position.set(0, m.height - this.hover + 0.04, 0);
    this.burnFlame.visible = false;
    this.torso.add(this.burnFlame);
    this.torso.add(this.arm, this.offArm);
    this.body.add(this.torso);
    this.root.add(this.body);

    this.shadow = new THREE.Mesh(
      new THREE.CircleGeometry(0.5, 16).rotateX(-Math.PI / 2),
      contactShadowMaterial(),
    );
    this.shadow.renderOrder = 2;
    // a summon's shadow covers its body (the beast's is long); a character's is the plain disc
    const bb = new THREE.Box3();
    m.torso.computeBoundingBox();
    bb.copy(m.torso.boundingBox!);
    for (const l of m.legs ?? []) bb.expandByPoint(new THREE.Vector3(...l.pivot));
    this.halfWidth = Math.max(0.3, (bb.max.x - bb.min.x) / 2);
    this.shadowSize = summon ? [Math.max(0.5, this.halfWidth * 0.85), Math.max(0.5, ((bb.max.z - bb.min.z) / 2) * 0.85)] : [0.5, 0.5];
  }

  /** the model drawn: the summon's while summoned, else the style's */
  private model(coarse: boolean): CharModel {
    return this.summon ? summonModel(this.summon, this.team, coarse) : charModel(this.style, this.team, this.dummy, coarse);
  }

  /** top of the head or hat (m above the feet; a summon's includes its hover): name plates sit above it */
  get height(): number {
    return this.model(false).height;
  }

  /** whether the coarse model is shown */
  get coarse(): boolean {
    return this.far;
  }

  /**
   * Distance from the camera (m): past VOX.charCoarseM the rig shows the coarse
   * model. Only geometry swaps, so materials (look, death), the burn flame and
   * every part's pose carry over. inView is ActorRig's (animation LOD); this rig poses every frame.
   */
  setDistance(m: number, _inView = true): void {
    const coarse = this.far ? m > VOX.charCoarseM - COARSE_SLACK_M : m > VOX.charCoarseM + COARSE_SLACK_M;
    if (coarse === this.far) return;
    this.far = coarse;
    const model = this.model(coarse);
    for (const p of this.parts) {
      const g = p.geo(model);
      if (g) p.mesh.geometry = g;
    }
  }

  /**
   * Places and poses the actor. now: the actor's clock (ms) for the action;
   * ground: the sim surface height under it (measures height above ground);
   * visualGround: the drawn surface height there (feet and blob shadow rest on it).
   * The self motion (ActorRig's) is not used by this rig.
   */
  update(s: ActorSample, action: Action | null, now: number, dt: number, ground: number, moveYaw: number | null, visualGround: number, _self?: SelfMotion): void {
    this.stepFlash(now);
    const moved = Math.hypot(s.x - this.lastX, s.z - this.lastZ);
    this.footOff = easeFootOffset(this.footOff, footOffset(visualGround, ground, s.y), moved, dt);
    this.root.position.set(s.x, s.y + this.footOff, s.z);
    this.lastX = s.x;
    this.lastZ = s.z;
    const moving = moved > 0.01 && moved < 2;
    const gait = this.summon ? GAIT[this.summon] : undefined;
    if (moving) this.walk += moved * 3.2 * (gait?.stride ?? 1);

    // facing: the cast direction while acting, else the walking direction, else the body yaw
    let phase = -1, p = 0;
    if (action) {
      const e = now - action.t0;
      if (e >= 0 && e < action.startup) {
        phase = 0;
        p = e / action.startup;
      } else if (e >= action.startup && e < action.startup + action.active) {
        phase = 1;
        p = (e - action.startup) / Math.max(1, action.active);
      } else if (e >= action.startup + action.active && e < action.startup + action.active + action.recovery) {
        phase = 2;
        p = (e - action.startup - action.active) / Math.max(1, action.recovery);
      }
    }
    const want = phase >= 0 && action ? action.yaw : moveYaw ?? s.yaw;
    this.facing += wrapAngle(want - this.facing) * Math.min(1, dt * 14);
    this.body.rotation.set(0, this.facing, 0);

    // reset pose
    const t = this.torso, arm = this.arm;
    t.position.set(0, 0, 0);
    t.rotation.set(0, 0, 0);
    t.scale.set(1, 1, 1);
    arm.position.set(...this.armBase);
    arm.rotation.set(0.25, 0, 0.12);
    this.offArm.rotation.set(0.15, 0, -0.1);
    if (this.summon === 'siege_beast') {
      arm.rotation.set(0.06, 0, 0); // the cannon, a little raised
      this.offArm.rotation.set(0, 0, 0); // the head
    } else if (this.summon === 'cavalier') arm.rotation.z = 0.03; // the lance level along the horse
    const st = s.state;
    // lean and tilt poses are gentler on a big body
    const lean = this.summon ? 0.4 : 1;
    const bob = moving ? Math.abs(Math.sin(this.walk)) * (gait ? gait.bob : 0.06) : 0;
    t.position.y = bob;
    if (moving && phase < 0 && (!this.summon || this.summon === 'war_spirit')) arm.rotation.x = 0.25 + Math.sin(this.walk) * (this.summon ? 0.12 : 0.35);
    // legs: the diagonal pairs swing together (front left with back right), easing to a stand
    const swing = moving && gait ? Math.sin(this.walk) * gait.swing : 0;
    this.legs.forEach((l, i) => {
      const want = i === 0 || i === 3 ? swing : -swing;
      l.rotation.x = moving ? want : l.rotation.x * Math.max(0, 1 - dt * 10);
    });
    if (this.summon === 'siege_beast' && moving) t.rotation.z = Math.sin(this.walk) * 0.025; // a heavy sway
    // a floating body bobs slowly where it hovers
    this.body.position.y = this.hover ? this.hover + Math.sin(now / 650) * 0.07 : 0;

    if (s.flags & 1 && !this.summon) t.scale.set(1, 0.68, 1); // crouch
    if (st === St.Step || s.flags & 4) t.rotation.z = 0.25 * lean;
    if (st === St.Hitstun) t.rotation.x = 0.28 * lean;
    if (st === St.Stun) {
      t.rotation.x = 0.15 * lean;
      t.rotation.z = Math.sin(now / 90) * 0.12 * lean;
    }
    if (st === St.Down || st === St.Dead) {
      if (this.summon === 'war_spirit') {
        // the robe crumples where it floated
        t.scale.set(1.15, 0.35, 1.15);
        this.body.position.y = 0;
      } else if (this.summon) {
        // on its side
        t.rotation.z = 1.25;
        t.position.y = this.halfWidth * Math.sin(1.25) * 0.85;
      } else {
        t.rotation.x = Math.PI / 2 - 0.08;
        t.position.y = 0.32;
        t.position.z = 0.7;
      }
    }
    if (st === St.Unsummon) {
      // unsummoning: low, swaying, the body giving way
      t.scale.y *= 0.84;
      t.rotation.x = 0.06;
      t.rotation.z = Math.sin(now / 110) * 0.07;
      if (this.hover) this.body.position.y = this.hover * 0.4;
    }
    const dead = st === St.Dead;
    if (dead !== this.dead) {
      this.dead = dead;
      this.applyOpacity();
    }

    if (phase >= 0 && action && st !== St.Down && st !== St.Dead && st !== St.Stun && st !== St.Unsummon) {
      if (this.summon === 'cavalier' || this.summon === 'siege_beast') this.poseSummon(action.geometry, phase, p);
      else this.poseAction(action.geometry, phase, p);
      if (phase === 0 && !this.summon) this.poseStyle(p);
    }
    if (this.motes) this.updateMotes(now);
    if (this.staff) {
      // the wrist keeps the staff upright (leaning a little with the arm): a raised arm lifts it, head first.
      // The staff turns in order ZYX by (-x, 0, -z) to undo the arm's XYZ turn (x, 0, z): this holds only
      // while the arm keeps Euler order XYZ and no Y turn. Every pose above sets y = 0; actors.test.ts
      // ('the staff stays upright on the torso in every pose') fails if a new pose breaks that.
      const a = this.arm.rotation;
      this.staff.rotation.set(-a.x * (1 + STAFF_LEAN), 0, -a.z);
    }
    if (this.halo) this.halo.scale.setScalar(0.75 + Math.sin(now / 90) * 0.05);

    this.shadow.position.set(s.x, visualGround + 0.04, s.z);
    this.shadow.rotation.y = this.facing;
    const air = Math.max(0, s.y - ground);
    const k = Math.max(0.4, 1 - air * 0.12);
    this.shadow.scale.set((k * this.shadowSize[0]) / 0.5, 1, (k * this.shadowSize[1]) / 0.5);
  }

  /** the war spirit's motes: each on its own orbit round the body, rising and sinking */
  private updateMotes(now: number): void {
    const M = this.motes!;
    const n = M.mesh.count, t = now / 1000;
    const o = moteTmp;
    for (let i = 0; i < n; i++) {
      const a = i * 2.39996 + t * (0.6 + (i % 5) * 0.12) * (i % 2 ? 1 : -1);
      const r = M.radius * (0.7 + 0.3 * ((i * 7) % 11) / 10);
      const y = 0.15 + M.top * (((i * 0.618) % 1) * 0.9) + Math.sin(t * 1.3 + i) * 0.18;
      o.position.set(Math.cos(a) * r, y, Math.sin(a) * r);
      o.rotation.set(t + i, t * 0.7 + i, 0);
      o.scale.setScalar(0.8 + 0.5 * Math.abs(Math.sin(t * 2 + i * 1.7)));
      o.updateMatrix();
      M.mesh.setMatrixAt(i, o.matrix);
    }
    M.mesh.instanceMatrix.needsUpdate = true;
  }

  /** tips the body up at the front by `a` (rad), turning about the back feet so they stay on the ground */
  private rear(a: number): void {
    const back = this.legs[2]?.position.z ?? 0.6;
    this.torso.rotation.x += a;
    this.torso.position.y += Math.sin(a) * back;
  }

  /**
   * The cavalier's lance and the siege beast's cannon, head and legs: stance (phase 0, p = progress),
   * strike (1), recovery (2). The war spirit uses the character poses (poseAction).
   */
  private poseSummon(g: Geometry, phase: number, p: number): void {
    const arm = this.arm, t = this.torso, z0 = this.armBase[2];
    const ease = (x: number) => 1 - (1 - x) * (1 - x);
    const k = phase === 0 ? ease(Math.min(1, p * 1.6)) : phase === 1 ? 1 : 1 - p;
    const front = (a: number) => {
      if (this.legs[0]) this.legs[0].rotation.x = a;
      if (this.legs[1]) this.legs[1].rotation.x = a * 0.8;
    };
    if (this.summon === 'cavalier') {
      switch (g) {
        case 'cone': // a jab: the lance drawn back, then a short stab
          if (phase === 0) {
            arm.rotation.x = 0.25 - 0.3 * k;
            arm.position.z = z0 + 0.3 * k;
            t.rotation.y = -0.15 * k;
          } else arm.position.z = z0 - 0.45 * k;
          break;
        case 'line': // the charge: the lance couched, leaning in, then the thrust
          this.rear(-0.06 * k);
          arm.position.z = phase === 0 ? z0 + 0.35 * k : z0 - 0.75 * k;
          break;
        default: // the horse rears, the lance raised
          this.rear(0.3 * k);
          front(1.1 * k);
          arm.rotation.x = 0.25 + 1.3 * k;
      }
      return;
    }
    switch (g) {
      case 'circle': // the stomp: rearing up, then the front feet slammed down
        if (phase === 0) {
          this.rear(0.2 * k);
          front(0.7 * k);
          this.offArm.rotation.x = 0.25 * k;
        } else {
          this.rear(-0.04 * k);
          this.offArm.rotation.x = -0.2 * k;
        }
        break;
      case 'arc': // the cannon: raised, braced; then the recoil
        arm.rotation.x = 0.06 + 0.45 * k;
        this.rear(-0.03 * k);
        if (phase >= 1) arm.position.z = z0 + 0.3 * k;
        break;
      default: // anything else: the head lowered to butt
        this.offArm.rotation.x = -0.3 * k;
        this.rear(-0.04 * k);
    }
  }

  /**
   * Stealth look, applied after update() each frame. t: time in ms (drives the shimmer).
   * hidden hides the rig; enemyShimmer is faint with a wavering distortion and no shadow.
   */
  setLook(look: Look, t: number): void {
    if (look === 'hidden') {
      this.root.visible = this.shadow.visible = false;
      this.look = look;
      return;
    }
    if (look === 'enemyShimmer') {
      this.shadow.visible = false;
      this.torso.scale.x *= 1 + Math.sin(t / 70) * 0.07;
      this.torso.position.x += Math.sin(t / 110 + 1.3) * 0.06;
    }
    this.shadow.visible = look !== 'enemyShimmer';
    if (look === this.look) return;
    this.look = look;
    this.applyOpacity();
  }

  /** shows the small fire of a burning actor; t: time in ms (flicker) */
  setBurning(on: boolean, t: number): void {
    this.burnFlame.visible = on;
    if (on) this.burnFlame.scale.set(1, 0.8 + 0.3 * Math.abs(Math.sin(t / 80)), 1);
  }

  /** one place for material opacity: the look (stealth) combined with the dead state */
  private applyOpacity(): void {
    if (!this.lookMats) {
      const set = new Set<THREE.Material>();
      this.root.traverse((o) => {
        const m = (o as THREE.Mesh).material;
        if (m && !o.userData.ownOpacity) for (const x of Array.isArray(m) ? m : [m]) set.add(x);
      });
      this.lookMats = [...set];
    }
    const op = this.look === 'enemyShimmer' ? 0.25 : this.look === 'allyStealth' ? 0.45 : 1;
    const o = this.dead ? Math.min(op, 0.45) : op;
    for (const m of this.lookMats) {
      m.transparent = o < 1;
      m.opacity = o;
      m.needsUpdate = true;
    }
    for (const { mat, base } of this.ownOpacity) mat.opacity = base * o;
    if (this.halo) this.halo.material.opacity = 0.6 * o;
  }

  /** style-specific wind-up on top of the geometry stance: casters hold the staff up, the infiltrator sinks low */
  private poseStyle(p: number): void {
    const k = 1 - (1 - Math.min(1, p * 1.6)) ** 2;
    if (this.style === 'pyromancer' || this.style === 'stormcaller' || this.style === 'mender') {
      this.arm.rotation.x = 2.75 * k + this.arm.rotation.x * (1 - k);
      this.arm.rotation.z = 0.1;
      this.torso.rotation.x -= 0.1 * k;
    } else if (this.style === 'infiltrator') {
      this.torso.scale.y *= 1 - 0.18 * k;
      this.torso.rotation.x += 0.3 * k;
      this.arm.rotation.x += 0.3 * k;
    }
  }

  /** stance (phase 0, p = progress), strike (1), recovery (2) */
  private poseAction(g: Geometry, phase: number, p: number): void {
    const t = this.torso, arm = this.arm, off = this.offArm;
    const ease = (x: number) => 1 - (1 - x) * (1 - x);
    const k = phase === 0 ? ease(Math.min(1, p * 1.6)) : phase === 1 ? 1 : 1 - p;
    switch (g) {
      case 'cone':
        // weapon drawn back over the shoulder, torso turned; then a forward-down cut
        if (phase === 0) {
          arm.rotation.set(0.25 - 2.75 * k, 0, 0.12 + 0.5 * k);
          t.rotation.y = -0.45 * k;
          t.rotation.x = -0.08 * k;
        } else {
          arm.rotation.set(1.5 * k, 0, 0.12);
          t.rotation.y = 0.35 * k;
          t.rotation.x = 0.18 * k;
        }
        break;
      case 'circle':
        // weapon held out level to the side, body coiled the other way; then a full spin
        if (phase === 0) {
          arm.rotation.set(0.1, 0, 1.6 * k);
          t.rotation.y = 0.9 * k;
          t.scale.y *= 1 - 0.1 * k;
        } else {
          arm.rotation.set(0.1, 0, 1.6);
          t.rotation.y = 0.9 - (phase === 1 ? p : 1) * Math.PI * 2 * (phase === 1 ? 0.6 : 1) * (phase === 2 ? 1 - p : 1);
        }
        break;
      case 'line':
      case 'projectile':
        // weapon levelled at the target, leaning back to brace
        arm.rotation.set((Math.PI / 2) * k, 0, 0.05);
        off.rotation.set((Math.PI / 2) * k * 0.9, 0, 0.35 * k);
        t.rotation.x = phase === 1 ? 0.08 : -0.1 * k;
        break;
      case 'ground':
      case 'arc':
        // weapon raised high overhead
        arm.rotation.set(2.7 * k, 0, 0.05);
        off.rotation.set(2.4 * k, 0, 0.2);
        t.rotation.x = -0.12 * k;
        break;
      case 'dash':
        // low crouch, leaning forward, weapon forward
        t.scale.y *= 1 - 0.2 * k;
        t.rotation.x = 0.45 * k;
        arm.rotation.set(1.2 * k, 0, 0.1);
        break;
      case 'self':
        // weapon raised upright in front of the face
        arm.rotation.set(2.3 * k, 0, -0.35 * k);
        off.rotation.set(1.2 * k, 0, 0.4 * k);
        t.scale.y *= 1 + 0.04 * k;
        break;
    }
  }

  // ActorRig's animation hooks: a summon has no skeleton or clips, so they do nothing here.
  queueHit(_h: HitCue): void {}
  setFallFrom(_x: number, _z: number): void {}
  setDashTarget(_x: number, _y: number, _z: number): void {}
  /** a hit flash (spec 6.11): every lit material of the summon, on top of its own emissive (the ghost glow) */
  flash(at: number, strength: number): void {
    this.flashT = at;
    this.flashS = strength;
    if (this.flashMats) return;
    const mats = new Set<THREE.MeshLambertMaterial>();
    this.root.traverse((o) => {
      const m = (o as THREE.Mesh).material;
      for (const x of Array.isArray(m) ? m : m ? [m] : []) if (x instanceof THREE.MeshLambertMaterial) mats.add(x);
    });
    this.flashMats = [...mats].map((mat) => ({ mat, base: mat.emissive.clone() }));
  }

  private stepFlash(now: number): void {
    if (!this.flashMats) return;
    const k = flashAt(now - this.flashT, this.flashS);
    if (k === 0 && !this.flashLit) return;
    this.flashLit = k > 0;
    for (const { mat, base } of this.flashMats) {
      mat.emissive.setRGB(Math.min(1, base.r + FLASH_RGB[0] * k), Math.min(1, base.g + FLASH_RGB[1] * k), Math.min(1, base.b + FLASH_RGB[2] * k));
    }
  }
  addHitStop(_at: number, _ms: number): void {}
  setFrozen(_on: boolean): void {}
  /** no weapon trail points */
  weaponPoints(_out: THREE.Vector3[]): number {
    return 0;
  }
  /** no clips: never a skill playback */
  skillPlayback(): null {
    return null;
  }

  /**
   * Frees the rig's own GPU resources once: every material and the shadow.
   * The model geometry (charModel), the burn flame and the halo texture are
   * shared by all rigs and stay cached.
   */
  dispose(): void {
    const mats = new Set<THREE.Material>();
    const collect = (o: THREE.Object3D) => {
      const m = o as THREE.Mesh;
      if (m.material) for (const x of Array.isArray(m.material) ? m.material : [m.material]) mats.add(x);
    };
    this.root.traverse(collect);
    collect(this.shadow);
    this.shadow.geometry.dispose();
    this.motes?.mesh.dispose(); // its instance buffers; the mote geometry is shared
    for (const m of mats) m.dispose();
  }
}
