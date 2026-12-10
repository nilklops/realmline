// The sky dome (M10): a gradient from the theme's zenith to its horizon haze (and below the horizon), the sun's
// disc and glow, a drifting cloud layer (value-noise fbm projected on a plane high above) and, at dusk, stars.
// One draw call; it follows the camera (followSky), so it never shows its edge on a big map.
import * as THREE from 'three/webgpu';
import { abs, clamp, dot, float, floor, fract, max, mix, normalize, positionLocal, pow, smoothstep, sin, time, vec2, vec3, vec4 } from 'three/tsl';
import { type ThemeSky, hexRGB, sunVector } from './biome';

type N = THREE.Node<'float'>;
type V2 = THREE.Node<'vec2'>;
const col = (h: string) => {
  const c = hexRGB(h);
  return vec3(c[0], c[1], c[2]);
};
const toLin = (c: THREE.Node<'vec3'>) => pow(c, vec3(2.2));

function hash12(p: V2): N {
  let p3 = fract(vec3(p.x, p.y, p.x).mul(0.1031));
  p3 = p3.add(dot(p3, p3.yzx.add(33.33)));
  return fract(p3.x.add(p3.y).mul(p3.z));
}
function vnoise(p: V2): N {
  const i = floor(p), f = fract(p);
  const u = f.mul(f).mul(f.mul(-2).add(3));
  const a = hash12(i), b = hash12(i.add(vec2(1, 0))), c = hash12(i.add(vec2(0, 1))), d = hash12(i.add(vec2(1, 1)));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

export const SKY_RADIUS = 1800;

/** cloud detail of the sky: 'full' (four noise octaves), 'lite' (two: M11, the mid preset), 'none' (low) */
export type SkyClouds = 'full' | 'lite' | 'none';

/** the theme's sky as a dome mesh (radius SKY_RADIUS, drawn first, no fog, no depth write) */
export function buildSky(sky: ThemeSky, clouds: SkyClouds = 'full'): THREE.Mesh {
  const g = new THREE.SphereGeometry(SKY_RADIUS, 48, 24);
  const dir = normalize(positionLocal);
  const y = dir.y;
  const zen = col(sky.zenith), hor = col(sky.horizon), below = col(sky.below);
  // the gradient: a bright band at the horizon that thins fast, the zenith colour above
  let c = mix(hor, zen, pow(clamp(y, 0, 1), float(0.55)));
  c = mix(c, below, smoothstep(0, -0.25, y));
  // the sun: a soft wide glow, a tighter halo, the disc
  const s = sunVector(sky);
  const sd = dot(dir, vec3(s[0], s[1], s[2]));
  const glow = col(sky.glow);
  c = mix(c, glow, pow(clamp(sd, 0, 1), float(8)).mul(0.45));
  c = mix(c, glow, pow(clamp(sd, 0, 1), float(90)).mul(0.6));
  const disc = smoothstep(0.9988, 0.9993, sd);
  // the horizon warms toward the sun (low sun: the sunset side glows)
  const lowSun = 1 - Math.min(1, Math.max(0, (sky.sunEl - 8) / 40));
  c = mix(c, glow, pow(clamp(sd.mul(0.5).add(0.5), 0, 1), float(6)).mul(float(1).sub(smoothstep(0, 0.35, abs(y)))).mul(0.55 * lowSun));
  // clouds: fbm on the plane y = 1 (dir.xz / dir.y), drifting; lit on top toward the sun, dark under
  if (sky.clouds > 0 && clouds !== 'none') {
    const up = max(y, 0.04);
    const p = dir.xz.div(up).mul(0.9).add(vec2(time.mul(0.006), time.mul(0.0025)));
    // 'lite': the two big octaves (the same cloud shapes, softer edges), half the noise per pixel
    const f2 = vnoise(p.mul(1.0)).mul(0.5).add(vnoise(p.mul(2.1).add(5.2)).mul(0.28));
    const f = clouds === 'lite' ? f2.mul(1 / 0.78) : f2.add(vnoise(p.mul(4.3).add(1.7)).mul(0.14)).add(vnoise(p.mul(9.1).add(8.1)).mul(0.08));
    const cover = 1 - sky.clouds;
    const dens = smoothstep(cover * 0.85, cover * 0.85 + 0.22, f);
    // flat-bottomed cumulus: a stepped edge reads as part of the voxel world
    const stepped = floor(dens.mul(4)).div(4);
    const shade = mix(col(sky.cloudDark), col(sky.cloudLit), clamp(f.sub(cover * 0.85).mul(3).add(sd.mul(0.3)), 0, 1));
    const fade = smoothstep(0.02, 0.18, y); // thin out toward the horizon (the haze takes over)
    c = mix(c, shade, stepped.mul(fade).mul(0.92));
  }
  if (sky.stars) {
    const q = dir.xz.div(y.add(1.2)).mul(220);
    const cell = floor(q);
    const h = hash12(cell);
    const tw = sin(time.mul(2.3).add(h.mul(40))).mul(0.3).add(0.7);
    const star = smoothstep(0.985, 0.998, h).mul(smoothstep(0.08, 0.35, y)).mul(tw).mul(sky.stars);
    c = c.add(vec3(star, star, star.mul(1.1)).mul(0.9));
  }
  c = c.add(vec3(disc, disc, disc).mul(1.2));
  const mat = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false, fog: false });
  mat.colorNode = vec4(toLin(clamp(c, 0, 1)), 1);
  mat.name = 'sky';
  const m = new THREE.Mesh(g, mat);
  m.renderOrder = -1;
  m.frustumCulled = false;
  m.name = 'sky';
  return m;
}
