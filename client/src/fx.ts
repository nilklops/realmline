// Short-lived effects at a point or along a line, spawned from 'cast'
// messages: fire bursts and rings, lightning pillars and lines, poison and
// blind clouds, the war spirit's dark aura rings, the column of light of a
// summon (and its unsummon). Each effect owns its geometry and material and frees them
// when it expires (or in dispose()).
import * as THREE from 'three/webgpu';
import type { SkillDef } from './master';
import { SKILL_FX } from './elemfx';
import { skillTint } from './projectiles';
import { abs, cameraPosition, float, floor, fract, length, materialColor, materialOpacity, normalView, positionLocal, positionWorld, pow, sin, smoothstep, time, vec4 } from 'three/tsl';

function lookBolt(mat: THREE.MeshBasicMaterial): void {
  const m = mat as unknown as THREE.MeshBasicNodeMaterial;
  m.blending = THREE.AdditiveBlending;
  m.side = THREE.DoubleSide;
  const core = pow(abs(normalView.z), 1.5);
  const band = floor(fract(positionLocal.y.mul(0.35).sub(time.mul(9))).mul(3)).div(3).mul(0.35).add(0.65);
  const flick = sin(time.mul(53)).mul(0.15).add(0.85);
  const near = smoothstep(2.5, 7, length(positionWorld.sub(cameraPosition)));
  m.colorNode = vec4(materialColor.mul(core.mul(3.2).add(0.3)).mul(band).mul(flick), 1);
  m.opacityNode = materialOpacity.mul(near).mul(float(0.85));
}

export { skillTint };

export type FxKind = 'fireBurst' | 'lightningPillar' | 'lightningLine' | 'poisonCloud' | 'blindCloud' | 'flameRing' | 'darkRing' | 'summonFlash' | 'healSpring';

const FX_KINDS: ReadonlySet<string> = new Set<FxKind>(['fireBurst', 'lightningPillar', 'lightningLine', 'poisonCloud', 'blindCloud', 'flameRing', 'darkRing', 'summonFlash', 'healSpring']);

/** at most this many effect meshes live at once; a further add frees the oldest (M3 decision 1) */
export const FX_MAX_LIVE = 4;
/** the healer's springs (6 s pools) are kept apart from that cap, at most this many */
export const FX_MAX_SPRINGS = 3;

/** the dark aura's ring colour (a near-black violet) */
export const DARK_RING_COLOUR = '#1c0b2e';

/** a skill's legacy effect: its SKILL_FX area when that is one of the FxKinds, the dark aura's ring, else null */
export function fxFor(sk: SkillDef): FxKind | null {
  if (sk.id === 'dark_aura') return 'darkRing';
  const area = SKILL_FX[sk.id]?.area;
  return area && FX_KINDS.has(area) ? (area as FxKind) : null;
}

/** shortest an effect stays up (ms) */
export const FX_MIN_MS = 400;

export interface FxSpec {
  kind: FxKind;
  x: number;
  y: number;
  z: number;
  /** facing for lines (0 faces -Z) */
  yaw: number;
  radius: number;
  /** lines only */
  length: number;
  /** cones only (degrees; 0 = not a cone) */
  angleDeg: number;
  /** when it appears and how long it stays (ms, the layer's clock) */
  start: number;
  duration: number;
  colour: string;
  /** where it is now (a channel's ring moves with its caster); null keeps the last place */
  follow?: () => [number, number, number] | null;
}

/** the effect a cast produces, or null: starts when Startup ends, lasts the Active window (at least FX_MIN_MS) */
export function fxSpecForCast(sk: SkillDef, at: { x: number; y: number; z: number; yaw: number }, t0: number): FxSpec | null {
  const kind = fxFor(sk);
  if (!kind) return null;
  const colour = kind === 'poisonCloud' ? '#8de06a' : kind === 'blindCloud' ? '#07070d' : kind === 'darkRing' ? DARK_RING_COLOUR : kind === 'healSpring' ? '#9ff07a' : skillTint(sk);
  const cone = sk.geometry === 'cone';
  return {
    kind,
    ...at,
    // a cone's reach is its range (its radius is 0)
    radius: cone ? sk.range_m : sk.radius_or_half_width_m,
    length: sk.range_m,
    angleDeg: cone ? sk.angle_deg : 0,
    start: t0 + sk.startup_ms,
    // a zone (the healer's spring) stays for its ticks
    duration: Math.max(FX_MIN_MS, (sk.zone_ticks ?? 0) > 1 ? (sk.zone_ticks ?? 0) * (sk.zone_tick_ms ?? 0) : sk.active_ms),
    colour,
  };
}

/**
 * What a running channel's ring does this frame: 'drop' the channel when its caster is gone, hidden or
 * dead (its off message may never come: the server culls it by distance), 'wait' before the next pulse,
 * else 'pulse'.
 */
export function channelPulseDue(next: number, now: number, caster: { visible: boolean; dead: boolean } | null): 'drop' | 'wait' | 'pulse' {
  if (!caster || !caster.visible || caster.dead) return 'drop';
  return now < next ? 'wait' : 'pulse';
}

/** one pulse of a running channel (the dark aura's ring every channel_tick_ms), moving with its caster */
export function channelPulse(sk: SkillDef, at: [number, number, number], now: number, follow: () => [number, number, number] | null): FxSpec {
  return {
    kind: 'darkRing', x: at[0], y: at[1], z: at[2], yaw: 0, radius: sk.radius_or_half_width_m, length: 0, angleDeg: 0,
    start: now, duration: 900, colour: DARK_RING_COLOUR, follow,
  };
}

/**
 * The column of light and ring on the ground at a summon's moments: becoming the summon (tall, pale
 * violet), the unsummon wind-up (a thinner violet column for the wind-up) and back on foot (shorter, in
 * the team colour).
 */
export function summonFlash(x: number, y: number, z: number, team: number, moment: 'summon' | 'unsummon' | 'back', now: number, follow?: () => [number, number, number] | null): FxSpec[] {
  const colour = moment === 'back' ? (team === 0 ? '#7fb2ff' : '#ff9a7c') : moment === 'unsummon' ? '#a58cff' : '#c9b6ff';
  const base = { x, y, z, yaw: 0, angleDeg: 0, start: now, colour, follow };
  const [r, len, ms, ring, ringMs] = moment === 'summon' ? [1.6, 9, 1100, 3.2, 900] : moment === 'unsummon' ? [1.0, 5, 1000, 2.4, 1000] : [1.1, 5, 800, 2, 600];
  return [
    { ...base, kind: 'summonFlash', radius: r, length: len, duration: ms },
    { ...base, kind: 'flameRing', radius: ring, length: 0, duration: ringMs },
  ];
}

interface Live {
  spec: FxSpec;
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  base: number;
}

export class FxLayer {
  readonly group = new THREE.Group();
  private items: Live[] = [];

  get count(): number {
    return this.items.length;
  }

  add(spec: FxSpec): void {
    const spring = spec.kind === 'healSpring';
    const same = this.items.filter((it) => (it.spec.kind === 'healSpring') === spring);
    if (same.length >= (spring ? FX_MAX_SPRINGS : FX_MAX_LIVE)) {
      const old = same[0];
      this.free(old);
      this.items.splice(this.items.indexOf(old), 1);
    }
    const mat = (spec.kind === 'lightningPillar'
      ? new THREE.MeshBasicNodeMaterial({ color: spec.colour, transparent: true, opacity: 0, depthWrite: false })
      : new THREE.MeshBasicMaterial({ color: spec.colour, transparent: true, opacity: 0, depthWrite: false })) as THREE.MeshBasicMaterial;
    let geo: THREE.BufferGeometry;
    const r = Math.max(0.3, spec.radius);
    let base = r;
    switch (spec.kind) {
      case 'fireBurst':
        if (spec.angleDeg > 0) {
          // a flat fan of flame in front of the caster, centred on -Z (turned by yaw below)
          const half = (spec.angleDeg * Math.PI) / 360;
          geo = new THREE.CircleGeometry(1, 24, Math.PI / 2 - half, half * 2).rotateX(-Math.PI / 2);
          mat.side = THREE.DoubleSide;
        } else geo = new THREE.SphereGeometry(1, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2);
        break;
      case 'blindCloud':
        geo = new THREE.SphereGeometry(1, 20, 14);
        break;
      case 'flameRing':
        geo = new THREE.TorusGeometry(1, 0.08, 6, 32).rotateX(Math.PI / 2);
        break;
      case 'healSpring':
        // a pale green pool: a soft disc with a bright rim (vertex colours: dim inside, full at the edge), on the ground
        geo = new THREE.RingGeometry(0, 1, 48, 6).rotateX(-Math.PI / 2);
        {
          const pos = geo.getAttribute('position'), col = new Float32Array(pos.count * 3);
          for (let i = 0; i < pos.count; i++) {
            const r = Math.hypot(pos.getX(i), pos.getZ(i));
            const v = 0.3 + 0.7 * Math.max(0, (r - 0.78) / 0.22) ** 2;
            col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = v;
          }
          geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
        }
        mat.vertexColors = true;
        mat.side = THREE.DoubleSide;
        mat.blending = THREE.AdditiveBlending;
        break;
      case 'darkRing':
        // a wide dark band on the ground, its outer edge at the radius
        geo = new THREE.RingGeometry(0.78, 1, 48, 1).rotateX(-Math.PI / 2);
        mat.side = THREE.DoubleSide;
        break;
      case 'summonFlash':
        geo = new THREE.CylinderGeometry(1, 1, 1, 20, 1, true).translate(0, 0.5, 0);
        mat.side = THREE.DoubleSide;
        mat.blending = THREE.AdditiveBlending;
        break;
      case 'lightningPillar':
        geo = new THREE.CylinderGeometry(1, 1, 30, 12, 1, true).translate(0, 15, 0);
        // look-hq: a thin hot core (bloom gives its glow) rather than a 1.2 m wide pale slab
        base = Math.min(0.6, r * 0.3) * 0.4;
        // look-hq: an additive bolt, brightest down its core and fading at its edges (not a flat white slab), flickering
        // bands, faded near the camera so it never veils the view
        lookBolt(mat);
        break;
      case 'lightningLine':
        geo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0, -0.5);
        break;
      default:
        geo = new THREE.SphereGeometry(1, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2);
    }
    const mesh = new THREE.Mesh(geo, mat);
    mesh.visible = false;
    mesh.renderOrder = 3;
    mesh.position.set(spec.x, spec.y, spec.z);
    // yaw 0 faces -Z; rotation.y = yaw turns -Z to (-sin, -cos), as the telegraph rects do
    if (spec.kind === 'lightningLine') mesh.position.y = spec.y + 1.2;
    if (spec.kind === 'darkRing' || spec.kind === 'healSpring') mesh.position.y = spec.y + 0.12;
    if (spec.kind === 'lightningLine' || spec.angleDeg > 0) {
      mesh.rotation.y = spec.yaw;
      if (spec.angleDeg > 0) mesh.position.y = spec.y + 0.3;
    }
    this.group.add(mesh);
    this.items.push({ spec, mesh, mat, base });
  }

  update(now: number): void {
    for (let i = this.items.length - 1; i >= 0; i--) {
      const it = this.items[i];
      const e = now - it.spec.start;
      if (e > it.spec.duration) {
        this.free(it);
        this.items.splice(i, 1);
        continue;
      }
      if (e < 0) continue;
      const k = e / it.spec.duration;
      const m = it.mesh, s = it.spec;
      m.visible = true;
      const f = s.follow?.();
      if (f) m.position.set(f[0], f[1] + (s.kind === 'darkRing' ? 0.12 : 0), f[2]);
      switch (s.kind) {
        case 'fireBurst':
          if (s.angleDeg > 0) {
            m.scale.setScalar(it.base * (0.3 + 0.7 * Math.min(1, k * 3)));
            it.mat.opacity = 0.6 * (1 - k * 0.8);
            break;
          }
          m.scale.setScalar(it.base * (0.3 + 0.7 * Math.min(1, k * 3)));
          it.mat.opacity = 0.55 * (1 - k);
          break;
        case 'flameRing':
          m.scale.set(it.base * (0.4 + 0.6 * Math.min(1, k * 4)), 1, it.base * (0.4 + 0.6 * Math.min(1, k * 4)));
          it.mat.opacity = 0.8 * (1 - k * 0.7);
          break;
        case 'lightningPillar': {
          const w = it.base * (0.6 + 0.4 * Math.abs(Math.sin(e / 35)));
          m.scale.set(w, 1, w);
          it.mat.opacity = 0.9 * (1 - k);
          break;
        }
        case 'lightningLine':
          m.scale.set(0.1 + 0.15 * Math.abs(Math.sin(e / 30)), 0.1 + 0.15 * Math.abs(Math.sin(e / 45)), s.length);
          it.mat.opacity = 0.9 * (1 - k);
          break;
        case 'darkRing': {
          // swells out to the radius fast, then thins away
          const g = it.base * (0.25 + 0.75 * Math.min(1, k * 3.5));
          m.scale.set(g, 1, g);
          it.mat.opacity = 0.78 * Math.min(1, (1 - k) * 2.5);
          break;
        }
        case 'healSpring': {
          // wells up fast, breathes while it lasts, fades out at the end
          m.scale.set(it.base * Math.min(1, 0.3 + k * 12), 1, it.base * Math.min(1, 0.3 + k * 12));
          it.mat.opacity = (0.75 + 0.2 * Math.sin(e / 160)) * Math.min(1, (1 - k) * 8);
          break;
        }
        case 'summonFlash': {
          // a column of light: thin and tall at once, widening and fading
          const w = it.base * (0.35 + 0.65 * Math.min(1, k * 2));
          m.scale.set(w, s.length * (0.6 + 0.4 * Math.min(1, k * 5)), w);
          it.mat.opacity = 0.75 * (1 - k);
          break;
        }
        case 'blindCloud':
          m.scale.setScalar(it.base * (0.6 + 0.4 * Math.min(1, k * 4)));
          it.mat.opacity = 0.7 * Math.min(1, (1 - k) * 4);
          break;
        default:
          // clouds swell, hold and thin out
          m.scale.setScalar(it.base * (0.6 + 0.4 * Math.min(1, k * 4)));
          it.mat.opacity = 0.4 * Math.min(1, (1 - k) * 2);
      }
    }
  }

  private free(it: Live): void {
    this.group.remove(it.mesh);
    it.mesh.geometry.dispose();
    it.mat.dispose();
  }

  dispose(): void {
    for (const it of this.items) this.free(it);
    this.items = [];
  }
}
