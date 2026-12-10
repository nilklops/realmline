import { describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
// @ts-expect-error three ships no types for its backend utils
import WebGPUUtils from 'three/src/renderers/webgpu/utils/WebGPUUtils.js';
// @ts-expect-error three ships no types for its render list
import RenderList from 'three/src/renderers/common/RenderList.js';
import { LookSun, OPENER_ORDER, SHADOW_PLACEHOLDER, lightSpan, shadowPass, sunShade } from './sun';

/** WebGPUUtils as the backend uses it: the canvas has antialias (4 samples), the texture not allocated yet */
const utilsWith = (currentSamples: number) => new WebGPUUtils({ get: () => ({}), renderer: { currentSamples } });

describe('the hand-read sun shadow', () => {
  it('the placeholder map stays single sampled when the canvas has MSAA', () => {
    // a depth texture with no target took the canvas's 4 samples: three declared it texture_depth_multisampled_2d
    // with no sampler while the taps call textureSampleCompare, and every sunShade material (the war ground) failed
    expect(SHADOW_PLACEHOLDER.renderTarget).not.toBeNull();
    expect(utilsWith(4).getTextureSampleData(SHADOW_PLACEHOLDER).primarySamples).toBe(1);
    // the old placeholder, for contrast: no target, so the canvas's samples
    const bare = new THREE.DepthTexture(1, 1);
    bare.compareFunction = THREE.LessEqualCompare;
    expect(utilsWith(4).getTextureSampleData(bare).primarySamples).toBe(4);
    expect(SHADOW_PLACEHOLDER.compareFunction).toBe(THREE.LessEqualCompare);
  });
  it('the shadow pass does not read the map it draws', () => {
    expect(shadowPass({ isShadowPassMaterial: true })).toBe(true);
    expect(shadowPass(new THREE.MeshBasicNodeMaterial() as { isShadowPassMaterial?: boolean })).toBe(false);
    expect(shadowPass(null)).toBe(false);
    expect(sunShade()).toBeTruthy();
  });
});

describe('the light box along the sun', () => {
  it('covers every point of the box between the heights, and is far shorter than the full span', () => {
    const halfM = 48, lo = -25, hi = 70;
    for (const sunY of [0.6, 0.8, 0.95]) {
      const [near, far] = lightSpan(sunY, halfM, lo, hi);
      expect(far - near).toBeLessThan(330);
      const cos = Math.sqrt(1 - sunY * sunY);
      // the box's corners at both heights: their distance from the light (200 m up-sun of the centre)
      for (const h of [lo, hi])
        for (const b of [-halfM, halfM]) {
          const d = 200 - (h - b * cos) / sunY;
          expect(d).toBeGreaterThanOrEqual(near);
          expect(d).toBeLessThanOrEqual(far);
        }
    }
  });
  it('a low sun or a tall range falls back to the full span', () => {
    expect(lightSpan(0.05, 48, -100, 300)).toEqual([1, 420]);
    expect(lightSpan(0.6, 48, 0, 0.001)[1]).toBeGreaterThan(lightSpan(0.6, 48, 0, 0.001)[0] + 16);
  });
});

describe('the shadow opener (grid lines on the ground while the camera turned)', () => {
  /** a LookSun on a stand-in renderer (only its shadowMap settings are touched) */
  const sun = () => {
    const light = new THREE.DirectionalLight();
    const renderer = { shadowMap: { enabled: false, type: 0 } } as unknown as THREE.WebGPURenderer;
    return new LookSun(renderer, light, new THREE.Vector3(0.4, 0.8, 0.3).normalize());
  };

  it('rides on the light, takes the shadow, casts none and stays out of the casters', () => {
    const s = sun();
    expect(s.opener.parent).toBe(s.light);
    expect(s.opener.receiveShadow).toBe(true);
    expect(s.opener.frustumCulled).toBe(false);
    const m = s.opener.material as unknown as THREE.MeshLambertMaterial;
    // lit: three draws the sun's map before the first mesh whose lighting takes it
    expect(m.isMeshLambertMaterial).toBe(true);
    expect(m.colorWrite).toBe(false);
    expect(m.depthWrite).toBe(false);
    // zero area: nothing is drawn
    expect(Array.from(s.opener.geometry.getAttribute('position').array).every((v) => v === 0)).toBe(true);
    s.setQuality('high');
    const scene = new THREE.Scene();
    scene.add(s.light);
    s.refresh(scene);
    expect(s.opener.castShadow).toBe(false);
    s.dispose();
    expect(s.opener.parent).toBeNull();
  });

  it('is the first mesh of the pass: before the sky, the near ground and a lit body', () => {
    const s = sun();
    const camera = new THREE.PerspectiveCamera();
    const list = new RenderList({ enabled: true, getNode: () => ({ setLights: () => {} }) }, new THREE.Scene(), camera);
    list.begin();
    const mesh = (order: number, m: THREE.Material) => {
      const o = new THREE.Mesh(new THREE.BufferGeometry(), m);
      o.renderOrder = order;
      return o;
    };
    const sky = mesh(-1, new THREE.MeshBasicNodeMaterial());
    const ground = mesh(0, new THREE.MeshBasicNodeMaterial());
    const body = mesh(0, new THREE.MeshLambertNodeMaterial());
    // the ground nearest of all (z), the opener pushed last and placed far behind
    list.push(ground, ground.geometry, ground.material, 0, 0.01, null, null);
    list.push(sky, sky.geometry, sky.material, 0, 0.99, null, null);
    list.push(body, body.geometry, body.material, 0, 0.2, null, null);
    list.push(s.opener, s.opener.geometry, s.opener.material, 0, 1, null, null);
    list.finish();
    list.sort();
    expect(list.opaque[0].object).toBe(s.opener);
    expect(OPENER_ORDER).toBeLessThan(-1);
  });
});
