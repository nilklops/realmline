import { describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import { FxPools, RibbonPool } from '../fxpool';
import { TRAIL_COLOUR, TRAIL_FRAMES, WeaponTrails } from './trail';
import type { ActorRig, SkillPlayback } from '../rigs';

/** a stand-in rig: the blade sweeps along x with clip time */
function fakeRig(pb: Partial<SkillPlayback>): ActorRig {
  return {
    style: 'vanguard', height: 1.8, root: { position: new THREE.Vector3() },
    skillPlayback: () => ({ skill: 'axe_strike', clip: 'axe_chop', time: 0, opacity: 1, ...pb }),
    weaponPoints: (out: THREE.Vector3[]) => { (out[0] ??= new THREE.Vector3()).set(0, 1, 0); (out[1] ??= new THREE.Vector3()).set(0, 2, 0); return 2; },
  } as unknown as ActorRig;
}
const markers = { windEnd: 0.17, contact: [0.22], followEnd: 0.42, trail: [0.165, 0.3] as [number, number] };

describe('WeaponTrails', () => {
  it('samples only inside the trail window', () => {
    const pool = new RibbonPool(64), t = new WeaponTrails(pool), rig = fakeRig({});
    for (const ct of [0.1, 0.16, 0.31, 0.5]) t.sample(3, rig, ct, markers, 'axe_strike', 0);
    expect(pool.live).toBe(0);
    t.sample(3, rig, 0.2, markers, 'axe_strike', 0);
    expect(pool.live).toBeGreaterThan(0);
  });
  it('does nothing without trail markers', () => {
    const pool = new RibbonPool(64), t = new WeaponTrails(pool);
    t.sample(3, fakeRig({}), 0.2, { ...markers, trail: undefined }, 'axe_strike', 0);
    t.sample(3, fakeRig({}), 0.2, undefined, 'axe_strike', 0);
    expect(pool.live).toBe(0);
  });
  it('colours: white by default, orange for searing_edge, green for venom_dash', () => {
    expect(TRAIL_COLOUR).toEqual({ default: '#ffffff', searing_edge: '#ff9a3c', venom_dash: '#6ee06a' });
  });
  it('trails both daggers and nothing for the bow', () => {
    expect(TRAIL_FRAMES.daggers).toEqual([0, 1]);
    expect(TRAIL_FRAMES.bow).toEqual([]);
  });
  /** a rig whose root and weapon points are set per frame */
  const movingRig = () => {
    const st = { root: new THREE.Vector3(), a: new THREE.Vector3(), b: new THREE.Vector3() };
    const rig = {
      style: 'vanguard', height: 1.8, root: { position: st.root },
      skillPlayback: () => ({ skill: 'axe_strike', clip: 'axe_chop', time: 0.2, opacity: 1 }),
      weaponPoints: (out: THREE.Vector3[]) => { (out[0] ??= new THREE.Vector3()).copy(st.a); (out[1] ??= new THREE.Vector3()).copy(st.b); return 2; },
    } as unknown as ActorRig;
    return { st, rig };
  };
  const tris = (p: RibbonPool) => p.mesh.geometry.drawRange.count / 3;
  it('a chop from overhead-behind to the front in one frame stays one strip, arcing over the head', () => {
    const pool = new RibbonPool(64), t = new WeaponTrails(pool), { st, rig } = movingRig();
    // 1.6 m between the frames (more than RIBBON_BREAK_M): behind and above the head, then low in front
    st.a.set(0.15, 1.85, 0.47); st.b.set(0.22, 2.06, 0.44);
    t.sample(3, rig, 0.2, markers, 'axe_strike', 0);
    st.a.set(0.49, 1.51, -1.04); st.b.set(0.47, 1.48, -1.26);
    t.sample(3, rig, 0.2, markers, 'axe_strike', 16);
    expect(pool.live).toBe(5);
    pool.step(17, 120);
    expect(tris(pool)).toBe(16); // 4 segments × 4 triangles
    // the middle sub-sample's tip is above the straight chord (it goes round the shoulder)
    const pos = pool.mesh.geometry.getAttribute('position');
    const tipY = pos.getY(2 * 3 + 2), chordY = (2.06 + 1.48) / 2;
    expect(tipY).toBeGreaterThan(chordY + 0.2);
  });
  it('a teleport of the body is not bridged', () => {
    const pool = new RibbonPool(64), t = new WeaponTrails(pool), { st, rig } = movingRig();
    st.a.set(0, 1, -0.5); st.b.set(0, 1.2, -0.7);
    t.sample(3, rig, 0.2, markers, 'axe_strike', 0);
    st.root.set(5, 0, 0); st.a.set(5, 1, -0.5); st.b.set(5, 1.2, -0.7);
    t.sample(3, rig, 0.2, markers, 'axe_strike', 16);
    expect(pool.live).toBe(2);
    pool.step(17, 120);
    expect(tris(pool)).toBe(0);
  });
  it('searing_edge sheds embers into the spark pool, basic_melee does not', () => {
    for (const [id, want] of [['searing_edge', true], ['basic_melee', false]] as const) {
      const pools = new FxPools(), T = new WeaponTrails(pools.ribbons);
      T.setSparkPool(pools.add);
      for (let k = 0; k < 10; k++) T.sample(1, fakeRig({ skill: id }), 0.15 + k * 0.02, markers, id, k * 16);
      expect(pools.add.live > 0, id).toBe(want);
    }
  });
});

