// M14: the horses on screen. A player's horse is drawn while it rides (the snapshot's mounted state: self
// from the prediction, others from EntMounted) and while its mount cast runs (the horse message), and it
// stays a moment after its rider gets off (it shakes its head and goes) or after it falls. The rider is
// seated through ActorRig.setSeat. The horse's motion (gait, lean, slope, hop) is estimated from the
// rider's drawn positions, the way the character rigs estimate theirs.
import * as THREE from 'three/webgpu';
import { type HorseLook } from './horse/model';
import { HorseRig } from './horse/rig';
import type { ActorRig } from './rigs';
import type { SfxName } from './audio';
import { wrapAngle } from './camera';
import { INFANTRY_BONES } from './anim/bones';
import { bodyDrawn } from './anim/lod';

/** an infantry body's hips above its feet at rest (m) */
const RIDER_HIPS_Y = INFANTRY_BONES.find((b) => b.name === 'hips')!.at[1];

/** the horse stands this far to its rider's right while it is being called (m) */
const CAST_SIDE_M = 1.1;
/** after "on" the horse slides under its rider over this long (s) */
const SLIDE_S = 0.3;

interface Entry {
  rig: HorseRig;
  /** riding now (the snapshot) */
  mounted: boolean;
  /** called (the mount cast runs) */
  casting: boolean;
  /** gone from its rider (got off, cut off, fell): plays out, then removed */
  leaving: boolean;
  falling: boolean;
  /** sideways offset (m, rider's right) and the heading while not ridden */
  side: number;
  yaw: number;
  // motion estimate
  t: number;
  x: number;
  y: number;
  z: number;
  speed: number;
  turn: number;
  vy: number;
  slope: number;
  fresh: boolean;
}

export interface HorseSample {
  x: number;
  y: number;
  z: number;
  /** the heading when mounted (RideYaw), else the rider's facing */
  yaw: number;
  mounted: boolean;
  onGround: boolean;
}

export class Horses {
  private readonly m = new Map<number, Entry>();
  private readonly looks = new Map<number, HorseLook>();
  private readonly seat = new THREE.Matrix4();
  /** sound of a hoof strike at a point (the scene pans it) */
  onSound: ((name: SfxName, x: number, y: number, z: number, gain: number) => void) | null = null;

  constructor(private readonly parent: THREE.Object3D, private readonly top: () => number) {}

  /** a player's gear set and team (the player message; the welcome for self) */
  setLook(id: number, set: Record<string, string> | undefined, team: number): void {
    const look: HorseLook = { saddle: set?.saddle ?? '', shoes: set?.shoes ?? '', barding: set?.barding ?? '', reins: set?.reins ?? '', team };
    const was = this.looks.get(id);
    if (was && was.saddle === look.saddle && was.shoes === look.shoes && was.barding === look.barding && was.reins === look.reins && was.team === look.team) return;
    this.looks.set(id, look);
    const e = this.m.get(id);
    if (e && !e.leaving) e.rig.setLook(look);
  }

  private lookOf(id: number): HorseLook {
    return this.looks.get(id) ?? { saddle: '', shoes: '', barding: '', reins: '', team: -1 };
  }

  private make(id: number, now: number): Entry {
    const old = this.m.get(id);
    if (old) this.remove(id, old);
    const rig = new HorseRig(this.lookOf(id));
    this.parent.add(rig.root);
    const e: Entry = { rig, mounted: false, casting: false, leaving: false, falling: false, side: 0, yaw: 0, t: now, x: NaN, y: 0, z: 0, speed: 0, turn: 0, vy: 0, slope: 0, fresh: true };
    rig.onHoof = (k: number) => {
      const p = rig.root.position;
      this.onSound?.('hoof', p.x, p.y, p.z, 0.12 + 0.22 * k);
    };
    this.m.set(id, e);
    return e;
  }

  private remove(id: number, e: Entry): void {
    this.parent.remove(e.rig.root);
    // a dropped mesh dispatches dispose (three r0.187 frees its RenderObject only then; spec §13.1)
    e.rig.root.traverse((o) => o.dispatchEvent({ type: 'dispose' } as never));
    e.rig.dispose();
    if (this.m.get(id) === e) this.m.delete(id);
  }

  /**
   * A horse message (ev: cast | on | off | cancel | down; fail is the scene's toast). durMs: the cast's
   * time left. The position is the rider's drawn one (null: not drawn; the horse waits for frame()).
   */
  event(id: number, ev: string, why: string, now: number, durMs: number, at: HorseSample | null): void {
    let e = this.m.get(id);
    switch (ev) {
      case 'cast': {
        if (!e || e.leaving) e = this.make(id, now);
        e.casting = true;
        e.side = CAST_SIDE_M;
        if (at) e.yaw = at.yaw;
        e.rig.event('appear', now, durMs);
        this.onSound?.('horse_call', at?.x ?? 0, at?.y ?? 0, at?.z ?? 0, at ? 0.5 : 0);
        break;
      }
      case 'cancel':
        if (!e || e.mounted) break;
        e.casting = false;
        e.leaving = true;
        e.rig.event(why === 'hit' ? 'rear' : 'dismount', now);
        if (why === 'hit') e.rig.event('dismount', now + 700);
        break;
      case 'on':
        if (!e || e.leaving) e = this.make(id, now);
        e.casting = false;
        e.mounted = true;
        e.rig.event('mount', now);
        break;
      case 'down':
        if (!e) {
          if (!at) break;
          e = this.make(id, now);
          e.yaw = at.yaw;
        }
        e.mounted = false;
        e.casting = false;
        e.leaving = true;
        e.falling = true;
        e.rig.event('fall', now);
        if (at) this.onSound?.('horse_fall', at.x, at.y, at.z, 0.8);
        break;
    }
  }

  /** a hard hit on a rider: the horse stumbles */
  stumble(id: number, now: number): void {
    const e = this.m.get(id);
    if (e?.mounted) e.rig.event('stumble', now);
  }

  /**
   * One frame of a player's horse, after the rider's rig.update: places and animates the horse and seats the
   * rider. dist/inView: the camera distance (LOD) and whether the body is in view. Returns how far the
   * rider's head is lifted (m; the plate and the camera rise with it).
   */
  frame(id: number, rider: ActorRig, s: HorseSample, now: number, dist: number, inView: boolean): number {
    let e = this.m.get(id);
    if (s.mounted && (!e || e.leaving)) {
      e = this.make(id, now);
      e.mounted = true;
      e.yaw = s.yaw;
      e.rig.event('mount', now);
    } else if (e && e.mounted && !s.mounted && !e.falling) {
      e.mounted = false;
      e.leaving = true;
      e.rig.event('dismount', now);
    }
    if (!e) {
      rider.setSeat?.(null, s.yaw, now);
      return 0;
    }
    if (e.leaving && e.rig.done()) {
      this.remove(id, e);
      rider.setSeat?.(null, s.yaw, now);
      return 0;
    }
    const dt = Math.max(0, Math.min(0.1, (now - e.t) / 1000));
    e.t = now;
    const p = rider.root.position;
    const visible = rider.root.visible && (rider.lookOpacity ?? 1) > 0;
    e.rig.root.visible = visible;
    // a horse left behind stays where it was, its heading kept
    if (!e.leaving) {
      if (e.mounted) {
        e.side = Math.max(0, e.side - (CAST_SIDE_M * dt) / SLIDE_S);
        e.yaw = s.yaw;
      }
      const c = Math.cos(e.yaw), sn = Math.sin(e.yaw);
      // the rider's right (+X in model space) turned by the heading
      const ox = c * e.side, oz = -sn * e.side;
      const nx = p.x + ox, ny = p.y, nz = p.z + oz;
      if (e.fresh || !Number.isFinite(e.x)) {
        e.x = nx; e.y = ny; e.z = nz;
        e.fresh = false;
      }
      const k = dt > 0 ? Math.min(1, dt * 8) : 0;
      if (dt > 0) {
        const dh = Math.hypot(nx - e.x, nz - e.z);
        const v = dh / dt;
        e.speed += (Math.min(v, 30) - e.speed) * k;
        const vy = (ny - e.y) / dt;
        e.vy += (Math.max(-30, Math.min(30, vy)) - e.vy) * k;
        if (dh > 0.05) e.slope += (Math.atan2(ny - e.y, dh) - e.slope) * Math.min(1, dt * 4);
      }
      e.x = nx; e.y = ny; e.z = nz;
      e.rig.root.position.set(nx, ny, nz);
      const turn = dt > 0 ? wrapAngle(e.yaw - e.rig.root.rotation.y) / dt : 0;
      e.turn += (Math.max(-4, Math.min(4, turn)) - e.turn) * Math.min(1, dt * 6);
      e.rig.root.rotation.y = e.yaw;
    } else {
      e.speed *= Math.exp(-dt * 3);
      e.turn = 0;
      e.vy = 0;
    }
    if (rider.lookOpacity !== undefined) e.rig.setOpacity(rider.lookOpacity);
    e.rig.setDistance(dist, inView && visible);
    // off screen and not near: not drawn, its bones' matrices not updated (anim/lod.ts bodyDrawn; the seat reads
    // local matrices only)
    const drawn = bodyDrawn(inView, dist);
    e.rig.root.visible = visible && drawn;
    e.rig.root.matrixWorldAutoUpdate = drawn;
    e.rig.update({ nowMs: now, speed: e.speed, top: this.top(), turn: e.turn, vy: e.vy, onGround: s.onGround || !e.mounted, slope: e.slope });
    if (e.mounted && rider.setSeat) {
      e.rig.seat(this.seat);
      rider.setSeat(this.seat, e.yaw, now);
      return e.rig.seatRest[1] - RIDER_HIPS_Y;
    }
    rider.setSeat?.(null, s.yaw, now);
    return 0;
  }

  /** a hit flash on the horse (its rider was hit while riding) */
  flash(id: number, k: number): void {
    const e = this.m.get(id);
    if (e?.mounted) e.rig.flash(k);
  }

  /** the player is gone (left, or its rig was rebuilt as a summon) */
  drop(id: number): void {
    const e = this.m.get(id);
    if (e) this.remove(id, e);
    this.looks.delete(id);
  }

  /** the horses drawn (tests, the perf overlay) */
  get count(): number {
    return this.m.size;
  }

  clear(): void {
    for (const [id, e] of [...this.m]) this.remove(id, e);
  }
}
