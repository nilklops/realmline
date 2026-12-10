// The look's sun shadow (look-hq): one shadow map from the scene's sun, fitted round the camera's focus and
// snapped to its texels (no swimming), drawn once per frame. The lit bodies (Lambert) take it through the light as
// three does; the unlit voxel world (terrain, grass, props, buildings, scenery: its light is baked) takes it
// through sunShadow(), a node every such material multiplies its colour by. Far from the focus the factor fades to
// 1 (the baked light's own horizon shadows carry on).
//   高: 2048², ±48 m;  中: 2048², ±34 m (one size: a resized map left a GPU texture behind per switch);
//   低: none (the factor is 1, no shadow pass).
import * as THREE from 'three/webgpu';
import { materialColor } from 'three/tsl';
import { foliageFlatFactor } from './foliage';
import { Fn, select, texture, vec2, vec4, cameraPosition, clamp, cross, dFdx, dFdy, dot, float, length, mix, normalize, positionWorld, shadow, smoothstep, uniform, uv, vec3 } from 'three/tsl';
import type { Quality } from '../quality';

/** the light stands this far (m) up-sun of the box's centre; its box runs from LIGHT_NEAR_M to LIGHT_FAR_M along the light */
const LIGHT_AT_M = 200, LIGHT_NEAR_M = 1, LIGHT_FAR_M = 420, DEPTH_M = LIGHT_FAR_M - LIGHT_NEAR_M;

/**
 * The light box's near and far (m from the light) when everything lies between `lo` and `hi` metres above the
 * box's centre: a point of the box at height h sits (h − b·cos e) / sin e up-sun of the centre, b (within ±halfM)
 * its offset along the box's up axis and e the sun's elevation (sunY = sin e). 8 m steps, a 4 m margin, never
 * outside LIGHT_NEAR_M..LIGHT_FAR_M.
 */
export function lightSpan(sunY: number, halfM: number, lo: number, hi: number): [number, number] {
  const sin = Math.max(0.05, Math.min(1, sunY)), cos = Math.sqrt(1 - sin * sin);
  const up = (hi + halfM * cos) / sin, down = (lo - halfM * cos) / sin;
  const near = Math.max(LIGHT_NEAR_M, Math.floor((LIGHT_AT_M - up - 4) / 8) * 8);
  const far = Math.min(LIGHT_FAR_M, Math.ceil((LIGHT_AT_M - down + 4) / 8) * 8);
  return far - near < 16 ? [LIGHT_NEAR_M, LIGHT_FAR_M] : [near, far];
}

export interface SunKnobs { on: boolean; size: number; halfM: number }
export const SUN_Q: Record<Quality, SunKnobs> = {
  high: { on: true, size: 2048, halfM: 48 },
  mid: { on: true, size: 2048, halfM: 34 },
  low: { on: false, size: 2048, halfM: 30 },
};

type ShadowNode = ReturnType<typeof shadow>;

/** the scene whose sun the unlit materials read (the one scene drawn at a time: the war or the town) */
let current: LookSun | null = null;
/** how much of the baked light a shadowed surface keeps (its sky fill), and the fill's tint */
const SHADE = uniform(new THREE.Vector3(0.56, 0.59, 0.68));
/** the sun's colour over the baked light of sunlit faces (white; amber at golden hour) */
export const SUN_TINT = uniform(new THREE.Vector3(1, 1, 1));
/** the sky's fill on faces turned from the sun (white; cool blue at golden hour) */
export const SKY_FILL = uniform(new THREE.Vector3(1, 1, 1));
/** golden hour g (0..1): the sunlit faces warm, the shaded ones cool */
export function setSunGolden(g: number): void {
  SUN_TINT.value.set(1 + 0.18 * g, 1 - 0.02 * g, 1 - 0.24 * g);
  SKY_FILL.value.set(1 - 0.14 * g, 1 - 0.1 * g, 1 + 0.06 * g);
  SHADE.value.set(0.56 - 0.06 * g, 0.59 - 0.08 * g, 0.68 + 0.02 * g);
}
/** 0: the factor is 1 everywhere (低) */
const ON = uniform(0);
/** the radius (m) round the camera past which the factor fades to 1 */
const FADE_M = uniform(40);

/**
 * The map read until the light's own exists (and always on 低). It belongs to a 1×1 single-sample target: a depth
 * texture with no target takes the renderer's current sample count when a material is built (4: the canvas has
 * antialias), and on WebGPU three then declares it texture_depth_multisampled_2d with no sampler while the taps
 * still call textureSampleCompare. That WGSL does not compile, so every material with sunShade (terrain, grass,
 * props, scenery) was not drawn: the ground was missing and only the water sheet was left.
 */
export const SHADOW_PLACEHOLDER: THREE.DepthTexture = (() => {
  const rt = new THREE.RenderTarget(1, 1, { samples: 0, depthBuffer: true });
  const t = new THREE.DepthTexture(1, 1);
  t.compareFunction = THREE.LessEqualCompare;
  rt.depthTexture = t;
  return t;
})();
const placeholder = SHADOW_PLACEHOLDER;
/**
 * The shadow map read by hand. three's own ShadowNode cannot be shared into unlit materials (it drew nothing at all
 * when it was), so the light keeps its node for the lit bodies and these materials read the same depth map: the
 * light's shadow matrix (the same Matrix4 object, updated as the map is drawn) and its depth texture, 5 PCF taps.
 */
const SHADOW_TEX = texture(placeholder as unknown as THREE.Texture);
const SHADOW_MAT = uniform(new THREE.Matrix4());
const TEXEL = uniform(1 / 2048);
const BIAS = uniform(-0.00018);
let lookupNode: THREE.Node<'float'> | null = null;
function shadowLookup(): THREE.Node<'float'> {
  if (lookupNode) return lookupNode;
  const sp = SHADOW_MAT.mul(vec4(positionWorld, 1));
  const c = sp.xyz.div(sp.w);
  const uvc = vec2(c.x, c.y.oneMinus());
  const z = c.z.add(BIAS);
  const tap = (dx: number, dy: number) => SHADOW_TEX.sample(uvc.add(vec2(dx, dy).mul(TEXEL))).compare(z);
  const sum = tap(0, 0).add(tap(1, 0)).add(tap(-1, 0)).add(tap(0, 1)).add(tap(0, -1)).add(tap(0.7, 0.7)).add(tap(-0.7, -0.7)).add(tap(0.7, -0.7)).add(tap(-0.7, 0.7));
  const inside = uvc.x.greaterThan(0).and(uvc.x.lessThan(1)).and(uvc.y.greaterThan(0)).and(uvc.y.lessThan(1)).and(c.z.lessThan(1));
  const lit = select(inside, sum.div(9), float(1));
  // the shadow pass draws these materials too (three keeps their colourNode for its alpha): there the map is the
  // target being drawn, and reading it as well is a feedback loop (WebGPU rejects the whole pass, every frame)
  const perPass = Fn((builder: { material?: { isShadowPassMaterial?: boolean } | null }) => (shadowPass(builder.material) ? float(1) : lit));
  lookupNode = (perPass as unknown as () => THREE.Node<'float'>)();
  return lookupNode;
}

/** a material three draws the shadow map with (its override for the casters) */
export const shadowPass = (m: { isShadowPassMaterial?: boolean } | null | undefined): boolean => m?.isShadowPassMaterial === true;

/**
 * The sun's shadow as a colour factor for an unlit material: 1 in the sun, SHADE in its shadow. `lit` (0..1) is how
 * much of the surface's baked light is the sun's (a surface the bake already put in shadow is not darkened twice).
 */
export function sunShade(lit: THREE.Node<'float'> | number = 1): THREE.Node<'vec3'> {
  const s = shadowLookup();
  const fade = smoothstep(FADE_M.mul(0.75), FADE_M, length(positionWorld.sub(cameraPosition)));
  const k = mix(s, float(1), fade).mul(ON).add(float(1).sub(ON));
  const l = typeof lit === 'number' ? float(lit) : lit;
  return mix(vec3(1, 1, 1), mix(SHADE, SUN_TINT, k), l);
}

/** the unit vector toward the sun of the scene drawn (the flat-normal variant turns faces away from it) */
export const SUN_DIR = uniform(new THREE.Vector3(0, 1, 0));

/**
 * sunShade for a mesh without normals (the voxel props, buildings, scenery): a face turned away from the sun is
 * already dark in its baked colours, so only faces toward it take the shadow (the face normal from the screen
 * derivatives of its world position).
 */
export function sunShadeFlat(): THREE.Node<'vec3'> {
  const n = normalize(cross(dFdx(positionWorld), dFdy(positionWorld)));
  // the derivative normal faces the camera: a face seen from its front is the face itself
  const toCam = dot(n, cameraPosition.sub(positionWorld));
  const nf = n.mul(toCam.sign());
  return sunShade(smoothstep(0.0, 0.35, dot(nf, SUN_DIR)));
}

/**
 * The bodies' contact shadow: a soft dark disc under the feet (the blob of before, its edge faded), lighter when the
 * sun's real shadows are drawn (they carry the body's shape; this keeps the feet planted).
 */
export function contactShadowMaterial(opacity = 0.4): THREE.MeshBasicNodeMaterial {
  const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
  const r = length(uv().sub(0.5)).mul(2);
  m.colorNode = vec3(0.07, 0.085, 0.12);
  m.opacityNode = float(1).sub(smoothstep(0.15, 1.0, r)).pow(1.4).mul(mix(float(opacity * 1.25), float(opacity * 0.9), ON));
  m.name = 'contact-shadow';
  return m;
}

/** the vertex-coloured unlit material of the voxel models (town props, buildings), its colour (a tint) kept */
export function shadedBasic(): THREE.MeshBasicMaterial {
  const m = new THREE.MeshBasicNodeMaterial({ vertexColors: true });
  m.colorNode = materialColor.mul(sunShadeFlat()).mul(foliageFlatFactor());
  return m as unknown as THREE.MeshBasicMaterial;
}

/**
 * A mesh that opens every pass over the scene: it takes the sun's shadow (lit, receiveShadow) but draws nothing (one
 * zero-area triangle, no colour or depth writes) and sorts before everything (renderOrder).
 *
 * three draws the shadow map in the middle of the scene's pass, just before the first lit mesh that receives it, and
 * the unlit materials (terrain, grass, props: sunShade) read that map by hand with the light's matrix as it is when
 * each of them is drawn. While the camera moved, the light moved with it, so a mesh drawn before the first lit one
 * read the map of one light position with the matrix of the other: on WebGPU (the map's pass is submitted before the
 * scene's, so every mesh samples the new map) the meshes drawn earlier took the old matrix; on WebGL (in order) they
 * took the old map. Either way the shadows jumped for a frame while the camera turned, and the terrain's chunk-edge
 * skirts (in the map: it is drawn from the back faces) cast a grid of thin dark lines over flat ground. With this
 * drawn first the map is redrawn before any mesh reads it, and every mesh reads it with its own matrix.
 */
export function shadowOpener(): THREE.Mesh {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]), 3));
  const m = new THREE.MeshLambertNodeMaterial({ colorWrite: false, depthWrite: false, depthTest: false });
  m.name = 'shadow-opener';
  const o = new THREE.Mesh(g, m);
  o.name = 'shadow-opener';
  o.renderOrder = OPENER_ORDER;
  o.frustumCulled = false;
  o.receiveShadow = true;
  o.castShadow = false;
  // (LookSun.refresh marks every lit mesh as a caster: not this one)
  o.userData.noShadow = true;
  return o;
}
/** before the sky (−1) and everything else */
export const OPENER_ORDER = -1e9;

export class LookSun {
  readonly node: ShadowNode;
  private knobs: SunKnobs = SUN_Q.low;
  private readonly snap = new THREE.Vector3();
  private readonly m = new THREE.Matrix4();
  private readonly mi = new THREE.Matrix4();

  constructor(
    readonly renderer: THREE.WebGPURenderer,
    readonly light: THREE.DirectionalLight,
    /** the unit vector toward the sun */
    readonly dir: THREE.Vector3,
  ) {
    current = this;
    SUN_DIR.value.copy(dir);
    setSunGolden(0);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    const s = light.shadow;
    s.bias = -0.0004;
    s.normalBias = 0.02;
    s.radius = 2;
    this.node = shadow(light, s);
    s.shadowNode = this.node as unknown as THREE.Node;
    light.castShadow = false;
    // (a child of the light: wherever the light is in the scene, the opener is drawn with it)
    this.opener = shadowOpener();
    light.add(this.opener);
  }

  /**
   * Drawn first in every pass over the scene (see shadowOpener): three draws the sun's map when the first mesh that
   * takes it is drawn, and every mesh reads the map as it stands then.
   */
  readonly opener: THREE.Mesh;

  /** this scene's sun is the one the unlit materials read (a new scene takes over at its construction) */
  activate(): void {
    current = this;
    SUN_DIR.value.copy(this.dir);
  }

  /** a new sun direction (the open world's regions blend theirs) */
  setDir(x: number, y: number, z: number): void {
    this.dir.set(x, y, z).normalize();
    if (current === this) SUN_DIR.value.copy(this.dir);
  }

  /** objects under these roots cast (opaque meshes); every lit (Lambert) mesh of the scene casts and receives */
  readonly casters: THREE.Object3D[] = [];
  private tick = 0;
  /** marks casters and receivers; cheap enough every few frames (rigs, tiles and models come and go) */
  refresh(scene: THREE.Object3D, every = 20): void {
    if (!this.knobs.on || this.tick++ % every !== 0) return;
    const lit = (o: THREE.Object3D) => {
      const m = (o as THREE.Mesh).material as THREE.Material | undefined;
      if (!m || Array.isArray(m) || m.transparent) return false;
      return (m as THREE.MeshLambertMaterial).isMeshLambertMaterial === true || (m as THREE.MeshStandardMaterial).isMeshStandardMaterial === true;
    };
    scene.traverse((o) => {
      if (!(o as THREE.Mesh).isMesh || !lit(o)) return;
      // userData.noShadow: a lit mesh that takes the shadow but is kept out of the map (the crowd's far bodies)
      if (!o.userData.noShadow) o.castShadow = true;
      o.receiveShadow = true;
    });
    for (const r of this.casters)
      r.traverse((o) => {
        const m = (o as THREE.Mesh).material as THREE.Material | undefined;
        if ((o as THREE.Mesh).isMesh && m && !Array.isArray(m) && !m.transparent && !o.userData.noShadow) o.castShadow = true;
      });
  }

  /** the shadow box round the point the camera looks at, `ahead` of the halfM in front of it */
  follow(camera: THREE.Camera, ahead = 0.55): void {
    camera.getWorldDirection(this.fwd);
    this.fwd.y = 0;
    if (this.fwd.lengthSq() < 1e-6) this.fwd.set(0, 0, -1);
    this.fwd.normalize();
    if (this.knobs.on && this.every > 1) {
      // a held map keeps its light where it was drawn from
      if (this.heldFrames++ % this.every !== 0) {
        this.bind();
        return;
      }
      this.light.shadow.needsUpdate = true;
    }
    this.focus.copy(camera.position).addScaledVector(this.fwd, this.knobs.halfM * ahead);
    this.update(this.focus);
  }
  private readonly fwd = new THREE.Vector3();
  private readonly focus = new THREE.Vector3();

  /** bodies further than this (m) from the camera are not drawn into the map: past it the shadow has faded out (FADE_M) */
  get castM(): number {
    return this.knobs.on ? this.knobs.halfM * 0.95 + 2 : 0;
  }

  /** inside a building the sun's map is off (its walls and roof would shade the whole room) */
  setIndoor(inside: boolean): void {
    this.indoor = inside;
    ON.value = this.knobs.on && !inside ? 1 : 0;
  }
  private indoor = false;

  setQuality(q: Quality): void {
    const k = (this.knobs = SUN_Q[q]);
    ON.value = k.on && !this.indoor ? 1 : 0;
    FADE_M.value = k.halfM * 0.95;
    const s = this.light.shadow;
    // castShadow is never turned off again once on (three set the map up anew at each switch on, leaving the old one's
    // textures behind): 低 after a lit preset stops drawing the map and draws the bodies with no shadow instead
    if (k.on) this.light.castShadow = true;
    s.autoUpdate = k.on && this.every <= 1;
    s.intensity = k.on ? 1 : 0;
    // three's shadow node resizes its own target to mapSize (disposing the map here left a texture per switch)
    if (s.mapSize.x !== k.size) s.mapSize.set(k.size, k.size);
    const c = s.camera as THREE.OrthographicCamera;
    c.left = c.bottom = -k.halfM;
    c.right = c.top = k.halfM;
    c.near = LIGHT_NEAR_M;
    c.far = LIGHT_FAR_M;
    c.updateProjectionMatrix();
    s.bias = -0.0004;
    BIAS.value = -0.00018;
    this.depth = DEPTH_M;
  }

  /**
   * The map is redrawn every `n` frames (the frame governor, look/governor.ts): 1 is every frame. The light and its
   * matrix only move with the map, so a held map still lines up with the ground; a moving body's shadow lags it by
   * a frame.
   */
  setEvery(n: number): void {
    this.every = Math.max(1, Math.round(n));
    this.light.shadow.autoUpdate = this.knobs.on && this.every <= 1;
  }
  private every = 1;
  private heldFrames = 0;

  /** points the hand-read lookup at this light's map (its texture exists once three drew it the first time) */
  private bind(): void {
    const s = this.light.shadow;
    SHADOW_MAT.value = s.matrix;
    TEXEL.value = 1 / this.knobs.size;
    const dt = (s.map as THREE.RenderTarget | null)?.depthTexture;
    SHADOW_TEX.value = (this.knobs.on && dt ? dt : placeholder) as unknown as THREE.Texture;
  }

  /**
   * The heights (m) everything that casts or takes the shadow lies between (the ground's lowest point, the tallest
   * thing on its highest): the light's box is cut to them along the light, so it no longer runs 420 m through the
   * map and the casters far up-sun or down-sun of the view (terrain regions, mostly) are not drawn into the map.
   * Not set: the whole 1..420 m as before.
   */
  setHeights(minY: number, maxY: number): void {
    this.yMin = minY;
    this.yMax = maxY;
  }
  private yMin = 0;
  private yMax = -1;
  private depth = DEPTH_M;

  /** the shadow box round `focus` (where the camera looks), snapped to whole texels in the light's frame */
  update(focus: THREE.Vector3): void {
    this.bind();
    if (!this.knobs.on) return;
    const L = this.light;
    // light frame: z toward the sun
    this.m.lookAt(this.dir, new THREE.Vector3(0, 0, 0), Math.abs(this.dir.y) > 0.99 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0));
    this.mi.copy(this.m).invert();
    const texel = (2 * this.knobs.halfM) / this.knobs.size;
    this.snap.copy(focus).applyMatrix4(this.mi);
    this.snap.x = Math.round(this.snap.x / texel) * texel;
    this.snap.y = Math.round(this.snap.y / texel) * texel;
    this.snap.applyMatrix4(this.m);
    L.target.position.copy(this.snap);
    L.position.copy(this.snap).addScaledVector(this.dir, LIGHT_AT_M);
    L.target.updateMatrixWorld();
    L.updateMatrixWorld();
    if (this.yMax <= this.yMin) return;
    const [near, far] = lightSpan(this.dir.y, this.knobs.halfM, this.yMin - this.snap.y, this.yMax - this.snap.y);
    const c = L.shadow.camera as THREE.OrthographicCamera;
    if (near === c.near && far === c.far) return;
    c.near = near;
    c.far = far;
    c.updateProjectionMatrix();
    // the biases are in depth-buffer units: the same distance in metres as over the full span
    this.depth = far - near;
    L.shadow.bias = (-0.0004 * DEPTH_M) / this.depth;
    BIAS.value = (-0.00018 * DEPTH_M) / this.depth;
  }

  dispose(): void {
    if (current === this) current = null;
    this.light.shadow.map?.dispose();
    this.light.remove(this.opener);
    this.opener.geometry.dispose();
    (this.opener.material as THREE.Material).dispose();
  }
}
