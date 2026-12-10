// SkinRig (spec 6.4): an infantry body or the training dummy as one skinned voxel mesh. The graph is
// root (feet: the sim position plus the foot offset) > body (facing) > motion (visual offsets such as
// dash arcs, never root) > mesh (THREE.SkinnedMesh) > the skeleton's root bone. The AnimDriver plans
// which clips play at which clip time and weight from the inputs alone; each applied frame sets every
// action's time and weight and calls mixer.update(0), so the mixer never accumulates time (spec 6.5),
// and a rig that skipped frames (hidden, culled, LOD-throttled) shows the right pose on its next one.
import { contactShadowMaterial } from '../look/sun';
import { charMaterial } from '../look/chars';
import * as THREE from 'three/webgpu';
import { type Action, type ActorSample, COARSE_SLACK_M, easeFootOffset, haloTexture } from '../actors';
import { ANIM, TUNING, type VisualDash, skill, walkSpeedMps } from '../master';
import { SPRINT_LEAN_RAD, sprintEase, sprintWant } from './sprint';
import { St } from '../protocol';
import type { ActorRig, SelfMotion, SkillPlayback } from '../rigs';
import { FLASH_RGB, flashAt } from '../hitfx';
import { burnFlameGeometry } from '../voxchars';
import { VOX, footOffset } from '../voxlook';
import { type V3, wrapAngle } from '../camera';
import type { Look } from '../visibility';
import { type BoneName, type DummyBoneName, type Grip, INFANTRY_BONES, weaponFrames } from './bones';
import { AnimDriver, type AnimInput, type LayerPlan } from './driver';
import { POSE_SLACK_MS, animUpdateHz } from './lod';
import { clipEntry } from './library';
import { pickaxeGeometry, pickaxeShape } from './pickaxe';
import { GATHER_CLIP, GATHER_TOOL } from './gatherkinds';
import { TOOL_IDS, type ToolId, toolGeometry, toolShape } from './tools';
import { DASH_RETARGET_M, DashArc, DashFollow, dashRange, dashWindow } from './dash';
import type { HitCue } from './motion';
import { type RigSkeleton, type SkinModel, makeSkeleton, skinModel } from './skin';
import { clipForSkill } from './skillclips';
import { effectiveActive } from './timing';
import type { CrowdBody } from './crowd';

const updateWorld = THREE.Object3D.prototype.updateMatrixWorld;
const meshW = new THREE.Matrix4();

/**
 * out[oo..] = a[ao..] × b[bo..] for affine 4×4 matrices (column-major, last row 0 0 0 1): what a bone chain is
 * made of, at a third of the general product's cost. out may not overlap a or b.
 */
export function mulAffine(a: ArrayLike<number>, ao: number, b: ArrayLike<number>, bo: number, out: Float32Array | number[], oo: number): void {
  const a0 = a[ao], a1 = a[ao + 1], a2 = a[ao + 2], a4 = a[ao + 4], a5 = a[ao + 5], a6 = a[ao + 6], a8 = a[ao + 8], a9 = a[ao + 9], a10 = a[ao + 10];
  for (let c = 0; c < 4; c++) {
    const x = b[bo + c * 4], y = b[bo + c * 4 + 1], z = b[bo + c * 4 + 2];
    out[oo + c * 4] = a0 * x + a4 * y + a8 * z;
    out[oo + c * 4 + 1] = a1 * x + a5 * y + a9 * z;
    out[oo + c * 4 + 2] = a2 * x + a6 * y + a10 * z;
    out[oo + c * 4 + 3] = 0;
  }
  out[oo + 12] += a[ao + 12];
  out[oo + 13] += a[ao + 13];
  out[oo + 14] += a[ao + 14];
  out[oo + 15] = 1;
}

/** the head bone's rest height above the feet (m) */
const REST_HEAD_Y = INFANTRY_BONES.find((b) => b.name === 'head')!.at[1];

/** M14: the hips bone's rest height above the feet (m): a seated rider's hips go on the saddle */
const REST_HIPS_Y = INFANTRY_BONES.find((b) => b.name === 'hips')!.at[1];
/** M14: getting on or off the saddle takes this long (s) */
const SEAT_BLEND_S = 0.35;
/** M14: the seated leg pose (bone-local rotations over the rest pose): thighs forward and astride, shins down, feet level */
const SEATED: Readonly<Record<string, THREE.Quaternion>> = (() => {
  const q = (x: number, y: number, z: number) => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, 'XYZ'));
  return {
    hips: q(0, 0, 0),
    thighR: q(1.3, 0, 0.32), thighL: q(1.3, 0, -0.32),
    shinR: q(-1.45, 0, 0), shinL: q(-1.45, 0, 0),
    footR: q(0.2, 0, 0), footL: q(0.2, 0, 0),
  };
})();

/** a dead body fades only once the death fall has played this long (ms) */
const DEAD_FADE_MS = 700;
const DEAD_OPACITY = 0.45;
/** how far the own body fades with the camera right at it (setNearFade) */
const NEAR_FADE_MAX = 0.85;
/** the halo sprite's own opacity at full look */
const HALO_OPACITY = 0.6;

export class SkinRig implements ActorRig, CrowdBody {
  readonly root = new THREE.Group();
  /** facing */
  readonly body = new THREE.Group();
  /** visual offset (dash arc), never root */
  readonly motion = new THREE.Group();
  readonly mesh: THREE.SkinnedMesh;
  readonly shadow: THREE.Mesh;
  /** the materials the look (stealth) and death fade: the body, the burn flame and the glow (casters) */
  readonly lookMats: readonly THREE.Material[];
  readonly summon: string | undefined = undefined;
  private h = 0;

  private readonly grip: Grip | 'dummy';
  private readonly skel: RigSkeleton;
  private readonly mixer: THREE.AnimationMixer;
  private readonly actions = new Map<string, THREE.AnimationAction>();
  private readonly applied = new Set<THREE.AnimationAction>();
  private readonly driver: AnimDriver;
  private readonly input: AnimInput;
  private readonly burn: THREE.Mesh;
  private readonly glow: THREE.Mesh | null = null;
  private readonly halo: THREE.Sprite | null = null;
  private far = false;
  /** drawn at all (setDrawn) and drawn by a crowd batch instead of the rig's own meshes (setBatched) */
  private drawn = true;
  private batched = false;
  /** the hit flash's strength of the last update (the batch's per-instance flash) */
  private flashNow = 0;
  private readonly haloColour = new THREE.Color();
  /** each bone's matrix in the mesh's space (the chain of local matrices from the root bone), as of the last pose the batch read */
  private readonly chain: Float32Array;
  private readonly boneParent: Int8Array;
  private readonly boneIndex: Readonly<Record<string, number>>;
  /** a bone moved since the batch last read the pose (apply, the seat, the stow) */
  private poseDirty = true;
  private readonly glowWorld = new THREE.Matrix4();
  /** 0..1: the sprint look shown (anim/sprint.ts): the lean, and the scene's dust puffs */
  sprintK = 0;
  /** CrowdBody: the batch's row for this body */
  crowdRow = -1;
  private readonly glowOut: { geo: THREE.BufferGeometry; world: THREE.Matrix4; at: [number, number, number]; colour: THREE.Color; scale: number; solid: boolean } | null = null;
  /** the distance and view state of the last setDistance (T11a: 0 and in view until then) */
  private dist = 0;
  private inView = true;
  private lastApply = -Infinity;
  /** set while hidden (and before the first update): the next shown update starts the planner clean */
  private stale = true;
  private frozen = false;
  private lastX = 0;
  private lastZ = 0;
  private footOff = 0;
  private facing = 0;
  private look: Look = 'normal';
  private deadSince: number | null = null;
  private faded = false;
  /** the own body seen from a camera pulled in close (0 = no fade, 1 = faintest): scene.ts setNearFade */
  private nearFade = 0;
  // dash arc (spec 6.9): keyed by the action's t0; begun once per t0
  private readonly arc = new DashArc();
  private arcT0: number | null = null;
  private arcBegun = false;
  private arcVd: VisualDash | null = null;
  private readonly arcWin: [number, number] = [0, 0];
  /** the skill time e of the last update the arc's skill clip was live */
  private arcLiveE = 0;
  private arcLost = false;
  private readonly arcRoot: V3 = [0, 0, 0];
  private readonly arcOff: V3 = [0, 0, 0];
  /** own body only (Task 33): no step back along the dash, no forward warp */
  private readonly follow = new DashFollow();
  /** the action t0 the arc follows: arcT0, or (own body) the t0 of a cast that re-based it */
  private arcKey: number | null = null;
  private arcSkill = '';
  private readonly arcWant: V3 = [0, 0, 0];
  private prevState: number = St.Idle;
  private lastNow = 0;
  /** the look opacity applyOpacity last set */
  private opacity = 1;
  // M14 riding: the seat (horse-root space), the heading, the blend 0..1 on the saddle, the last setSeat time,
  // the position the planner is told while seated (it plans a standing body: no run cycle on horseback)
  private readonly seatMat = new THREE.Matrix4();
  private seatYaw = 0;
  private seatW = 0;
  private seatT = -Infinity;
  private seated = false;
  private readonly seatAt: [number, number] = [0, 0];
  private readonly tmpM = new THREE.Matrix4();
  private readonly tmpP = new THREE.Vector3();
  private readonly tmpQ = new THREE.Quaternion();
  private readonly tmpS = new THREE.Vector3();
  private readonly yawQ = new THREE.Quaternion();
  private static readonly UP = new THREE.Vector3(0, 1, 0);
  private static readonly ONE = new THREE.Quaternion();
  /** the skill clip sample of the last update, reused (valid while hasPlayback) */
  private readonly playback: SkillPlayback = { skill: '', clip: '', time: 0, markers: undefined, opacity: 1 };
  private hasPlayback = false;
  /** the hit flash (rig clock ms, strength) and whether the emissive is lit now */
  private flashT = -Infinity;
  private flashS = 0;
  private flashLit = false;
  // mining (Task 39): the live node in range (the scene's nodeHere), the pickaxe on the right hand, the strikes taken
  private mineNode: { x: number; y: number; z: number } | null = null;
  private readonly pick: THREE.Group | null = null;
  private pickShown = false;
  /** P2: the gathering tools (one rigid mesh each on the right hand, hidden until a gather clip holds it) */
  private readonly tools = new Map<ToolId, THREE.Group>();
  private toolShown: ToolId | null = null;
  /** P2: the gather kind this body works (GATHER_CLIP) and the point it faces (a node, the water), or null */
  private gatherKind: string | null = null;
  private gatherAim: { x: number; y: number; z: number } | null = null;
  /** the held items scaled to 0 (the pickaxe shows, or an emote: the hands are empty) */
  private stowed = false;
  /** W1 (town): keep the held items stowed (the bath yard: the weapon is put away) */
  holdStow = false;
  /** W1 (town): the drawn body sits here (a seat): root and facing ease to it; the planner keeps the sim body */
  private perch: { x: number; y: number; z: number; yaw: number } | null = null;
  private perchW = 0;
  private readonly perchFrom = { x: 0, y: 0, z: 0 };
  /** Task 11, town: the emote id the body shows (null: none) */
  private emote: string | null = null;
  /** Task 11, town: our own emote presses (a change replays the same emote); remotes: 0 */
  private emotePress = 0;
  private readonly headV = new THREE.Vector3();
  private strikesSeen = 0;

  constructor(
    readonly team: number,
    readonly style: string | undefined,
    readonly dummy: boolean,
    /** the team the model is painted for (a PvE mob: its palette's visual team, voxchars MOB_TEAM0); default team */
    readonly paintTeam: number = team,
  ) {
    const m = this.model(false);
    this.grip = m.grip ?? 'dummy';
    this.h = m.height;
    this.skel = makeSkeleton(m.bones);
    {
      const bones = this.skel.skeleton.bones, idx: Record<string, number> = {};
      bones.forEach((b, i) => (idx[b.name] = i));
      this.boneIndex = idx;
      this.chain = new Float32Array(bones.length * 16);
      this.boneParent = Int8Array.from(bones, (b) => ((b.parent as THREE.Bone | null)?.isBone ? idx[b.parent!.name] : -1));
      // three mirrors every quaternion write into the object's Euler rotation; nothing reads a bone's Euler, and the
      // mixer writes 25 quaternions per posed body per frame
      for (const b of bones) b.quaternion._onChange(() => {});
    }
    // per-rig materials: opacity (stealth, death) and the hit flash are per actor; the geometry is shared
    const skin = charMaterial(paintTeam);
    this.mesh = new THREE.SkinnedMesh(m.geometry, skin);
    this.mesh.name = 'skin';
    this.mesh.frustumCulled = false; // rest-pose bounds would drop a fallen body or a dash arc (inCullSphere instead)
    this.mesh.add(this.skel.root);
    this.mesh.bind(this.skel.skeleton, new THREE.Matrix4());
    this.motion.add(this.mesh);
    this.body.rotation.order = 'YXZ'; // facing, then the sprint lean about the body's own x
    this.body.add(this.motion);
    this.root.add(this.body);
    // three updates every object's world matrix each frame, shown or not. A rig that is not drawn skips its whole
    // tree (bones and held items), and one a crowd batch draws is updated by the batch (writeBones), once.
    this.root.updateMatrixWorld = (force?: boolean) => {
      if (this.drawn && !this.batched) updateWorld.call(this.root, force);
    };

    this.burn = new THREE.Mesh(burnFlameGeometry(), new THREE.MeshBasicMaterial({ vertexColors: true }));
    this.burn.name = 'burn';
    this.burn.position.set(...m.burnAt);
    this.burn.visible = false;
    this.bone('head').add(this.burn);
    const mats: THREE.Material[] = [skin, this.burn.material as THREE.Material];

    if (m.glow) {
      const hand = this.bone('weaponR');
      this.glow = new THREE.Mesh(m.glow.geo, new THREE.MeshBasicMaterial({ vertexColors: true }));
      this.glow.name = 'glow';
      hand.add(this.glow);
      mats.push(this.glow.material as THREE.Material);
      this.halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: haloTexture(), color: m.glow.colour, transparent: true, opacity: HALO_OPACITY, blending: THREE.AdditiveBlending, depthWrite: false }));
      this.halo.name = 'halo';
      this.halo.position.set(...m.glow.at);
      this.halo.scale.setScalar(0.75);
      hand.add(this.halo);
      this.haloColour.set(m.glow.colour);
      this.glowOut = { geo: m.glow.geo, world: this.glowWorld, at: [m.glow.at[0], m.glow.at[1], m.glow.at[2]], colour: this.haloColour, scale: 0.75, solid: true };
    }
    if (!dummy) {
      // the mining pickaxe: one rigid mesh on the right hand (a sibling of weaponR, which the stow scales to 0),
      // turned like weaponR every frame; its own lit material so the look and death fades reach it
      const pickMat = new THREE.MeshLambertMaterial({ vertexColors: true });
      const mesh = new THREE.Mesh(pickaxeGeometry(), pickMat);
      mesh.name = 'pickaxe';
      this.pick = new THREE.Group();
      this.pick.name = 'pick-hold';
      this.pick.add(mesh);
      this.pick.visible = false;
      this.bone('handR').add(this.pick);
      mats.push(pickMat);
      for (const id of TOOL_IDS) {
        const tm = new THREE.Mesh(toolGeometry(id), pickMat);
        tm.name = `tool-${id}`;
        const g = new THREE.Group();
        g.name = `tool-hold-${id}`;
        g.add(tm);
        g.visible = false;
        this.bone('handR').add(g);
        this.tools.set(id, g);
      }
    }
    this.lookMats = mats;

    this.shadow = new THREE.Mesh(
      new THREE.CircleGeometry(0.5, 16).rotateX(-Math.PI / 2),
      contactShadowMaterial(),
    );
    this.shadow.renderOrder = 2;

    this.mixer = new THREE.AnimationMixer(this.mesh);
    this.driver = new AnimDriver(this.grip);
    this.input = {
      now: 0, dt: 0, x: 0, y: 0, z: 0, facing: 0, state: St.Idle, flags: 0, ground: 0,
      vy: null, stepSide: null, action: null, gateByState: true, frozen: false,
    };
  }

  /** top of the head or hat (m) of the shown look */
  get height(): number {
    return this.h;
  }


  /** whether the coarse model is shown */
  get coarse(): boolean {
    return this.far;
  }

  /** a bone of this rig's skeleton by name (throws for a name the skeleton does not have) */
  bone(name: BoneName | DummyBoneName): THREE.Bone {
    const b = this.skel.bones[name];
    if (!b) throw new Error(`no bone ${name} on ${this.dummy ? 'the dummy' : this.style}`);
    return b;
  }

  /**
   * Distance from the camera (m) and whether the body's cull sphere is on screen (inCullSphere).
   * Past VOX.charCoarseM (with slack) the body shows the coarse model: only the geometry swaps, so the
   * skeleton, its pose and the materials carry over. Both values also set the animation LOD (animUpdateHz).
   */
  setDistance(m: number, inView = true): void {
    this.dist = m;
    this.inView = inView;
    const coarse = this.far ? m > VOX.charCoarseM - COARSE_SLACK_M : m > VOX.charCoarseM + COARSE_SLACK_M;
    if (coarse === this.far) return;
    this.far = coarse;
    const model = this.model(coarse);
    this.mesh.geometry = model.geometry;
    if (this.glow && model.glow) {
      this.glow.geometry = model.glow.geo;
      this.glowOut!.geo = model.glow.geo;
    }
  }

  /**
   * The body drawn or not (town crowd, off screen). Not drawn, three also skips the rig's matrices
   * (root and every bone) until it is drawn again; the root position, the shadow and the animation
   * state are still kept up to date by update.
   */
  setDrawn(on: boolean): void {
    this.drawn = on;
    this.mesh.visible = on;
    this.root.matrixWorldAutoUpdate = on;
  }

  /** whether a crowd batch may draw this body now: drawn (setDrawn) and shown (the scene's and the look's visibility) */
  get batchable(): boolean {
    return this.drawn && this.root.visible && this.look !== 'hidden';
  }

  /**
   * A crowd batch (anim/crowd.ts) draws the body, its glow and its halo: the rig's own are not drawn (their
   * children, the burn flame and the tools, still are) and its matrices are left to the batch.
   */
  setBatched(on: boolean): void {
    if (on === this.batched) return;
    this.batched = on;
    this.poseDirty = true;
    if (!on) this.body.visible = true;
    // (the materials are this rig's own: three skips a mesh whose material is not visible, and still draws its children)
    (this.mesh.material as THREE.Material).visible = !on;
    if (this.glow) (this.glow.material as THREE.Material).visible = !on;
    if (this.halo) this.halo.material.visible = !on;
  }

  get isBatched(): boolean {
    return this.batched;
  }

  get skinGeometry(): THREE.BufferGeometry {
    return this.mesh.geometry;
  }

  get boneCount(): number {
    return this.skel.skeleton.bones.length;
  }

  get flashK(): number {
    return this.flashNow;
  }

  /**
   * CrowdBody: the body's pose for the batch. out[off + 16·i] takes bone i in the mesh's space (its chain of local
   * matrices × its inverse bind matrix), written only when a bone moved since the last call or the row is `fresh`
   * (the animation LOD poses a far body a few times a second); out[off + 16·bones] takes the mesh's world matrix,
   * every call. The rig's own tree is not walked (three's updateMatrixWorld): only what still draws by itself (the
   * burn flame, a tool in the hand) gets its world matrix here.
   */
  writeBones(out: Float32Array, off: number, fresh: boolean): void {
    const root = this.root, body = this.body, motion = this.motion;
    root.updateMatrix();
    body.updateMatrix();
    motion.updateMatrix();
    // root's parent is the scene (identity); the mesh's own matrix is the identity
    meshW.multiplyMatrices(root.matrix, body.matrix).multiply(motion.matrix);
    const bones = this.skel.skeleton.bones, n = bones.length, chain = this.chain;
    meshW.toArray(out, off + n * 16);
    if (this.poseDirty) {
      const parent = this.boneParent;
      for (let i = 0; i < n; i++) {
        const b = bones[i];
        b.updateMatrix();
        const p = parent[i];
        if (p < 0) chain.set(b.matrix.elements, i * 16);
        else mulAffine(chain, p * 16, b.matrix.elements, 0, chain, i * 16);
      }
    }
    if (this.poseDirty || fresh) {
      const inv = this.skel.skeleton.boneInverses;
      for (let i = 0; i < n; i++) mulAffine(chain, i * 16, inv[i].elements, 0, out, off + i * 16);
      this.poseDirty = false;
    }
    if (this.glowOut) mulAffine(meshW.elements, 0, chain, this.boneIndex.weaponR * 16, this.glowWorld.elements, 0);
    // what still draws by itself hangs off a bone: that bone's world matrix, then the attachment's own subtree
    const burn = this.burn.visible, tool = this.pickShown || this.toolShown !== null;
    // a faded body (stealth, dead) keeps its own glow mesh: the batch's glow has no opacity
    const ownGlow = this.glow !== null && this.opacity < 1 && !this.stowed;
    if (this.glow) (this.glow.material as THREE.Material).visible = ownGlow;
    if (ownGlow) this.syncAttached('weaponR', this.glow!);
    body.visible = burn || tool || ownGlow;
    if (burn) this.syncAttached('head', this.burn);
    if (this.pickShown && this.pick) this.syncAttached('handR', this.pick);
    if (this.toolShown) this.syncAttached('handR', this.tools.get(this.toolShown)!);
  }

  private syncAttached(bone: string, o: THREE.Object3D): void {
    const b = this.skel.bones[bone];
    mulAffine(meshW.elements, 0, this.chain, this.boneIndex[bone] * 16, b.matrixWorld.elements, 0);
    updateWorld.call(o, true);
  }

  /** CrowdBody: the staff head's glow (after writeBones: the weapon bone's world matrix is this frame's) */
  glowInfo(): { geo: THREE.BufferGeometry; world: THREE.Matrix4; at: readonly [number, number, number]; colour: THREE.Color; scale: number; solid: boolean } | null {
    const g = this.glowOut;
    if (!g || this.stowed) return null;
    const h = this.halo!;
    g.at[0] = h.position.x;
    g.at[1] = h.position.y;
    g.at[2] = h.position.z;
    g.scale = h.scale.x;
    g.solid = this.opacity >= 1;
    return g;
  }

  private model(coarse: boolean): SkinModel {
    return skinModel(this.style, this.paintTeam, this.dummy, coarse);
  }


  /**
   * Places and poses the body. now: the body's clock (ms; self performance.now, remote drawT);
   * ground: the sim surface height under it; visualGround: the drawn surface height there;
   * self: the local player's own motion (absent for remotes, whose skills are then gated by state).
   * Never writes to s, action or self.
   */
  update(s: ActorSample, action: Action | null, now: number, dt: number, ground: number, moveYaw: number | null, visualGround: number, self?: SelfMotion): void {
    // 0. a cosmetic look built since the last update; the hit flash, on every update (also when the LOD throttle skips the bones)
    this.stepFlash(now);
    // 1. undo last frame's shimmer (setLook adds it after update)
    this.body.scale.set(1, 1, 1);
    this.body.position.set(0, 0, 0);
    // 2. feet
    const prevX = this.lastX, prevZ = this.lastZ;
    const moved = Math.hypot(s.x - this.lastX, s.z - this.lastZ);
    this.footOff = easeFootOffset(this.footOff, footOffset(visualGround, ground, s.y), moved, dt);
    this.root.position.set(s.x, s.y + this.footOff, s.z);
    // W1 seat: ease the drawn root onto the seat (and back off it when the perch ends)
    const pw = this.perchW;
    this.perchW = this.perch ? Math.min(1, pw + dt * 5) : Math.max(0, pw - dt * 5);
    if (this.perch) {
      this.perchFrom.x = this.perch.x;
      this.perchFrom.y = this.perch.y;
      this.perchFrom.z = this.perch.z;
    }
    if (this.perchW > 0) {
      const w = this.perchW, p = this.root.position, f = this.perchFrom;
      p.set(p.x + (f.x - p.x) * w, p.y + (f.y - p.y) * w, p.z + (f.z - p.z) * w);
    }
    this.lastX = s.x;
    this.lastZ = s.z;
    // hidden (by setLook or by the scene): nothing more (spec 6.13)
    if (!this.root.visible || this.look === 'hidden') {
      this.stale = true;
      this.hasPlayback = false;
      return;
    }
    const fresh = this.stale;
    if (fresh) {
      // shown again (or for the first time): plan from the inputs alone, no crossfade from a stale pose
      this.driver.reset();
      this.lastApply = -Infinity;
    }
    this.stale = false;

    // 3. facing: the cast direction while acting, the body yaw while stepping, else the walking direction
    const st = s.state;
    let want = moveYaw ?? s.yaw;
    if (this.seated) want = this.seatYaw;
    if (this.perch) want = this.perch.yaw;
    if (s.flags & 4 || st === St.Step) want = s.yaw;
    // mining (crouched on the ground at a live node): the body turns to the node it works (the sim facing is unchanged)
    const n = this.mineNode;
    if (n && (s.flags & 3) === 3 && Math.hypot(n.x - s.x, n.z - s.z) > 0.05) want = Math.atan2(-(n.x - s.x), -(n.z - s.z));
    // gathering (P2, no crouch needed): on the ground, the body turns to the node or the water it works
    const ga = this.gatherAim;
    if (ga && this.gatherKind && (s.flags & 2) && Math.hypot(ga.x - s.x, ga.z - s.z) > 0.05) want = Math.atan2(-(ga.x - s.x), -(ga.z - s.z));
    let acting = false;
    if (action) {
      const sk = skill(action.skill);
      const end = action.startup + effectiveActive(action.active, Math.max(1, sk?.hit_count ?? 1), sk?.hit_interval_ms ?? 0) + action.recovery;
      const e = now - action.t0;
      if (e >= 0 && e < end) {
        want = action.yaw;
        acting = true;
      }
    }
    if (fresh) this.facing = want;
    else this.facing += wrapAngle(want - this.facing) * Math.min(1, dt * 14);
    // the sprint look (anim/sprint.ts): on foot, on the ground, not acting, clearly faster than a run
    const sprintTo = !this.seated && !this.perch && !acting && (s.flags & 7) === 2 && (st === St.Idle || st === St.Jump)
      ? sprintWant(this.driver.speed, walkSpeedMps()) : 0;
    this.sprintK = fresh ? sprintTo : sprintEase(this.sprintK, sprintTo, dt);
    this.body.rotation.set(this.sprintK * SPRINT_LEAN_RAD, this.facing, 0);

    // 4–5. plan (the driver keeps its own motion estimate from the positions)
    const i = this.input;
    i.now = now; i.dt = dt; i.x = s.x; i.y = s.y; i.z = s.z; i.facing = this.facing;
    if (this.seated) {
      i.x = this.seatAt[0];
      i.z = this.seatAt[1];
    } else {
      this.seatAt[0] = s.x;
      this.seatAt[1] = s.z;
    }
    i.state = st; i.flags = s.flags; i.ground = ground;
    i.vy = self?.vy ?? null; i.stepSide = self?.stepSide ?? null;
    // the setFrozen flag holds the pose (no status does since freeze went: 縛り still acts)
    const frozen = this.frozen;
    i.action = action; i.gateByState = !self; i.frozen = frozen; i.mine = this.mineNode !== null; i.gather = this.gatherKind ? GATHER_CLIP[this.gatherKind] ?? null : null; i.emote = this.emote; i.emotePress = this.emotePress;
    const plan = this.driver.plan(i);
    this.dashArc(s, action, now, Math.hypot(s.x - prevX, s.z - prevZ), !!self);
    this.notePlayback(action, plan, frozen);

    // 6. pose the bones, at the LOD rate (one frame late on a distance change is fine)
    if (!frozen) {
      const hz = animUpdateHz(this.dist, this.inView);
      if (hz === Infinity || (hz > 0 && (now - this.lastApply >= 1000 / hz - POSE_SLACK_MS || now < this.lastApply))) {
        this.apply(plan);
        this.lastApply = now;
      }
    }
    const gclip = this.driver.gatherShownClip, gtool = gclip ? GATHER_TOOL[gclip] ?? null : null;
    this.showPick(this.driver.mineTime !== null || gtool === 'pick');
    this.showTool(gtool && gtool !== 'pick' ? gtool : null);
    this.stow(this.pickShown || gclip !== null || this.driver.emoteShown || this.holdStow);
    if (this.halo) this.halo.scale.setScalar(0.75 + Math.sin(now / 90) * 0.05);

    // 7. shadow
    this.shadow.position.set(this.root.position.x, (this.perchW > 0 ? Math.min(visualGround, this.root.position.y) : visualGround) + 0.04, this.root.position.z);
    this.shadow.rotation.y = this.facing;
    const air = Math.max(0, s.y - ground);
    this.shadow.scale.setScalar(Math.max(0.4, 1 - air * 0.12));
    this.shadow.scale.y = 1;

    // 8. a dead body fades once it has fallen; first seen dead (fresh), it has already fallen
    if (st !== St.Dead) this.deadSince = null;
    else if (fresh) this.deadSince = now - DEAD_FADE_MS;
    else this.deadSince ??= now;
    const faded = this.deadSince !== null && now - this.deadSince >= DEAD_FADE_MS;
    if (faded !== this.faded) {
      this.faded = faded;
      this.applyOpacity();
    }
  }

  /**
   * Places `motion` on the dash arc (spec 6.9): the arc runs while the action's skill has a visual
   * dash and the driver's current full-layer sample is its clip; step is the horizontal root step since
   * the last update. root.position is never touched. own (the local player's body, Task 33): retargets from
   * root steps are forward-only, and DashFollow keeps the drawn body from stepping back or warping forward
   * while the own root lags or leads the arc; a cast re-based mid-arc (the own cast's echo restarting the
   * same skill later) keeps the arc on its first clock, so the dash finishes in its own time.
   */
  private dashArc(s: ActorSample, action: Action | null, now: number, step: number, own: boolean): void {
    this.lastNow = now;
    const vd = action ? ANIM.visual_dash[action.skill] : undefined;
    if (action && vd && action.t0 !== this.arcKey && own && this.arcT0 !== null && action.skill === this.arcSkill
      && (this.arc.active || this.follow.active) && action.t0 > this.arcT0 && action.t0 - this.arcT0 <= this.arcWin[1] + ANIM.dash_settle_ms) {
      // re-based: the same dash, already on screen
      this.arcKey = action.t0;
    } else if (action && vd && action.t0 !== this.arcKey) {
      this.arc.reset();
      this.arcKey = action.t0;
      this.arcSkill = action.skill;
      this.arcT0 = action.t0;
      this.arcBegun = false;
      this.arcLost = false;
      this.arcVd = vd;
      const w = dashWindow(action, vd);
      this.arcWin[0] = w[0]; this.arcWin[1] = w[1];
    }
    const leftDead = this.prevState === St.Dead && s.state !== St.Dead;
    this.prevState = s.state;
    if (this.arcT0 === null || !this.arcVd) {
      this.motion.position.set(0, 0, 0);
      return;
    }
    const e = now - this.arcT0;
    const cur = this.driver.currentFull;
    const live = !!action && !!vd && action.t0 === this.arcKey && !this.arcLost
      // a re-based cast restarts the clip, fading it in from weight 0
      && cur !== null && (cur.weight > 0 || this.arcKey !== this.arcT0) && cur.clip === clipForSkill(action.skill, action.geometry, this.grip as Grip);
    const r = this.root.position, root = this.arcRoot;
    root[0] = r.x; root[1] = r.y; root[2] = r.z;
    if (leftDead || step > TUNING.interp_teleport_m) {
      this.arc.reset();
      this.follow.reset();
    } else if (this.arc.active) {
      if (!live && !this.arcLost && e <= this.arcWin[1]) {
        // castFail, gating: end the window where the clip was last seen, so the body settles
        this.arcLost = true;
        this.arcWin[1] = Math.min(this.arcWin[1], this.arcLiveE);
        this.follow.release();
      } else if (live && step >= DASH_RETARGET_M && e <= this.arcWin[1]) this.arc.retarget(root, e, own);
    }
    if (!this.arcBegun && live && action && e >= this.arcWin[0]) {
      this.arcBegun = true;
      if (e < this.arcWin[1]) {
        const range = dashRange(action.skill, this.arcVd.shape), sign = Math.sign(range) || 1;
        // first seen after the server moved the body: hop in place, never fly back
        const len = e >= action.startup ? 0 : range;
        // own body still held from an earlier dash: the new one starts where the body is drawn
        const b = own && this.follow.active ? this.follow.body : null;
        this.arc.begin(b ? [b[0], root[1], b[2]] : root, action.yaw, len, sign);
        if (own) this.follow.begin(b, action.yaw, sign, ANIM.dash_catchup_mul * Math.abs(range) / Math.max(1, this.arcWin[1] - this.arcWin[0]), now);
      }
    }
    if (live) this.arcLiveE = e;
    let o: V3;
    if (this.arc.active) o = this.arc.offset(e, this.arcWin, this.arcVd, root, this.arcOff);
    else {
      o = this.arcOff;
      o[0] = o[1] = o[2] = 0;
    }
    if (own && this.follow.active) {
      const w = this.arcWant;
      // past the window the hold, not the arc's settle toward a lagging root, governs the way along the dash
      if (this.arc.settling) this.follow.dropAlong(o);
      w[0] = root[0] + o[0]; w[1] = root[1] + o[1]; w[2] = root[2] + o[2];
      this.follow.step(w, now, !this.arc.active ? 'off' : this.arc.settling ? 'settle' : 'window', w);
      o[0] = w[0] - root[0]; o[1] = w[1] - root[1]; o[2] = w[2] - root[2];
    } else if (!this.arc.active) {
      this.motion.position.set(0, 0, 0);
      return;
    }
    // world offset into body space (motion is a child of the facing node)
    const c = Math.cos(this.facing), sn = Math.sin(this.facing);
    this.motion.position.set(o[0] * c - o[2] * sn, o[1], o[0] * sn + o[2] * c);
  }

  /**
   * M14: seats the body on a horse (call after update, every frame while riding): seat is the rider's hips
   * transform in the horse root's space (the horse root is this root, turned by yaw); null gets off. The body
   * eases onto or off the saddle over SEAT_BLEND_S; the legs take the seated pose over the clip's.
   */
  setSeat(seat: THREE.Matrix4 | null, yaw: number, now: number): void {
    const dt = Number.isFinite(this.seatT) ? Math.max(0, Math.min(0.1, (now - this.seatT) / 1000)) : 0;
    this.seatT = now;
    if (seat) {
      this.seatMat.copy(seat);
      this.seatYaw = yaw;
      if (!this.seated) this.seatW = Math.max(this.seatW, 0.001);
    }
    this.seatW = Math.max(0, Math.min(1, this.seatW + (seat ? 1 : -1) * (dt / SEAT_BLEND_S)));
    this.seated = this.seatW > 0;
    if (!this.seated) return;
    const w = this.seatW, e = w * w * (3 - 2 * w);
    // body (in root) = Ry(yaw) · lerp(identity, seat · T(0, −hips, 0), e)
    this.tmpM.makeTranslation(0, -REST_HIPS_Y, 0).premultiply(this.seatMat);
    this.tmpM.decompose(this.tmpP, this.tmpQ, this.tmpS);
    this.tmpP.multiplyScalar(e);
    this.tmpQ.slerpQuaternions(SkinRig.ONE, this.tmpQ, e);
    this.yawQ.setFromAxisAngle(SkinRig.UP, this.seatYaw);
    this.facing = this.seatYaw;
    this.body.position.copy(this.tmpP.applyQuaternion(this.yawQ));
    this.body.quaternion.copy(this.yawQ).multiply(this.tmpQ);
    for (const [name, q] of Object.entries(SEATED)) {
      const b = this.skel.bones[name];
      if (b) b.quaternion.slerp(q, e);
    }
    this.poseDirty = true;
  }

  /** M14: whether the body sits on (or is getting on or off) a horse */
  get onSeat(): boolean {
    return this.seated;
  }

  /** M14: the look opacity (a ridden horse follows its rider's stealth) */
  get lookOpacity(): number {
    return this.root.visible && this.look !== 'hidden' ? this.opacity : 0;
  }

  /**
   * Task 39: the live crystal node in mining range of this body (null: none). With the crouch flag on the
   * ground and still, the body mines: the mine clip, the pickaxe in its hands, facing the node.
   */
  setMine(node: { x: number; y: number; z: number } | null): void {
    this.mineNode = node;
  }

  /**
   * P2 (open world): the gather kind this body works (ore, wood, herb, fish, forage, spring; GATHER_CLIP), facing
   * `aim` (the node, or the water point for fish), or null. On the ground and still it plays the kind's clip with
   * its tool (no crouch needed); a new kind restarts the clip.
   */
  setGather(kind: string | null, aim: { x: number; y: number; z: number } | null = null): void {
    this.gatherKind = kind && GATHER_CLIP[kind] ? kind : null;
    this.gatherAim = this.gatherKind ? aim : null;
  }

  /** P2: the shown tool's working end (the rod tip, the axe head…) in world space → out; false when no tool shows */
  toolTip(out: THREE.Vector3): boolean {
    const id = this.toolShown;
    const g = id ? this.tools.get(id) : null;
    if (!id || !g || !this.root.visible) return false;
    const mesh = g.children[0];
    mesh.updateWorldMatrix(true, false);
    out.set(...toolShape(id).tip).applyMatrix4(mesh.matrixWorld);
    return true;
  }

  /** P2: the gathering tool the last update drew, or null */
  get shownTool(): ToolId | null {
    return this.toolShown;
  }

  /**
   * Task 11 (town): the emote this body shows (a TOWN.emotes id), or null; movement ends it (AnimDriver).
   * press: our own key presses so far (a change replays the same emote); remotes leave it 0.
   */
  /** W1 (town): sit the drawn body at a seat (feet at y, facing yaw), or null to stand where the sim body is */
  setPerch(p: { x: number; y: number; z: number; yaw: number } | null): void {
    this.perch = p;
  }

  setEmote(id: string | null, press = 0): void {
    this.emote = id;
    this.emotePress = press;
  }

  /**
   * Task 11 (town name plates and chat bubbles): how far the head bone is above (+) or below (−) its rest
   * height, in metres; a sitting body is about half a metre down. The dummy: 0.
   */
  headDrop(): number {
    if (this.grip === 'dummy') return 0;
    const h = this.bone('head');
    h.updateWorldMatrix(true, false);
    this.headV.setFromMatrixPosition(h.matrixWorld);
    return this.headV.y - this.root.position.y - REST_HEAD_Y;
  }

  /** whether the last update drew an emote (the held items stowed) */
  emoteShown(): boolean {
    return this.driver.emoteShown;
  }

  /** whether the last update plays the emote (a loop while it shows, a one-shot until its clip ends) */
  emotePlaying(): boolean {
    return this.driver.emotePlaying;
  }

  /** the mine clip time of the last update while the pickaxe shows, else null */
  minePhase(): number | null {
    return this.driver.mineTime;
  }

  /**
   * One strike of the pick since the last call: writes the pick's point (world) to `out` and returns true;
   * false when there was none (strikes while the pick was not drawn are dropped).
   */
  takeMineStrike(out: THREE.Vector3): boolean {
    const n = this.driver.mineStrikes;
    if (n === this.strikesSeen) return false;
    this.strikesSeen = n;
    if (!this.pick || !this.pickShown || !this.root.visible) return false;
    const mesh = this.pick.children[0];
    mesh.updateWorldMatrix(true, false);
    out.set(...pickaxeShape().tip).applyMatrix4(mesh.matrixWorld);
    return true;
  }

  /** stows the held items (their bones scaled to 0), or shows them again */
  private stow(on: boolean): void {
    if (on === this.stowed) return;
    this.stowed = on;
    const k = on ? 0 : 1;
    for (const b of ['weaponR', 'weaponL', 'arrowNock'] as const) this.bone(b).scale.setScalar(k);
    this.poseDirty = true;
  }

  /** P2: shows one gathering tool (turned as weaponR), hides the others */
  private showTool(id: ToolId | null): void {
    if (id) {
      const g = this.tools.get(id), w = this.bone('weaponR');
      g?.position.copy(w.position);
      g?.quaternion.copy(w.quaternion);
    }
    if (id === this.toolShown) return;
    if (this.toolShown) this.tools.get(this.toolShown)!.visible = false;
    if (id) this.tools.get(id)!.visible = true;
    this.toolShown = id;
  }

  /** shows the pickaxe (turned as weaponR) while mining; update() stows the weapon with it */
  private showPick(on: boolean): void {
    const pick = this.pick;
    if (!pick) return;
    if (on) {
      const w = this.bone('weaponR');
      pick.position.copy(w.position);
      pick.quaternion.copy(w.quaternion);
    }
    if (on === this.pickShown) return;
    this.pickShown = on;
    pick.visible = on;
  }

  /** the skill's clip sample in this plan (weight > 0), for the weapon trails; none while frozen (the pose holds) */
  private notePlayback(action: Action | null, plan: LayerPlan, frozen: boolean): void {
    this.hasPlayback = false;
    if (!action || frozen) return;
    const clip = this.grip === 'dummy' ? 'swing' : clipForSkill(action.skill, action.geometry, this.grip);
    for (const smp of plan.full) {
      if (smp.clip !== clip || smp.weight <= 0) continue;
      const pb = this.playback;
      pb.skill = action.skill;
      pb.clip = clip;
      pb.time = smp.time;
      pb.markers = clipEntry(this.grip, clip).markers;
      this.hasPlayback = true;
      return;
    }
  }

  /** the skill clip sample of the last update (weight > 0 only) and the look opacity; the object is reused */
  skillPlayback(): SkillPlayback | null {
    if (!this.hasPlayback) return null;
    this.playback.opacity = this.opacity;
    return this.playback;
  }

  /** every planned sample on its action (time and weight set, not accumulated); every other action off */
  private apply(plan: LayerPlan): void {
    const used = this.applied;
    used.clear();
    for (const layer of [plan.base, plan.full, plan.additive])
      for (const smp of layer) {
        const a = this.action(smp.clip);
        used.add(a);
        a.enabled = true; // before the weight: setEffectiveWeight stores 0 on a disabled action
        a.setEffectiveWeight(smp.weight);
        a.time = smp.time;
        a.play();
      }
    for (const a of this.actions.values()) if (!used.has(a)) a.enabled = false;
    this.mixer.update(0);
    this.poseDirty = true;
  }

  /** the action of a clip, made on first use */
  private action(name: string): THREE.AnimationAction {
    let a = this.actions.get(name);
    if (!a) {
      const e = clipEntry(this.grip, name);
      a = this.mixer.clipAction(e.clip);
      if (e.loop) a.setLoop(THREE.LoopRepeat, Infinity);
      else {
        a.setLoop(THREE.LoopOnce, 1);
        a.clampWhenFinished = true;
      }
      this.actions.set(name, a);
    }
    return a;
  }

  /**
   * Stealth look, applied after update() each frame. t: time in ms (drives the shimmer).
   * hidden hides the rig; enemyShimmer is faint with a wavering distortion (on body, undone by the
   * next update) and no shadow.
   */
  setLook(look: Look, t: number): void {
    if (look === 'hidden') {
      this.root.visible = this.shadow.visible = false;
      this.look = look;
      return;
    }
    this.root.visible = true;
    if (look === 'enemyShimmer') {
      this.body.scale.x *= 1 + Math.sin(t / 70) * 0.07;
      this.body.position.x += Math.sin(t / 110 + 1.3) * 0.06;
    }
    this.shadow.visible = look !== 'enemyShimmer';
    if (look === this.look) return;
    this.look = look;
    this.applyOpacity();
  }

  /** shows the small fire of a burning body over its head; t: time in ms (flicker) */
  setBurning(on: boolean, t: number): void {
    this.burn.visible = on;
    if (on) this.burn.scale.set(1, 0.8 + 0.3 * Math.abs(Math.sin(t / 80)), 1);
  }

  /**
   * The own body with the camera pulled in near it (a wall behind): k 0..1 fades it toward 1 - NEAR_FADE_MAX so
   * the view passes through it instead of filling with the inside of the head. Stepped to 0.1 (few updates).
   */
  setNearFade(k: number): void {
    const q = Math.round(Math.min(1, Math.max(0, k)) * 10) / 10;
    if (q === this.nearFade) return;
    this.nearFade = q;
    this.applyOpacity();
  }

  /** one place for material opacity: the look (stealth) combined with the dead fade */
  private applyOpacity(): void {
    const op = this.look === 'enemyShimmer' ? 0.25 : this.look === 'allyStealth' ? 0.45 : 1;
    const o = (this.faded ? Math.min(op, DEAD_OPACITY) : op) * (1 - NEAR_FADE_MAX * this.nearFade);
    this.opacity = o;
    for (const m of this.lookMats) {
      if (m.transparent !== o < 1) m.needsUpdate = true;
      m.transparent = o < 1;
      m.depthWrite = o >= 1;
      m.opacity = o;
    }
    if (this.halo) this.halo.material.opacity = HALO_OPACITY * o;
  }

  queueHit(h: HitCue): void {
    this.driver.queueHit(h);
  }

  setFallFrom(x: number, z: number): void {
    this.driver.setFallFrom(x, z);
  }

  /** holds the pose (freeze): the bones keep the last applied frame */
  setFrozen(on: boolean): void {
    this.frozen = on;
  }

  /** the dash end point a `move` message gave (spec 6.9); kept for the arc's begin when it has not begun */
  setDashTarget(x: number, y: number, z: number): void {
    if (this.arcT0 === null) return;
    this.arc.retarget([x, y, z], this.lastNow - this.arcT0);
  }

  /**
   * Task 34: the skill time e (ms since t0) at which this body's drawn dash meets a body at (x, z): a leap
   * at its slam (the window's end), a run or hop when the arc passes it; null when the action of t0 has
   * no visual dash here or its arc is not running.
   */
  dashContactE(t0: number, x: number, z: number): number | null {
    const vd = this.arcVd;
    if (this.arcT0 !== t0 || !vd) return null;
    if (vd.shape === 'leap') return this.arcWin[1];
    const u = this.arc.nearestU(x, z);
    return u === null ? null : this.arcWin[0] + u * (this.arcWin[1] - this.arcWin[0]);
  }

  // M3 hooks
  /** a hit flash from `at` (the clock update() receives) at `strength` (spec 6.11) */
  flash(at: number, strength: number): void {
    this.flashT = at;
    this.flashS = strength;
  }

  private stepFlash(now: number): void {
    const k = flashAt(now - this.flashT, this.flashS);
    this.flashNow = k;
    if (k === 0 && !this.flashLit) return;
    this.flashLit = k > 0;
    (this.mesh.material as THREE.MeshLambertMaterial).emissive.setRGB(FLASH_RGB[0] * k, FLASH_RGB[1] * k, FLASH_RGB[2] * k);
  }

  /** a hitstop at `at` on the clock update() receives (self performance.now, remote drawT) */
  addHitStop(at: number, ms: number): void { this.driver.addHitStop(at, ms); }
  /**
   * The weapon trail points in world space, 2 per weaponFrames entry (hilt side, tip) through the
   * weapon bone's current pose; fills out[i] ??= new Vector3(). Returns the count (dummy: 0).
   */
  weaponPoints(out: THREE.Vector3[]): number {
    if (this.grip === 'dummy') return 0;
    this.root.updateWorldMatrix(true, true);
    const frames = weaponFrames(this.grip);
    for (let i = 0; i < frames.length; i++) {
      const f = frames[i], m = this.bone(f.bone).matrixWorld;
      (out[2 * i] ??= new THREE.Vector3()).set(...f.trail[0]).applyMatrix4(m);
      (out[2 * i + 1] ??= new THREE.Vector3()).set(...f.trail[1]).applyMatrix4(m);
    }
    return frames.length * 2;
  }

  /**
   * Frees the rig's own resources once: every material, the shadow geometry, the skeleton and the
   * mixer's cache. The skin, glow and burn geometries and the clips are shared and stay.
   */
  dispose(): void {
    for (const m of this.lookMats) m.dispose();
    this.halo?.material.dispose();
    (this.shadow.material as THREE.Material).dispose();
    this.shadow.geometry.dispose();
    this.skel.skeleton.dispose();
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.mesh);
  }
}
