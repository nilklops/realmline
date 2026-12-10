// The rig every actor is drawn with (spec 6.4): ActorRig is what the scene sees. Infantry and the
// training dummy are SkinRigs (one skinned voxel body each, anim/skinrig.ts); a summoned player keeps
// the part-based Rig (actors.ts). makeRig picks one, and refreshRig rebuilds through it, since a summon
// or an unsummon changes the rig's type.
import * as THREE from 'three/webgpu';
import { type Action, type ActorSample, Rig } from './actors';
import type { ClipMarkers } from './anim/bake';
import type { HitCue } from './anim/motion';
import { SkinRig } from './anim/skinrig';
import type { Look } from './visibility';

/** the local player's own motion, which a remote body estimates from positions instead */
export interface SelfMotion { vy: number; stepSide: 'L' | 'R' | null }

/** the skill clip sample of the last update (weight > 0 only) and the body's look opacity; trails scale ribbon alpha by it (§6.4 rule 3) */
export interface SkillPlayback { skill: string; clip: string; time: number; markers?: ClipMarkers; opacity: number }

export interface ActorRig {
  readonly root: THREE.Object3D; readonly shadow: THREE.Mesh;
  readonly team: number; readonly style: string | undefined; readonly dummy: boolean; readonly summon: string | undefined;
  readonly height: number; readonly coarse: boolean;
  update(s: ActorSample, action: Action | null, now: number, dt: number, ground: number, moveYaw: number | null, visualGround: number, self?: SelfMotion): void;
  /** inView default true; false → no bone update */
  setDistance(m: number, inView?: boolean): void;
  /** town crowd (Task 15): draw the body or not (off screen), keeping its root, pose and planner as they are */
  setDrawn?(on: boolean): void;
  setLook(look: Look, t: number): void;
  setBurning(on: boolean, t: number): void;
  /** Rig: no-op */
  queueHit(h: HitCue): void;
  /** Rig: no-op */
  setFallFrom(x: number, z: number): void;
  /** M2; Rig: no-op */
  setDashTarget(x: number, y: number, z: number): void;
  /** M3; Rig flashes all its lit materials */
  flash(at: number, strength: number): void;
  /** M3; Rig: no-op */
  addHitStop(at: number, ms: number): void;
  /** M2: world trail points, 2 per weaponFrames entry (hilt side, tip); fills out[i] ??= new Vector3(); returns count; Rig and dummy: 0 */
  weaponPoints(out: THREE.Vector3[]): number;
  /** holds the pose (freeze); Rig: no-op */
  setFrozen(on: boolean): void;
  /** Task 34: e at which the drawn dash of the action t0 meets a body at (x, z) (SkinRig); absent or null: unknown */
  dashContactE?(t0: number, x: number, z: number): number | null;
  /** M2: the skill clip being played (weight > 0) and the look opacity; Rig: null */
  skillPlayback(): SkillPlayback | null;
  /** Task 39 (SkinRig): the live crystal node in mining range, or null; absent on the summons' Rig */
  setMine?(node: { x: number; y: number; z: number } | null): void;
  /** 0..1: the sprint look shown (the skinned body, anim/sprint.ts); absent: never sprints */
  readonly sprintK?: number;
  /** the own body fades while the camera is pulled in close to it (camera.ts CameraPose.near) */
  setNearFade?(k: number): void;
  /** P2 (SkinRig): the gather kind this body works (ore|wood|herb|fish|forage|spring) facing aim, or null; absent on the summons' Rig */
  setGather?(kind: string | null, aim?: { x: number; y: number; z: number } | null): void;
  /** P2 (SkinRig): the shown gathering tool's working end (world) → out (the rod tip for the fishing line); false: none */
  toolTip?(out: THREE.Vector3): boolean;
  /** Task 39 (SkinRig): one pick strike since the last call → its point (world) in out, true */
  takeMineStrike?(out: THREE.Vector3): boolean;
  /** Task 39 (SkinRig): the mine clip time while the pickaxe shows, else null */
  minePhase?(): number | null;
  /** Task 11 (SkinRig, town): the emote id the body shows (TOWN.emotes), or null; press = our own key presses (a change replays it); absent on the summons' Rig */
  setEmote?(id: string | null, press?: number): void;
  /** W1 (SkinRig, town): the drawn body sits at a seat (feet at y, facing yaw); null: where the sim body is */
  setPerch?(p: { x: number; y: number; z: number; yaw: number } | null): void;
  /** W1 (SkinRig, town): keep the held items put away (the bath yard) */
  holdStow?: boolean;
  /** Task 11 (SkinRig, town): whether the last update plays the emote (a one-shot: until its clip ends); the plate label follows it */
  emotePlaying?(): boolean;
  /** Task 11 (SkinRig): the head bone's height over its rest height (m; − = lower, e.g. sitting) */
  headDrop?(): number;
  /** M14 (SkinRig): seat the body on a horse (horse-root space hips transform; null: get off), after update */
  setSeat?(seat: THREE.Matrix4 | null, yaw: number, now: number): void;
  /** M14 (SkinRig): the look opacity (0 hidden) */
  readonly lookOpacity?: number;
  dispose(): void;
}

/** a summon → the part-based Rig; infantry and the dummy → a SkinRig */
export function makeRig(team: number, style: string | undefined, dummy: boolean, summon?: string): ActorRig {
  return summon ? new Rig(team, style, dummy, summon) : new SkinRig(team, style, dummy);
}

type RigMeta = { team: number; kind: number; style?: string; summon?: string };

/**
 * Whether a rig no longer matches what the roster says (e.g. a snapshot arrived before the 'player'
 * message, or the player summoned or unsummoned: the summon differs).
 */
export function rigOutdated(rig: ActorRig, meta: RigMeta, dummyKind: number): boolean {
  const dummy = meta.kind === dummyKind;
  return rig.style !== meta.style || rig.summon !== meta.summon || rig.team !== meta.team || rig.dummy !== dummy;
}

/**
 * Keeps `rig` if it still matches `meta`, else takes it out of `parent`, frees it and returns a new one
 * (the summon's model while summoned, the infantry style's on foot) added to `parent`.
 */
export function refreshRig(parent: THREE.Object3D, rig: ActorRig, meta: RigMeta, dummyKind: number): ActorRig {
  if (!rigOutdated(rig, meta, dummyKind)) return rig;
  parent.remove(rig.root, rig.shadow);
  rig.dispose();
  const next = makeRig(meta.team, meta.style, meta.kind === dummyKind, meta.summon);
  parent.add(next.root, next.shadow);
  return next;
}
