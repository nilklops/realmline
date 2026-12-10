import { describe, expect, it } from 'vitest';
import { St } from '../protocol';
import { AnimDriver, type AnimInput, type LayerPlan, type LayerSample } from './driver';
import { clipForSkill } from './skillclips';

const inp = (o: Partial<AnimInput> = {}): AnimInput => ({ now: 0, dt: 1 / 60, x: 0, y: 0, z: 0, facing: 0, state: St.Idle, flags: 2, ground: 0, vy: null, stepSide: null, action: null, gateByState: true, frozen: false, ...o });
const top = (l: LayerSample[]) => l.reduce((a, b) => (b.weight > a.weight ? b : a)).clip;
const names = (l: LayerSample[]) => l.map((s) => s.clip);
const run = (d: AnimDriver, from: number, to: number, f: (t: number) => Partial<AnimInput> = () => ({})) => { let p = d.plan(inp({ now: from, ...f(from) })); for (let t = from + 16; t <= to; t += 16) p = d.plan(inp({ now: t, ...f(t) })); return p; };
const melee = (t0: number) => ({ skill: 'basic_melee', geometry: 'cone' as const, t0, startup: 200, active: 100, recovery: 450, yaw: 0 });

describe('AnimDriver', () => {
  it('a hit that arrives early waits for Hitstun, else fires at its due time', () => {
    const a = new AnimDriver('shieldSword'); run(a, 0, 1000);
    a.queueHit({ fromX: 0, fromZ: -3, due: 1100, tier: 1 });
    expect(a.plan(inp({ now: 1048 })).additive).toEqual([]);
    const p = a.plan(inp({ now: 1060, state: St.Hitstun }));
    expect(names(p.additive)).toEqual(['hit_F']);
    expect(p.additive[0].time).toBe(0);
    const b = new AnimDriver('shieldSword'); run(b, 0, 1000);
    b.queueHit({ fromX: 3, fromZ: 0, due: 1100, tier: 1 });
    expect(b.plan(inp({ now: 1099 })).additive).toEqual([]);
    expect(names(b.plan(inp({ now: 1100 })).additive)).toEqual(['hit_R']);
  });
  it('a held hit (Task 34, a dash contact) ignores the Hitstun edge and fires only at its due time', () => {
    const d = new AnimDriver('shieldSword'); run(d, 0, 1000);
    d.queueHit({ fromX: 3, fromZ: 0, due: 1200, tier: 1, hold: true });
    expect(d.plan(inp({ now: 1060, state: St.Hitstun })).additive).toEqual([]);
    expect(d.plan(inp({ now: 1199, state: St.Hitstun })).additive).toEqual([]);
    const p = d.plan(inp({ now: 1200, state: St.Hitstun }));
    expect(names(p.additive)).toEqual(['hit_R']);
    expect(p.additive[0].time).toBe(0);
  });
  it('Hitstun without a hit message flinches backward (hit_F, D1)', () => {
    const d = new AnimDriver('axe'); run(d, 0, 500);
    expect(names(d.plan(inp({ now: 516, state: St.Hitstun })).additive)).toEqual(['hit_F']);
  });
  it('cast and state in either order give the same clip within 100 ms; a late start fades in over 80 ms', () => {
    const a = new AnimDriver('shieldSword'), b = new AnimDriver('shieldSword');
    run(a, 0, 984); run(b, 0, 984);
    const pa = run(a, 1000, 1100, (t) => ({ action: melee(1000), state: t < 1060 ? St.Idle : St.Startup }));
    b.plan(inp({ now: 1000, state: St.Startup }));
    const first = b.plan(inp({ now: 1060, state: St.Startup, action: melee(1000) }));
    expect(first.full[0]?.weight ?? 0).toBeLessThan(1); // G4 / T10b(1)
    const pb = run(b, 1080, 1096, () => ({ state: St.Startup, action: melee(1000) })); // T10b(2): both end at 1096
    expect(top(pa.full)).toBe(clipForSkill('basic_melee', 'cone', 'shieldSword'));
    expect(top(pb.full)).toBe(clipForSkill('basic_melee', 'cone', 'shieldSword'));
    expect(pb.full[0].time).toBeCloseTo(pa.full[0].time, 6);
    expect(run(b, 1112, 1144, () => ({ state: St.Startup, action: melee(1000) })).full[0].weight).toBe(1); // T10b(3)
  });
  it('a stale remote action (state not a skill phase for > 100 ms) shows no skill', () => {
    const d = new AnimDriver('axe');
    const tc = { skill: 'triple_cleave', geometry: 'circle' as const, t0: 600, startup: 350, active: 100, recovery: 900, yaw: 0 };
    const p = run(d, 600, 1000, () => ({ action: tc, state: St.Idle }));
    expect(p.full).toEqual([]);
  });
  it('castFail: the skill pose fades out over 150 ms', () => {
    const d = new AnimDriver('staff');
    run(d, 0, 300, () => ({ action: melee(0), gateByState: false }));
    const p = d.plan(inp({ now: 316, gateByState: false }));
    expect(top(p.full)).toBe(clipForSkill('basic_melee', 'cone', 'staff'));
    expect(p.full[0].weight).toBeLessThan(1);
    expect(run(d, 332, 470, () => ({ gateByState: false })).full).toEqual([]);
  });
  it('is pure: the same input twice gives the same plan and the input is not touched', () => {
    const d = new AnimDriver('bow'); run(d, 0, 500, (t) => ({ x: t / 200 }));
    const i = inp({ now: 516, x: 516 / 200, action: melee(400), state: St.Startup });
    const copy = structuredClone(i);
    const p1 = d.plan(i), p2 = d.plan(i);
    expect(p2).toEqual(p1);
    expect(i).toEqual(copy);
  });
  it('walk_min_mps: 0.5 m/s idles, 0.6 m/s walks', () => {
    const slow = new AnimDriver('axe'), fast = new AnimDriver('axe');
    expect(top(run(slow, 0, 800, (t) => ({ x: 0.5 * t / 1000, facing: -Math.PI / 2 })).base)).toBe('idle');
    expect(top(run(fast, 0, 800, (t) => ({ x: 0.6 * t / 1000, facing: -Math.PI / 2 })).base)).toBe('walk');
  });
  it('heavy and light landings', () => {
    for (const [vy, want] of [[-7.5, 'land_heavy'], [-5, 'land_light']] as const) {
      const d = new AnimDriver('daggers');
      run(d, 0, 300, () => ({ flags: 0, vy, gateByState: false }));
      expect(names(d.plan(inp({ now: 316, flags: 2, vy: 0, gateByState: false })).base)).toContain(want);
    }
  });
  it('steps: a short ready (the tuned 60 ms startup), then the side', () => {
    const d = new AnimDriver('shieldSword');
    expect(top(run(d, 0, 48, () => ({ flags: 6, stepSide: 'L', gateByState: false })).full)).toBe('step_ready');
    const p = d.plan(inp({ now: 64, flags: 6, stepSide: 'L', gateByState: false }));
    expect(top(p.full)).toBe('step_L');
    expect(p.full[0].time).toBeCloseTo(0.004, 6);
  });
  it('a remote that was walking forward steps to the side it moves to, not its walk direction (Task 38)', () => {
    for (const [side, sx] of [['R', 1], ['L', -1]] as const) {
      const d = new AnimDriver('shieldSword');
      // walking forward (−z at yaw 0) at 6.5 m/s, then a step: still 60 ms, then 3.5 m over 450 ms sideways
      run(d, 0, 1000, (t) => ({ z: -6.5 * t / 1000 }));
      const z0 = -6.5, at = (t: number) => ({ flags: 2, state: St.Step, z: z0, x: sx * 3.5 * Math.min(1, Math.max(0, t - 1060) / 450) });
      let seen: string | null = null;
      for (let t = 1016; t <= 1300; t += 16) {
        const full = d.plan(inp({ now: t, ...at(t) })).full;
        const c = full.length ? top(full) : 'step_ready';
        if (c !== 'step_ready') { seen = c; break; }
      }
      expect(seen).toBe(`step_${side}`);
    }
  });
  it('revive clears the death layer in the same frame (Review Focus 1)', () => {
    const d = new AnimDriver('staff');
    expect(top(run(d, 0, 2000, () => ({ state: St.Dead })).full)).toBe('death_F');
    expect(d.plan(inp({ now: 2016, state: St.Idle })).full).toEqual([]);
  });
  it('a hit arriving while dead does not play, not even after the revive', () => {
    const d = new AnimDriver('staff'); run(d, 0, 500, () => ({ state: St.Dead }));
    d.queueHit({ fromX: 0, fromZ: -3, due: 516, tier: 1 });
    expect(d.plan(inp({ now: 516, state: St.Dead })).additive).toEqual([]);
    expect(run(d, 532, 700).additive).toEqual([]);
  });
  it('full layers cover the base (D4) and frozen passes through', () => {
    const d = new AnimDriver('axe');
    const p = run(d, 0, 300, () => ({ state: St.Stun }));
    const sum = [...p.base, ...p.full].reduce((s, x) => s + x.weight, 0);
    expect(sum).toBeCloseTo(1, 6);
    expect(d.plan(inp({ now: 316, frozen: true })).frozen).toBe(true);
  });
  it('plays the clip that clipForSkill names', () => {
    const d = new AnimDriver('axe');
    const action = { skill: 'axe_strike', geometry: 'cone' as const, t0: 1000, startup: 170, active: 100, recovery: 850, yaw: 0 };
    d.plan(inp({ now: 1000, action, state: St.Active, gateByState: false })); // T14c: prime at t0 (G4)
    const p = d.plan(inp({ now: 1200, action, state: St.Active, gateByState: false }));
    expect(p.full.find((l) => l.weight > 0)!.clip).toBe(clipForSkill('axe_strike', 'cone', 'axe'));
  });
  it('a fired cue sets the fall side; a later setFallFrom wins', () => {
    const d = new AnimDriver('axe'); run(d, 0, 200);
    d.queueHit({ fromX: 0, fromZ: 3, due: 216, tier: 1 });
    expect(names(d.plan(inp({ now: 216 })).additive)).toEqual(['hit_B']);
    expect(top(run(d, 232, 1200, () => ({ state: St.Dead })).full)).toBe('death_B');
    const e = new AnimDriver('axe'); run(e, 0, 200);
    e.queueHit({ fromX: 0, fromZ: 3, due: 216, tier: 1 });
    e.setFallFrom(0, -3);
    run(e, 216, 300);
    expect(top(run(e, 316, 1200, () => ({ state: St.Dead })).full)).toBe('death_F');
  });
  it('down, lie, then getup fading out by 0.45 s', () => {
    const d = new AnimDriver('shieldSword'); run(d, 0, 200);
    expect(top(run(d, 216, 400, () => ({ state: St.Down })).full)).toBe('down_F');
    expect(top(run(d, 416, 1500, () => ({ state: St.Down })).full)).toBe('lie_F');
    expect(top(d.plan(inp({ now: 1516 })).full)).toBe('getup_F');
    expect(run(d, 1532, 1980).full).toEqual([]);
  });
  it('walking sideways to the right plays strafe_R', () => {
    const d = new AnimDriver('bow');
    expect(top(run(d, 0, 800, (t) => ({ x: 3 * t / 1000 })).base)).toBe('strafe_R');
  });
  it('after reset, a body seen already dead shows the end of its fall at once', () => {
    const d = new AnimDriver('staff'); run(d, 0, 200);
    d.reset();
    const p = d.plan(inp({ now: 5000, state: St.Dead }));
    expect(p.full).toEqual([{ clip: 'death_F', time: 0.7, weight: 1 }]);
    expect(p.base).toEqual([]);
  });
});

const axe = { skill: 'axe_strike', geometry: 'cone' as const, startup: 170, active: 100, recovery: 850, yaw: 0 };
describe('hitstop routing', () => {
  /** these drive an action with an Idle state: ungated (as self), so the clip plays past SKILL_GRACE_MS */
  const inpS = (o: Partial<AnimInput>) => inp({ gateByState: false, ...o });
  const full = (p: LayerPlan) => p.full.find((l) => l.weight > 0)!;
  /** T27a: every driver sees the action at t0 first (G4: a first plan late in the action has weight 0) */
  const primed = (d: AnimDriver, t0: number, now: number) => {
    d.plan(inpS({ now: t0, action: { ...axe, t0 } }));
    return full(d.plan(inpS({ now, action: { ...axe, t0 } }))).time;
  };
  it('slows the skill layer, not the base layer', () => {
    const a = new AnimDriver('axe'), b = new AnimDriver('axe');
    const i = (now: number) => inpS({ now, action: { ...axe, t0: 0 }, x: now * 0.005 });
    a.addHitStop(170, 70);
    for (let now = 0; now <= 400; now += 16) {
      const pa = a.plan(i(now)), pb = b.plan(i(now));
      expect(pa.base).toEqual(pb.base);
      if (now > 180 && now < 240) expect(full(pa).time).toBeLessThan(full(pb).time);
    }
  });
  it('Review Focus 3: a stop for action A does not slow action B started in A\'s recovery', () => {
    const d = new AnimDriver('axe'), ref = new AnimDriver('axe'); // same history, no stop
    for (const x of [d, ref]) x.plan(inpS({ now: 200, action: { ...axe, t0: 0 } }));
    d.addHitStop(170, 100);
    const B = { ...axe, t0: 600 };
    for (const now of [600, 650, 700, 800]) expect(d.plan(inpS({ now, action: B }))).toEqual(ref.plan(inpS({ now, action: B })));
  });
  it('Review Focus 3: stops on either clock take effect, a wrong-clock stop does nothing and expires', () => {
    const remote = new AnimDriver('axe'), self = new AnimDriver('axe');
    const T0 = 1_000_000;
    remote.addHitStop(T0 + 170, 70);
    self.addHitStop(670, 70);
    expect(primed(remote, T0, T0 + 200)).toBeLessThan(primed(new AnimDriver('axe'), T0, T0 + 200));
    expect(primed(self, 500, 700)).toBeLessThan(primed(new AnimDriver('axe'), 500, 700));
    const wrong = new AnimDriver('axe'), ref = new AnimDriver('axe');
    wrong.addHitStop(T0 + 170, 70); // drawT-domain stop on a performance.now rig
    for (const now of [520, 700, 2000]) expect(wrong.plan(inpS({ now, action: { ...axe, t0: 500 } }))).toEqual(ref.plan(inpS({ now, action: { ...axe, t0: 500 } })));
  });
  it('a stop far ahead of the rig clock expires: it never fires once the clock reaches it', () => {
    const T0 = 1_000_000;
    const d = new AnimDriver('axe'), ref = new AnimDriver('axe');
    d.addHitStop(T0 + 170, 70);
    d.plan(inpS({ now: 520 })); // more than 5 s before the stop: dropped
    ref.plan(inpS({ now: 520 }));
    for (const now of [T0, T0 + 200, T0 + 400]) expect(d.plan(inpS({ now, action: { ...axe, t0: T0 } }))).toEqual(ref.plan(inpS({ now, action: { ...axe, t0: T0 } })));
  });
  it('a pure receiver: the hit reaction is slowed with no catch-up', () => {
    const d = new AnimDriver('axe'), f = new AnimDriver('axe');
    for (const x of [d, f]) x.queueHit({ fromX: 0, fromZ: -3, due: 100, tier: 1 });
    d.addHitStop(100, 70);
    const add = (p: LayerPlan) => p.additive.find((l) => l.clip.startsWith('hit_'))!.time;
    expect(add(d.plan(inp({ now: 150 })))).toBeCloseTo((50 - 50 * 0.95) / 1000, 4);
    expect(add(d.plan(inp({ now: 250 })))).toBeLessThan(add(f.plan(inp({ now: 250 }))));
  });
  it('a slowed hit reaction plays to its end instead of being cut at its unslowed length', () => {
    const d = new AnimDriver('axe');
    d.queueHit({ fromX: 0, fromZ: -3, due: 100, tier: 1 });
    d.addHitStop(100, 70);
    let last = 0;
    for (let now = 100; now < 2000; now += 4) {
      const h = d.plan(inp({ now })).additive.find((l) => l.clip.startsWith('hit_'));
      if (!h) break;
      last = h.time;
    }
    const f = new AnimDriver('axe');
    f.queueHit({ fromX: 0, fromZ: -3, due: 100, tier: 1 });
    let lastF = 0;
    for (let now = 100; now < 2000; now += 4) {
      const h = f.plan(inp({ now })).additive.find((l) => l.clip.startsWith('hit_'));
      if (!h) break;
      lastF = h.time;
    }
    expect(last).toBeGreaterThan(lastF - 0.008);
  });
});

describe('AnimDriver mining (Task 39)', () => {
  const mineDur = 0.9, contactMs = 420;
  it('crouch at a live node, on the ground and still, plays the looping mine clip instead of crouch', () => {
    const d = new AnimDriver('axe');
    const p = run(d, 0, 600, () => ({ flags: 3, mine: true }));
    expect(names(p.base)).toEqual(['mine']);
    expect(p.base[0].time).toBeCloseTo(0.592 % mineDur, 5); // run() steps 16 ms: its last plan is at 592
    expect(d.mineTime).toBeCloseTo(p.base[0].time, 9);
  });
  it('crouch without a node is the plain crouch; standing at a node is idle; in the air is not mining', () => {
    expect(names(run(new AnimDriver('axe'), 0, 600, () => ({ flags: 3 })).base)).toEqual(['crouch']);
    expect(names(run(new AnimDriver('axe'), 0, 600, () => ({ flags: 2, mine: true })).base)).toEqual(['idle']);
    const air = new AnimDriver('axe');
    expect(names(run(air, 0, 600, () => ({ flags: 1, mine: true, vy: -1 })).base)).not.toContain('mine');
    expect(air.mineTime).toBeNull();
  });
  it('counts one strike each time the shown clip passes its contact marker, across the wrap', () => {
    const d = new AnimDriver('staff');
    run(d, 0, contactMs - 20, () => ({ flags: 3, mine: true }));
    expect(d.mineStrikes).toBe(0);
    run(d, contactMs - 4, contactMs + 30, () => ({ flags: 3, mine: true }));
    expect(d.mineStrikes).toBe(1);
    // two more loops: two more strikes, one each
    run(d, contactMs + 46, contactMs + 46 + 2 * mineDur * 1000, () => ({ flags: 3, mine: true }));
    expect(d.mineStrikes).toBe(3);
  });
  it('a skill covering the base (full layer) hides the pickaxe and makes no strike', () => {
    const d = new AnimDriver('shieldSword');
    run(d, 0, 300, () => ({ flags: 3, mine: true }));
    const n = d.mineStrikes;
    run(d, 316, 900, (t) => ({ flags: 3, mine: true, action: melee(316), state: t < 516 ? St.Startup : St.Active, gateByState: false }));
    expect(d.mineTime).toBeNull();
    expect(d.mineStrikes).toBe(n);
  });
  it('stops: crouch released crossfades back out of mine and the pickaxe goes', () => {
    const d = new AnimDriver('bow');
    run(d, 0, 600, () => ({ flags: 3, mine: true }));
    expect(d.mineTime).not.toBeNull();
    run(d, 616, 1200, () => ({ flags: 2, mine: true }));
    expect(d.mineTime).toBeNull();
  });
});

describe('AnimDriver: town emotes (Task 11)', () => {
  it('a looping emote plays on the base layer while still on the ground and loops from its start', () => {
    const d = new AnimDriver('axe');
    run(d, 0, 200);
    const p = run(d, 216, 1016, () => ({ emote: 'wave' }));
    expect(top(p.base)).toBe('emote_wave');
    expect(p.base.find((s) => s.clip === 'emote_wave')!.time).toBeCloseTo(((1016 - 216) / 1000) % 1.2, 5);
    expect(d.emoteShown).toBe(true);
    expect(names(run(d, 1032, 4000, () => ({ emote: 'wave' })).base)).toEqual(['emote_wave']);
  });
  it('a one-shot emote plays once, then the body is back to idle (the emote still set)', () => {
    const d = new AnimDriver('staff');
    run(d, 0, 200);
    expect(top(run(d, 216, 900, () => ({ emote: 'bow' })).base)).toBe('emote_bow');
    const after = run(d, 916, 2600, () => ({ emote: 'bow' }));
    expect(names(after.base)).toEqual(['idle']);
    expect(d.emoteShown).toBe(false);
  });
  it('a one-shot seen mid-way (a fresh rig) is not replayed; a loop is', () => {
    expect(names(run(new AnimDriver('axe'), 0, 600, () => ({ emote: 'cheer' })).base)).toEqual(['idle']);
    expect(names(run(new AnimDriver('axe'), 0, 600, () => ({ emote: 'sit' })).base)).toEqual(['emote_sit']);
  });
  it('movement cancels the emote: walking replaces it and stopping again does not bring it back', () => {
    const d = new AnimDriver('daggers');
    run(d, 0, 600, () => ({ emote: 'clap' }));
    const walk = run(d, 616, 1200, (t) => ({ emote: 'clap', z: -(t - 616) * 0.004 }));
    expect(names(walk.base)).not.toContain('emote_clap');
    const still = run(d, 1216, 2400, () => ({ emote: 'clap', z: -(1200 - 616) * 0.004 }));
    expect(names(still.base)).toEqual(['idle']);
    expect(d.emoteShown).toBe(false);
    // a new emote (the id cleared, then sent again) plays again
    run(d, 2416, 2500, () => ({ emote: null, z: -(1200 - 616) * 0.004 }));
    expect(top(run(d, 2516, 3200, () => ({ emote: 'clap', z: -(1200 - 616) * 0.004 })).base)).toBe('emote_clap');
  });
  it('the same one-shot pressed again (a new emotePress) plays again; emotePlaying follows the clip', () => {
    const d = new AnimDriver('staff');
    run(d, 0, 200);
    expect(top(run(d, 216, 600, () => ({ emote: 'bow', emotePress: 1 })).base)).toBe('emote_bow');
    expect(d.emotePlaying).toBe(true);
    expect(names(run(d, 616, 2600, () => ({ emote: 'bow', emotePress: 1 })).base)).toEqual(['idle']);
    expect(d.emotePlaying).toBe(false);
    // pressed again, same id, no move: the bow starts over from its start
    const again = run(d, 2616, 2712, () => ({ emote: 'bow', emotePress: 2 }));
    expect(d.emotePlaying).toBe(true);
    expect(again.base.find((s) => s.clip === 'emote_bow')!.time).toBeCloseTo((2712 - 2616) / 1000, 5);
    expect(top(run(d, 2728, 3000, () => ({ emote: 'bow', emotePress: 2 })).base)).toBe('emote_bow');
    expect(d.emotePlaying).toBe(true);
    // a re-press after a move also replays it
    run(d, 3016, 3400, (t) => ({ emote: 'bow', emotePress: 2, z: -(t - 3016) * 0.004 }));
    expect(d.emotePlaying).toBe(false);
    run(d, 3416, 4000, () => ({ emote: 'bow', emotePress: 2, z: -(3400 - 3016) * 0.004 }));
    expect(d.emotePlaying).toBe(false);
    expect(top(run(d, 4016, 4400, () => ({ emote: 'bow', emotePress: 3, z: -(3400 - 3016) * 0.004 })).base)).toBe('emote_bow');
  });
  it('a loop pressed again restarts from its start; a remote (no emotePress) re-press is the id cleared then set', () => {
    const d = new AnimDriver('axe');
    run(d, 0, 200);
    run(d, 216, 1000, () => ({ emote: 'wave', emotePress: 1 }));
    const p = run(d, 1016, 1100, () => ({ emote: 'wave', emotePress: 2 }));
    expect(p.base.find((s) => s.clip === 'emote_wave')!.time).toBeCloseTo((1096 - 1016) / 1000, 5);
    const r = new AnimDriver('axe');
    run(r, 0, 200);
    run(r, 216, 2600, () => ({ emote: 'cheer' }));
    expect(r.emotePlaying).toBe(false);
    run(r, 2616, 2700, () => ({ emote: null })); // the town's gap snapshot
    expect(top(run(r, 2716, 3000, () => ({ emote: 'cheer' })).base)).toBe('emote_cheer');
    expect(r.emotePlaying).toBe(true);
  });
  it('no emote in the air, crouched, or for an id without a clip', () => {
    expect(names(run(new AnimDriver('axe'), 0, 600, () => ({ emote: 'wave', flags: 3 })).base)).toEqual(['crouch']);
    expect(names(run(new AnimDriver('axe'), 0, 600, () => ({ emote: 'wave', flags: 0, vy: -1 })).base)).not.toContain('emote_wave');
    expect(names(run(new AnimDriver('axe'), 0, 600, () => ({ emote: 'nope' })).base)).toEqual(['idle']);
    expect(names(run(new AnimDriver('dummy'), 0, 600, () => ({ emote: 'wave' })).base)).toEqual(['idle']);
  });
});

describe('AnimDriver P2 gathering', () => {
  it('a gather clip plays on the ground and still without the crouch flag; walking ends it, standing still resumes it', () => {
    const d = new AnimDriver('axe');
    for (const clip of ['chop', 'sickle', 'forage', 'scoop', 'mine']) {
      const p = run(d, 0, 600, () => ({ flags: 2, gather: clip }));
      expect(names(p.base), clip).toEqual([clip]);
      expect(d.gatherShownClip).toBe(clip);
      run(d, 616, 900, () => ({ flags: 2, gather: null }));
      expect(d.gatherShownClip).toBeNull();
    }
    const w = new AnimDriver('axe');
    const p = run(w, 0, 800, (t) => ({ flags: 2, gather: 'chop', x: t / 300 }));
    expect(names(p.base)).not.toContain('chop');
    expect(w.gatherShownClip).toBeNull();
  });
  it('the cast plays once, then the rod hold loops', () => {
    const d = new AnimDriver('bow');
    const a = run(d, 0, 600, () => ({ flags: 2, gather: 'fish_cast' }));
    expect(names(a.base)).toEqual(['fish_cast']);
    const b = run(d, 616, 3000, () => ({ flags: 2, gather: 'fish_cast' }));
    expect(names(b.base)).toEqual(['fish_hold']);
    expect(d.gatherShownClip).toBe('fish_cast');
  });
  it('mining through the gather input counts strikes like the crouch rule', () => {
    const d = new AnimDriver('staff');
    run(d, 0, 2000, () => ({ flags: 2, gather: 'mine' }));
    expect(d.mineTime).not.toBeNull();
    expect(d.mineStrikes).toBeGreaterThanOrEqual(2);
  });
  it('in the air no gather clip plays', () => {
    const d = new AnimDriver('axe');
    expect(names(run(d, 0, 400, () => ({ flags: 0, gather: 'chop', vy: -1 })).base)).not.toContain('chop');
  });
});
