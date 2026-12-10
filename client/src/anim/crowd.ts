// The crowd batch (perf, 2026-12-09): every infantry body of a scene drawn with one draw call per model instead of
// one per body. A SkinRig keeps its own skeleton, mixer and planner (the pose is exactly the one its own SkinnedMesh
// would show); the batch copies each drawn body's bone matrices (world space) into one row of a float texture, and
// one instanced mesh per model geometry skins its vertices from that row in the vertex shader (the rigs' weights
// are rigid: one bone per vertex). The material is the bodies' own (look/chars.ts: Lambert + team rim), with the hit
// flash and the look opacity (stealth, the dead fade) per instance. The casters' glowing staff heads and their halos
// are batched the same way (one instanced mesh per glow model, one for every halo), and so are the contact
// shadows under the feet (BlobShadows). A rig the batch draws hides its own meshes (SkinRig.setBatched).
import * as THREE from 'three/webgpu';
import { Fn, attribute, cameraProjectionMatrix, cameraViewMatrix, int, ivec2, mat4, normalLocal, positionLocal, texture, textureLoad, uv, vec3, vec4 } from 'three/tsl';
import { haloTexture } from '../actors';
import { FLASH_RGB } from '../hitfx';
import { charMaterial } from '../look/chars';
import { contactShadowMaterial } from '../look/sun';

/** the most bones a batched body has (INFANTRY_BONES: 25); a row of the bone texture holds this many 4×4 matrices */
export const CROWD_BONES = 25;
/** a row: the bones' matrices in the mesh's space, then the mesh's world matrix */
const ROW_TEXELS = (CROWD_BONES + 1) * 4;
/** the halo sprite's own opacity at full look (skinrig.ts) */
const HALO_OPACITY = 0.6;

/** what the batch reads from a body (SkinRig implements it) */
export interface CrowdBody {
  /** the team the model is painted for (the rim's tint) */
  readonly paintTeam: number;
  /** the shown skin geometry (fine or coarse; shared by every body of the model) */
  readonly skinGeometry: THREE.BufferGeometry;
  readonly boneCount: number;
  /**
   * writes the pose: bone i in the mesh's space (× its inverse bind matrix) at out[off + 16·i] when a bone moved
   * since the last call or `fresh` (the row is new to this body), and the mesh's world matrix at
   * out[off + 16·boneCount], every call
   */
  writeBones(out: Float32Array, off: number, fresh: boolean): void;
  /** the row the batch gave this body (the batch's own bookkeeping; −1: none) */
  crowdRow: number;
  /** the hit flash's strength now (0: none) */
  readonly flashK: number;
  /** the look opacity (1: opaque) */
  readonly lookOpacity: number;
  /**
   * the glowing staff head: its geometry, the weapon bone's world matrix, the halo's point there and colour; solid:
   * the batch draws the glow (a faded body draws its own, with its opacity); null: none shown
   */
  glowInfo(): { geo: THREE.BufferGeometry; world: THREE.Matrix4; at: readonly [number, number, number]; colour: THREE.Color; scale: number; solid: boolean } | null;
}

/** the bucket a body goes into: one draw call each (and one more in the sun's shadow pass when it casts) */
export function bucketKey(geometryId: number, cast: boolean, opaque: boolean): string {
  return `${geometryId}:${cast ? 'c' : 'n'}${opaque ? 'o' : 't'}`;
}

/** the next capacity (a power of two, at least `min`) that holds n */
export function growCap(n: number, min = 64): number {
  let c = min;
  while (c < n) c *= 2;
  return c;
}

interface Bucket {
  mesh: THREE.Mesh;
  inst: THREE.InstancedBufferAttribute;
  n: number;
  used: number;
}

interface GlowBucket {
  mesh: THREE.InstancedMesh;
  n: number;
}

const v3 = new THREE.Vector3();

export class CrowdBatch {
  readonly group = new THREE.Group();
  /** after end(): bodies drawn by the batch, its draw calls (meshes with at least one instance), halos */
  readonly stats = { bodies: 0, draws: 0, halos: 0 };
  private cap = 64;
  private data = new Float32Array(this.cap * ROW_TEXELS * 4);
  private tex: THREE.DataTexture;
  private readonly texNode: ReturnType<typeof texture>;
  /** rows ever handed out, the body of each (null: free) and the frame it was last drawn in */
  private rows = 0;
  private rowBody: (CrowdBody | null)[] = [];
  private rowFrame: number[] = [];
  private readonly freeRows: number[] = [];
  private live = 0;
  private frame = 0;
  private readonly buckets = new Map<string, Bucket>();
  private readonly glows = new Map<number, GlowBucket>();
  private readonly mats = new Map<string, THREE.Material>();
  private readonly glowMat = new THREE.MeshBasicMaterial({ vertexColors: true });
  private halo: THREE.Mesh | null = null;
  private haloInst: THREE.InstancedBufferAttribute | null = null;
  private haloCol: THREE.InstancedBufferAttribute | null = null;
  private haloN = 0;

  constructor() {
    this.group.name = 'crowd';
    this.group.matrixAutoUpdate = false;
    this.tex = this.makeTexture(this.cap);
    this.texNode = textureLoad(this.tex);
  }

  private makeTexture(cap: number): THREE.DataTexture {
    const t = new THREE.DataTexture(this.data, ROW_TEXELS, cap, THREE.RGBAFormat, THREE.FloatType);
    t.minFilter = t.magFilter = THREE.NearestFilter;
    t.generateMipmaps = false;
    t.needsUpdate = true;
    return t;
  }

  /** the bodies' material for a team: look/chars.ts with the skinning from the bone texture, the flash and the opacity per instance */
  private material(team: number, opaque: boolean): THREE.Material {
    const key = `${team}:${opaque ? 'o' : 't'}`;
    let m = this.mats.get(key);
    if (m) return m;
    const mat = charMaterial(team) as unknown as THREE.MeshLambertNodeMaterial;
    const inst = attribute('aInst', 'vec4');
    const rim = mat.emissiveNode!;
    mat.emissiveNode = (rim as THREE.Node<'vec3'>).add(vec3(...FLASH_RGB).mul(inst.y));
    const tex = this.texNode;
    mat.positionNode = Fn(() => {
      const row = int(inst.x);
      const col = int(attribute('skinIndex', 'uvec4').x).mul(4);
      const at = (c: THREE.Node<'int'>, k: number) => tex.load(ivec2(c.add(k), row)) as unknown as THREE.Node<'vec4'>;
      const pose = mat4(at(col, 0), at(col, 1), at(col, 2), at(col, 3));
      const world = int(CROWD_BONES * 4);
      const bone = mat4(at(world, 0), at(world, 1), at(world, 2), at(world, 3)).mul(pose).toVar();
      normalLocal.assign(bone.mul(vec4(normalLocal, 0)).xyz);
      return bone.mul(vec4(positionLocal, 1)).xyz;
    })();
    if (!opaque) {
      mat.transparent = true;
      mat.depthWrite = false;
      mat.opacityNode = inst.z;
    }
    mat.name = `crowd-${key}`;
    m = mat as unknown as THREE.Material;
    this.mats.set(key, m);
    return m;
  }

  private bucket(body: CrowdBody, cast: boolean, opaque: boolean): Bucket {
    const src = body.skinGeometry;
    const key = bucketKey(src.id, cast, opaque);
    let b = this.buckets.get(key);
    if (b) return b;
    // the model's own attributes (shared GPU buffers), plus the per-instance row / flash / opacity
    const geo = new THREE.BufferGeometry();
    for (const name of ['position', 'color', 'normal', 'skinIndex']) geo.setAttribute(name, src.getAttribute(name));
    geo.setIndex(src.getIndex());
    const inst = new THREE.InstancedBufferAttribute(new Float32Array(16 * 4), 4);
    inst.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aInst', inst);
    const mesh = new THREE.Mesh(geo, this.material(body.paintTeam, opaque));
    mesh.name = `crowd-${key}`;
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.castShadow = cast;
    mesh.receiveShadow = true;
    // the sun marks every lit mesh a caster (LookSun.refresh): not the far bodies'
    mesh.userData.noShadow = !cast;
    if (!opaque) mesh.renderOrder = 1;
    (mesh as unknown as { count: number }).count = 0;
    mesh.visible = false;
    this.group.add(mesh);
    b = { mesh, inst, n: 0, used: this.frame };
    this.buckets.set(key, b);
    return b;
  }

  private glowBucket(geo: THREE.BufferGeometry): GlowBucket {
    let g = this.glows.get(geo.id);
    if (g) return g;
    const mesh = new THREE.InstancedMesh(geo, this.glowMat, 16);
    mesh.name = 'crowd-glow';
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.count = 0;
    mesh.visible = false;
    this.group.add(mesh);
    g = { mesh, n: 0 };
    this.glows.set(geo.id, g);
    return g;
  }

  /** the halos: one instanced camera-facing quad (the rigs' own are THREE.Sprite, additive) */
  private haloMesh(): THREE.Mesh {
    if (this.halo) return this.halo;
    const geo = new THREE.PlaneGeometry(1, 1);
    this.haloInst = new THREE.InstancedBufferAttribute(new Float32Array(16 * 4), 4);
    this.haloInst.setUsage(THREE.DynamicDrawUsage);
    this.haloCol = new THREE.InstancedBufferAttribute(new Float32Array(16 * 4), 4);
    this.haloCol.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aHalo', this.haloInst);
    geo.setAttribute('aHaloCol', this.haloCol);
    const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    const h = attribute('aHalo', 'vec4'), c = attribute('aHaloCol', 'vec4');
    const view = cameraViewMatrix.mul(vec4(h.xyz, 1));
    mat.vertexNode = cameraProjectionMatrix.mul(vec4(view.xy.add(positionLocal.xy.mul(h.w)), view.z, view.w));
    const map = texture(haloTexture(), uv());
    mat.colorNode = map.rgb.mul(c.rgb);
    mat.opacityNode = map.a.mul(c.a);
    mat.name = 'crowd-halo';
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'crowd-halo';
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    (mesh as unknown as { count: number }).count = 0;
    mesh.visible = false;
    this.group.add(mesh);
    this.halo = mesh;
    return mesh;
  }

  /** starts a frame: no body is in the batch */
  begin(): void {
    this.frame++;
    this.live = 0;
    this.haloN = 0;
    for (const b of this.buckets.values()) b.n = 0;
    for (const g of this.glows.values()) g.n = 0;
  }

  /** whether the batch can draw this body (its skeleton fits a row) */
  fits(body: CrowdBody): boolean {
    return body.boneCount <= CROWD_BONES;
  }

  /**
   * one body this frame; cast: whether it is drawn into the sun's shadow map; opacity: in place of the body's own
   * look opacity (the warm-up draws every model faded once)
   */
  add(body: CrowdBody, cast: boolean, opacity?: number): void {
    // a body keeps its row from frame to frame: a pose that did not change is not written again
    let row = body.crowdRow, fresh = false;
    if (row < 0 || this.rowBody[row] !== body) {
      fresh = true;
      row = this.freeRows.length ? this.freeRows.pop()! : this.rows++;
      if (row >= this.cap) this.grow(row + 1);
      this.rowBody[row] = body;
      body.crowdRow = row;
    }
    this.rowFrame[row] = this.frame;
    this.live++;
    body.writeBones(this.data, row * ROW_TEXELS * 4, fresh);
    const op = opacity ?? body.lookOpacity;
    const b = this.bucket(body, cast, op >= 1);
    if (b.n * 4 >= b.inst.array.length) {
      const next = new THREE.InstancedBufferAttribute(new Float32Array(growCap(b.n + 1, 16) * 2 * 4), 4);
      next.setUsage(THREE.DynamicDrawUsage);
      (next.array as Float32Array).set(b.inst.array as Float32Array);
      b.mesh.geometry.setAttribute('aInst', next);
      b.inst = next;
    }
    const a = b.inst.array as Float32Array, o = b.n * 4;
    a[o] = row;
    a[o + 1] = body.flashK;
    a[o + 2] = op;
    a[o + 3] = 0;
    b.n++;
    const g = body.glowInfo();
    if (!g) return;
    if (g.solid) {
      const gb = this.glowBucket(g.geo);
      if (gb.n >= gb.mesh.instanceMatrix.count) this.growGlow(gb, g.geo);
      g.world.toArray(gb.mesh.instanceMatrix.array, gb.n * 16);
      gb.n++;
    }
    this.haloMesh();
    if (this.haloN * 4 >= this.haloInst!.array.length) this.growHalo();
    const hi = this.haloInst!.array as Float32Array, hc = this.haloCol!.array as Float32Array, ho = this.haloN * 4;
    v3.set(g.at[0], g.at[1], g.at[2]).applyMatrix4(g.world);
    hi[ho] = v3.x;
    hi[ho + 1] = v3.y;
    hi[ho + 2] = v3.z;
    hi[ho + 3] = g.scale;
    hc[ho] = g.colour.r;
    hc[ho + 1] = g.colour.g;
    hc[ho + 2] = g.colour.b;
    hc[ho + 3] = HALO_OPACITY * op;
    this.haloN++;
  }

  private grow(n: number): void {
    const cap = growCap(n, this.cap * 2);
    const data = new Float32Array(cap * ROW_TEXELS * 4);
    data.set(this.data);
    this.data = data;
    this.cap = cap;
    // a new texture of the new size; the materials read it through the one texture node
    const old = this.tex;
    this.tex = this.makeTexture(cap);
    this.texNode.value = this.tex;
    old.dispose();
  }

  private growGlow(gb: GlowBucket, geo: THREE.BufferGeometry): void {
    const old = gb.mesh;
    const mesh = new THREE.InstancedMesh(geo, this.glowMat, growCap(gb.n + 1, 16) * 2);
    mesh.name = old.name;
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    (mesh.instanceMatrix.array as Float32Array).set(old.instanceMatrix.array as Float32Array);
    this.group.remove(old);
    old.dispose();
    this.group.add(mesh);
    gb.mesh = mesh;
  }

  private growHalo(): void {
    const geo = this.halo!.geometry;
    for (const name of ['aHalo', 'aHaloCol'] as const) {
      const prev = geo.getAttribute(name) as THREE.InstancedBufferAttribute;
      const next = new THREE.InstancedBufferAttribute(new Float32Array(prev.array.length * 2), 4);
      next.setUsage(THREE.DynamicDrawUsage);
      (next.array as Float32Array).set(prev.array as Float32Array);
      geo.setAttribute(name, next);
      if (name === 'aHalo') this.haloInst = next;
      else this.haloCol = next;
    }
  }

  /** ends the frame: the instance counts and the GPU uploads */
  end(): void {
    let draws = 0;
    for (const b of this.buckets.values()) {
      (b.mesh as unknown as { count: number }).count = b.n;
      b.mesh.visible = b.n > 0;
      if (b.n > 0) {
        b.inst.needsUpdate = true;
        b.used = this.frame;
        draws++;
      }
    }
    for (const g of this.glows.values()) {
      g.mesh.count = g.n;
      g.mesh.visible = g.n > 0;
      if (g.n > 0) {
        g.mesh.instanceMatrix.needsUpdate = true;
        draws++;
      }
    }
    if (this.halo) {
      (this.halo as unknown as { count: number }).count = this.haloN;
      this.halo.visible = this.haloN > 0;
      if (this.haloN > 0) {
        this.haloInst!.needsUpdate = true;
        this.haloCol!.needsUpdate = true;
        draws++;
      }
    }
    // the rows of bodies that were not drawn this frame are free again
    for (let r = 0; r < this.rows; r++)
      if (this.rowBody[r] && this.rowFrame[r] !== this.frame) {
        this.rowBody[r] = null;
        this.freeRows.push(r);
      }
    if (this.live > 0) this.tex.needsUpdate = true;
    this.stats.bodies = this.live;
    this.stats.draws = draws;
    this.stats.halos = this.haloN;
  }

  dispose(): void {
    for (const b of this.buckets.values()) {
      // the model's attributes are shared with the rigs: only the per-instance one is this bucket's
      const g = b.mesh.geometry;
      for (const name of ['position', 'color', 'normal', 'skinIndex']) g.deleteAttribute(name);
      g.setIndex(null);
      g.dispose();
    }
    this.buckets.clear();
    for (const g of this.glows.values()) g.mesh.dispose();
    this.glows.clear();
    for (const m of this.mats.values()) m.dispose();
    this.mats.clear();
    this.glowMat.dispose();
    if (this.halo) {
      this.halo.geometry.dispose();
      (this.halo.material as THREE.Material).dispose();
    }
    this.tex.dispose();
    this.group.clear();
  }
}

/**
 * The contact shadows under every body's feet as one instanced mesh. A rig still owns its `shadow` mesh (position,
 * facing, scale and visibility are set there as before); it is kept out of the scene, and each frame the shown
 * ones are copied here.
 */
export class BlobShadows {
  readonly mesh: THREE.InstancedMesh;
  private readonly geo = new THREE.CircleGeometry(0.5, 16).rotateX(-Math.PI / 2);
  private readonly mat = contactShadowMaterial();
  private n = 0;
  private parent: THREE.Object3D | null = null;

  constructor(cap = 256) {
    this.mesh = this.make(cap);
  }

  private make(cap: number): THREE.InstancedMesh {
    const m = new THREE.InstancedMesh(this.geo, this.mat, cap);
    m.name = 'contact-shadows';
    m.renderOrder = 2;
    m.frustumCulled = false;
    m.matrixAutoUpdate = false;
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.count = 0;
    return m;
  }

  /** the instanced mesh goes under `parent` (the scene) */
  attach(parent: THREE.Object3D): void {
    this.parent = parent;
    parent.add(this.mesh);
  }

  begin(): void {
    this.n = 0;
  }

  /** a rig's shadow mesh: taken out of the scene graph (once), drawn here when it is visible */
  add(shadow: THREE.Object3D): void {
    if (shadow.parent) shadow.parent.remove(shadow);
    if (!shadow.visible) return;
    if (this.n >= this.mesh.instanceMatrix.count) this.grow();
    shadow.updateMatrix();
    shadow.matrix.toArray(this.mesh.instanceMatrix.array, this.n * 16);
    this.n++;
  }

  private grow(): void {
    const old = this.mesh;
    const next = this.make(old.instanceMatrix.count * 2);
    (next.instanceMatrix.array as Float32Array).set(old.instanceMatrix.array as Float32Array);
    (this as { mesh: THREE.InstancedMesh }).mesh = next;
    if (this.parent) {
      this.parent.remove(old);
      this.parent.add(next);
    }
    old.dispose();
  }

  end(): void {
    this.mesh.count = this.n;
    this.mesh.visible = this.n > 0;
    if (this.n > 0) this.mesh.instanceMatrix.needsUpdate = true;
  }

  get count(): number {
    return this.n;
  }

  dispose(): void {
    this.parent?.remove(this.mesh);
    this.mesh.dispose();
    this.geo.dispose();
    this.mat.dispose();
  }
}
