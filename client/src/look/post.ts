// The look's post chain (look-hq): the scene drawn into an HDR target (MSAA as the canvas had), then
//   高: GTAO (half resolution, normals from depth) darkening creases, feet and wall foots
//   中, 高: bloom on what is brighter than white (the sun, fire, lava, the effects, lamps)
//   中, 高: exposure, a filmic shoulder (Khronos PBR Neutral: colours under ~0.8 keep their hue and value, so the
//           palette the art was made in stays) and a grade (contrast, saturation, warm lights / cool shades, vignette)
//   低: none of it; render() is renderer.render as before (the phone budget).
// One chain per scene (the war's Game, the town's scene); render() replaces their renderer.render(scene, camera).
import * as THREE from 'three/webgpu';
import { clamp, dot, float, length, mix, neutralToneMapping, pass, pow, screenUV, smoothstep, uniform, vec2, vec3, vec4 } from 'three/tsl';
import { bloom } from 'three/examples/jsm/tsl/display/BloomNode.js';
import { ao } from 'three/examples/jsm/tsl/display/GTAONode.js';
import type { Quality } from '../quality';

export interface PostKnobs {
  /** the chain at all (false: the plain render) */
  on: boolean;
  /** GTAO and its strength */
  ao: boolean;
  bloom: boolean;
  /**
   * the bloom's first mip as a share of the frame (its five mips halve from there). 0.5 is three's default; 0.25
   * is a quarter of the pixels in every blur pass (the bloom was most of the frame's GPU time) and a slightly
   * wider glow.
   */
  bloomScale: number;
}

export const POST: Record<Quality, PostKnobs> = {
  high: { on: true, ao: true, bloom: true, bloomScale: 0.5 },
  mid: { on: true, ao: false, bloom: true, bloomScale: 0.25 },
  low: { on: false, ao: false, bloom: false, bloomScale: 0.25 },
};

/** the grade's knobs (uniforms: a time-of-day or a region may move them) */
export class Grade {
  readonly exposure = uniform(1.0);
  readonly contrast = uniform(1.07);
  readonly saturation = uniform(0.9);
  /** multiplies the lights (warm) and the shades (cool) */
  readonly warm = uniform(new THREE.Vector3(1.02, 1.0, 0.97));
  readonly cool = uniform(new THREE.Vector3(0.94, 0.99, 1.07));
  readonly vignette = uniform(0.2);
  readonly aoStrength = uniform(0.85);
  readonly bloomStrength = uniform(0.22);
}

type V3N = THREE.Node<'vec3'>;
const LUMA = vec3(0.2126, 0.7152, 0.0722);

/** the grade of a linear display colour (after the tone curve) */
export function gradeNode(c0: V3N, g: Grade): V3N {
  let c = c0;
  const l = dot(c, LUMA);
  // contrast round mid grey, in a perceptual space (the cube root keeps it gentle on dark colours)
  const pc = pow(c.max(0), vec3(1 / 2.2));
  const mid = float(0.45);
  c = pow(pc.sub(mid).mul(g.contrast).add(mid).max(0), vec3(2.2));
  // split toning: the shades cool, the lights warm
  const k = smoothstep(0.05, 0.6, l);
  c = c.mul(mix(g.cool, g.warm, k));
  // saturation
  const l2 = dot(c, LUMA);
  c = mix(vec3(l2, l2, l2), c, g.saturation);
  // vignette (aspect-correct)
  const d = length(screenUV.sub(0.5).mul(vec2(1.6, 1)));
  c = c.mul(float(1).sub(smoothstep(0.35, 1.05, d).mul(g.vignette)));
  return clamp(c, 0, 1);
}

export class LookPost {
  readonly grade = new Grade();
  private pipe: THREE.RenderPipeline | null = null;
  private knobs: PostKnobs = POST.low;

  constructor(
    private readonly renderer: THREE.WebGPURenderer,
    private readonly scene: THREE.Scene,
    private readonly camera: THREE.Camera,
  ) {}

  get enabled(): boolean {
    return this.pipe !== null;
  }

  /**
   * Picks (building once) the chain for a preset. A built chain is kept until dispose: rebuilding one on every
   * preset switch left a GPU texture behind each time (three's pass target), so a switch only swaps chains.
   */
  setQuality(q: Quality): void {
    const k = (this.knobs = POST[q]);
    if (!k.on) {
      this.pipe = null;
      return;
    }
    const key = `${k.ao}/${k.bloom}`;
    let c = this.chains.get(key);
    if (!c) {
      c = this.build(k);
      this.chains.set(key, c);
    }
    this.pipe = c.pipe;
    this.applyBloomScale();
    // the tone curve is ours; the pipeline still converts to the canvas's sRGB
    this.renderer.toneMapping = THREE.NoToneMapping;
  }

  /** the frame governor's cap on the bloom's resolution (look/governor.ts); the preset's own is never exceeded */
  setBloomCap(scale: number): void {
    this.bloomCap = scale;
    this.applyBloomScale();
  }
  private bloomCap = 1;
  private applyBloomScale(): void {
    const s = Math.min(this.knobs.bloomScale, this.bloomCap);
    for (const c of this.chains.values()) c.bloom?.setResolutionScale(s);
  }

  private readonly chains = new Map<string, Chain>();
  private sp: ReturnType<typeof pass> | null = null;

  private build(k: PostKnobs): Chain {
    const g = this.grade;
    // one scene pass shared by every chain: the water's viewport depth copy follows the target it is drawn into, and
    // a new target per chain left a texture behind at each switch
    const sp = (this.sp ??= pass(this.scene, this.camera));
    let hdr: V3N = sp.getTextureNode('output').rgb;
    let aoNode: Chain['ao'] = null, bloomNode: Chain['bloom'] = null;
    if (k.ao) {
      const a = (aoNode = ao(sp.getTextureNode('depth'), null as unknown as THREE.Node, this.camera));
      a.resolutionScale = 0.5;
      a.radius.value = 0.6;
      a.distanceExponent.value = 1.4;
      a.thickness.value = 1.2;
      a.samples.value = 12;
      const occ = a.getTextureNode().sample(screenUV).r;
      hdr = hdr.mul(mix(float(1), occ, g.aoStrength));
    }
    if (k.bloom) {
      // the input is clamped: a big additive effect over bright ground must not blow the frame out
      const b = (bloomNode = bloom(vec4(hdr.min(vec3(3, 3, 3)), 1), 1, 0.4, 1.05));
      b.smoothWidth.value = 0.35;
      hdr = hdr.add(b.rgb.mul(g.bloomStrength));
    }
    const mapped = neutralToneMapping(hdr, g.exposure) as V3N;
    const out = gradeNode(mapped, g);
    const pipe = new THREE.RenderPipeline(this.renderer);
    pipe.outputNode = vec4(out, 1);
    return { pipe, ao: aoNode, bloom: bloomNode };
  }

  render(): void {
    if (this.pipe) this.pipe.render();
    else this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    for (const c of this.chains.values()) {
      c.ao?.dispose();
      c.bloom?.dispose();
      c.pipe.dispose();
    }
    this.chains.clear();
    this.sp?.dispose();
    this.sp = null;
    this.pipe = null;
  }
}

interface Chain {
  pipe: THREE.RenderPipeline;
  ao: ReturnType<typeof ao> | null;
  bloom: ReturnType<typeof bloom> | null;
}
