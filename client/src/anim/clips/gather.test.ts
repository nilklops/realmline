import { describe, expect, it } from 'vitest';
import type { Pose } from '../author';
import { G, GRIPS } from '../bones';
import { emptyStats, solvePose } from '../solve';
import { TOOL_IDS, toolGeometry, toolGrid, toolShape } from '../tools';
import {
  CHOP_MARKS, CHOP_T, chopPose, FISH_CAST_T, FISH_HOLD_T, fishCastPose, fishHoldPose, FORAGE_T, foragePose, PRAY_T, prayPose,
  GATHER_CLIP, GATHER_DEFS, GATHER_HOLD_CLIP, GATHER_TOOL, SCOOP_T, scoopPose, SICKLE_MARKS, SICKLE_T, sicklePose,
} from './gather';
import { CLIP_DEFS } from './index';

const CLIPS: [string, number, (t: number) => Pose, boolean][] = [
  ['chop', CHOP_T, chopPose, true],
  ['sickle', SICKLE_T, sicklePose, true],
  ['fish_cast', FISH_CAST_T, fishCastPose, false],
  ['fish_hold', FISH_HOLD_T, fishHoldPose, true],
  ['forage', FORAGE_T, foragePose, true],
  ['scoop', SCOOP_T, scoopPose, true],
  ['pray', PRAY_T, prayPose, true],
];
const flat = (v: unknown): number[] => (typeof v === 'number' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(flat) : []);
/** the tool's working end (model space) at clip time t: the hull point furthest up the haft */
const headAt = (pose: (t: number) => Pose, t: number) => solvePose(pose(t), 'axe').weaponPts[2];

describe('the P2 gathering clips (A4)', () => {
  it('every kind has a clip; every grip has every gather clip', () => {
    for (const k of ['ore', 'wood', 'herb', 'fish', 'forage', 'spring']) expect(GATHER_CLIP[k], k).toBeDefined();
    expect(GATHER_CLIP.ore).toBe('mine');
    expect(GATHER_HOLD_CLIP.fish_cast).toBe('fish_hold');
    for (const g of GRIPS)
      for (const [name, dur, , loop] of CLIPS) {
        const d = CLIP_DEFS.find((c) => c.grip === g && c.name === name);
        expect(d, `${g}:${name}`).toBeDefined();
        expect(d!.loop).toBe(loop);
        expect(d!.duration).toBe(dur);
      }
    expect(GATHER_DEFS.length).toBe(CLIPS.length * GRIPS.length);
  });
  it('each clip holds its tool (or empty hands) at every frame', () => {
    for (const [name, dur, pose] of CLIPS)
      for (let t = 0; t <= dur; t += 0.05) {
        const p = pose(t), want = GATHER_TOOL[name];
        if (want) expect(p.tool, name).toBe(want);
        else expect(p.stow, name).toBe(1);
      }
  });
  it('the loops end where they start', () => {
    for (const [name, dur, pose, loop] of CLIPS) {
      if (!loop) continue;
      const a = flat(pose(dur)), b = flat(pose(0));
      expect(a.length, name).toBe(b.length);
      a.forEach((x, i) => expect(x, name).toBeCloseTo(b[i], 9));
    }
    // the cast ends in the hold's first pose
    const a = flat(fishCastPose(FISH_CAST_T)), b = flat(fishHoldPose(0));
    a.forEach((x, i) => expect(x).toBeCloseTo(b[i], 9));
  });
  it('the hands reach their holds and the tools stay clear of the head, the body and the ground (every grip)', () => {
    for (const [name, dur, pose] of CLIPS)
      for (const g of GRIPS) {
        const st = emptyStats();
        for (let t = 0; t <= dur + 1e-9; t += 1 / 30) solvePose(pose(t), g, st);
        expect(st.mainMiss, `${g}:${name}`).toBeLessThan(0.02);
        expect(st.offMiss, `${g}:${name}`).toBeLessThan(0.04);
        expect(st.headGap, `${g}:${name}`).toBeGreaterThan(0);
        expect(st.bodyGap, `${g}:${name}`).toBeGreaterThan(-0.01);
        expect(st.weaponLow, `${g}:${name}`).toBeGreaterThanOrEqual(0);
      }
  });
  it('chop: the axe head goes back over the shoulder, then level into a trunk in front at the contact marker', () => {
    const wind = headAt(chopPose, CHOP_MARKS.windEnd), hit = headAt(chopPose, CHOP_MARKS.contact[0]);
    expect(wind.y).toBeGreaterThan(1.4);
    expect(wind.z).toBeGreaterThan(hit.z + 0.5);
    expect(hit.z).toBeLessThan(-0.6);
    expect(hit.y).toBeGreaterThan(0.7);
    expect(hit.y).toBeLessThan(1.3);
  });
  it('sickle and forage: the body is down low (the hips over a fifth of a metre down); the blade sweeps near the ground', () => {
    for (const [pose, t] of [[sicklePose, SICKLE_MARKS.contact[0]], [foragePose, 0]] as const) expect(pose(t).hipsPos[1]).toBeLessThan(-0.22);
    const cut = headAt(sicklePose, SICKLE_MARKS.contact[0]);
    expect(cut.y).toBeLessThan(0.8);
    expect(cut.z).toBeLessThan(-0.4);
  });
  it('fish: the cast raises the rod tip high behind, then the hold points it out over the water', () => {
    const back = headAt(fishCastPose, 0.45), hold = headAt(fishHoldPose, 0);
    expect(back.y).toBeGreaterThan(2.4);
    expect(hold.z).toBeLessThan(-1.2);
    expect(hold.y).toBeGreaterThan(1.6);
  });
  it('scoop: the ladle cup dips low in front, then comes up', () => {
    const dip = headAt(scoopPose, SCOOP_T * 0.42), lift = headAt(scoopPose, 0);
    expect(dip.y).toBeLessThan(0.55);
    expect(lift.y).toBeGreaterThan(dip.y + 0.3);
  });
  it('the tools are 2.2 cm grain meshes with a hull and a tip up the haft', () => {
    for (const id of TOOL_IDS) {
      const { grid } = toolGrid(id);
      expect(Array.from(grid.data).some((c) => c), id).toBe(true);
      const { hull, tip } = toolShape(id);
      expect(hull.length, id).toBe(10);
      expect(tip[1], id).toBeGreaterThan(14 * G);
      expect(toolGeometry(id).getAttribute('position').count, id).toBeGreaterThan(0);
    }
    expect(toolShape('rod').tip[1]).toBeGreaterThan(1.9);
  });
});
