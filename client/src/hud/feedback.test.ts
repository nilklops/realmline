import { describe, expect, it } from 'vitest';
import { FXT } from '../master';
import { DmgMerge, EnemyFocus, HitMarker, KillFeed, type PlateBox, PlateScratch, declutterPlates, platePrio, plateSize, textPx, floatClass, floatRole, groupMine, numberText, plateShow, heartbeat, markerKind, ringAlpha, screenAngle, trailStep, vignetteAt, vignetteStrength, wordFloatShows } from './feedback';

const FB = FXT.feedback;

describe('hit marker', () => {
  it('white for light and medium hits, orange for heavy, red on a kill', () => {
    expect(markerKind(0, false)).toBe('normal');
    expect(markerKind(1, false)).toBe('normal');
    expect(markerKind(2, false)).toBe('heavy');
    expect(markerKind(0, true)).toBe('kill');
    expect(markerKind(2, true)).toBe('kill');
  });

  it('counts hits inside the combo window and starts over after it', () => {
    const m = new HitMarker();
    m.hit(1000, 'normal');
    m.hit(1000 + FB.combo_ms - 1, 'normal');
    m.hit(1000 + 2 * FB.combo_ms - 2, 'normal');
    expect(m.count).toBe(3);
    m.hit(1000 + 4 * FB.combo_ms, 'normal');
    expect(m.count).toBe(1);
  });

  it('keeps the strongest kind of a combo; a kill turns it red and shows longer', () => {
    const m = new HitMarker();
    m.hit(0, 'heavy');
    m.hit(50, 'normal');
    expect(m.kind).toBe('heavy');
    m.kill(80);
    expect(m.kind).toBe('kill');
    expect(m.visible(80 + FB.marker_ms + 10)).toBe(true);
    expect(m.visible(80 + FB.marker_kill_ms + 1)).toBe(false);
  });

  it('fades out over its time and is hidden before any hit', () => {
    const m = new HitMarker();
    expect(m.visible(0)).toBe(false);
    m.hit(100, 'normal');
    expect(m.fade(100)).toBe(1);
    expect(m.fade(100 + FB.marker_ms * 0.9)).toBeLessThan(0.5);
    expect(m.fade(100 + FB.marker_ms - 1)).toBeLessThan(0.05);
    expect(m.fade(100 + FB.marker_ms + 1)).toBe(0);
    // the pulse: big at once, back to 1 by the end
    expect(m.pulse(100)).toBeGreaterThan(1.2);
    expect(m.pulse(100 + FB.marker_ms)).toBe(1);
  });
});

describe('hit marker visibility (fix round 1)', () => {
  it('stays fully opaque for marker_hold_ms, then fades linearly', () => {
    expect(FB.marker_hold_ms).toBeGreaterThanOrEqual(120);
    expect(FB.marker_hold_ms).toBeLessThan(FB.marker_ms);
    const m = new HitMarker();
    m.hit(0, 'normal');
    expect(m.fade(FB.marker_hold_ms)).toBe(1);
    // a screenshot or glance up to ~180 ms after the hit still sees a strong marker (the old (1-k)^2 was 0.25 at 120 ms)
    expect(m.fade(180)).toBeGreaterThan(0.6);
    const mid = FB.marker_hold_ms + (FB.marker_ms - FB.marker_hold_ms) / 2;
    expect(m.fade(mid)).toBeCloseTo(0.5, 2);
    // monotone, never negative
    let last = 1;
    for (let t = 0; t <= FB.marker_ms; t += 5) {
      const f = m.fade(t);
      expect(f).toBeLessThanOrEqual(last + 1e-9);
      expect(f).toBeGreaterThanOrEqual(0);
      last = f;
    }
  });
  it('a kill marker holds then fades over its longer time', () => {
    const m = new HitMarker();
    m.kill(0);
    expect(m.fade(FB.marker_hold_ms)).toBe(1);
    expect(m.fade(FB.marker_ms)).toBeGreaterThan(0.6);
    expect(m.fade(FB.marker_kill_ms + 1)).toBe(0);
  });
});

describe('target ring at melee range (fix round 1)', () => {
  it('hides within ring_hide_m, so it never wraps my own legs, and is full by ring_full_m', () => {
    expect(FB.ring_hide_m).toBeGreaterThanOrEqual(2.5);
    expect(ringAlpha(0)).toBe(0);
    expect(ringAlpha(1.2)).toBe(0); // the usual melee spacing: target at or behind my feet
    expect(ringAlpha(FB.ring_hide_m)).toBe(0);
    expect(ringAlpha((FB.ring_hide_m + FB.ring_full_m) / 2)).toBeCloseTo(0.5, 5);
    expect(ringAlpha(FB.ring_full_m)).toBe(1);
    expect(ringAlpha(20)).toBe(1);
    expect(ringAlpha(Number.NaN)).toBe(0);
  });
});

describe('damage numbers', () => {
  it('names whose hit it is', () => {
    expect(floatRole(7, 3, 7)).toBe('mine');
    expect(floatRole(3, 7, 7)).toBe('me');
    expect(floatRole(3, 4, 7)).toBe('other');
    // my own DoT on myself is still damage to me
    expect(floatRole(7, 7, 7)).toBe('me');
  });

  it('mine are the big bold ones (heavy pops more), mine taken red; others show no number', () => {
    expect(floatClass('mine', 0)).toBe('dmg-mine');
    expect(floatClass('mine', 2)).toBe('dmg-mine heavy');
    expect(floatClass('me', 1)).toBe('dmg-me');
    expect(floatClass('other', 1)).toBeNull();
    expect(floatClass('other', 2)).toBeNull();
  });
});

describe('damage numbers for a crowd', () => {
  const h = (dst: number, amount: number, skill: string, x = 0, tier: 0 | 1 | 2 = 1) => ({ dst, amount, skill, tier, p: [x, 1, 0], wall: 100 });

  it('one skill over two or more targets in a frame is one area total at their centre', () => {
    const out = groupMine([h(1, 100, 'storm', 0), h(2, 120, 'storm', 4), h(3, 80, 'storm', 8, 2), h(9, 50, 'axe')]);
    expect(out).toHaveLength(2);
    const a = out.find((o) => o.area)!;
    expect(a).toMatchObject({ key: 'a:storm', amount: 300, n: 3, x: 4, tier: 2 });
    expect(out.find((o) => !o.area)).toMatchObject({ key: 't:9', amount: 50, n: 1 });
  });

  it('a multi-hit on one target in one frame stays a per-target number', () => {
    const out = groupMine([h(1, 60, 'tri'), h(1, 60, 'tri')]);
    expect(out.map((o) => [o.key, o.amount, o.area])).toEqual([['t:1', 60, false], ['t:1', 60, false]]);
  });

  it('hits under one key add up within merge_ms of the last, and start over after it or after merge_max_ms', () => {
    const m = new DmgMerge<string>();
    expect(m.add('t:1', 100, 1, 0)).toEqual({ total: 100, n: 1, h: null });
    m.attach('t:1', 'H');
    expect(m.add('t:1', 50, 1, FB.merge_ms - 1)).toEqual({ total: 150, n: 1, h: 'H' });
    expect(m.add('t:1', 10, 1, 2 * FB.merge_ms + 5)).toEqual({ total: 10, n: 1, h: null });
    // a steady stream still breaks after merge_max_ms
    const k = new DmgMerge<string>();
    let t = 0, r = k.add('a', 1, 1, t);
    while (t < FB.merge_max_ms + FB.merge_ms) {
      t += FB.merge_ms - 10;
      r = k.add('a', 1, 1, t);
      if (r.total === 1 && t > 0) break;
    }
    expect(r.total).toBe(1);
    expect(t).toBeGreaterThan(FB.merge_max_ms);
  });

  it('an area total keeps the most targets it reached', () => {
    const m = new DmgMerge<string>();
    m.add('a:x', 100, 3, 0);
    expect(m.add('a:x', 100, 2, 100)).toMatchObject({ total: 200, n: 3 });
    expect(numberText(2140, 7)).toBe('×7 2,140');
    expect(numberText(380, 1)).toBe('380');
  });
});

describe('name plates by side and distance', () => {
  it('squad always full; other allies full near, a dot far', () => {
    expect(plateShow(true, true, 60, false, false)).toBe('full');
    expect(plateShow(true, false, FB.ally_name_m, false, false)).toBe('full');
    expect(plateShow(true, false, FB.ally_name_m + 1, false, false)).toBe('dot');
  });
  it('enemies: named only as my target or focus, a nameless bar near, else nothing', () => {
    expect(plateShow(false, false, 45, true, false)).toBe('full');
    expect(plateShow(false, false, 45, false, true)).toBe('full');
    expect(plateShow(false, false, FB.enemy_bar_m, false, false)).toBe('bar');
    expect(plateShow(false, false, FB.enemy_bar_m + 1, false, false)).toBe('none');
  });
});

describe('kill feed', () => {
  it('newest first, at most feed_max lines, tagged own kill / own death', () => {
    const f = new KillFeed();
    for (let i = 0; i < FB.feed_max + 2; i++) f.add(i * 10, `a${i}`, `b${i}`, i === FB.feed_max + 1 ? 'kill' : null);
    const lines = f.lines;
    expect(lines.length).toBe(FB.feed_max);
    expect(lines[0].killer).toBe(`a${FB.feed_max + 1}`);
    expect(lines[0].tag).toBe('kill');
    expect(lines[FB.feed_max - 1].killer).toBe('a2');
    f.add(100, 'x', 'me', 'death');
    expect(f.lines[0].tag).toBe('death');
  });

  it("others' kills in one cell group into an army line that counts on and moves to the top", () => {
    const f = new KillFeed(0);
    f.add(0, 'a', 'b', null, 0, 1, 'ほ5');
    expect(f.lines[0]).toMatchObject({ killer: 'a', cell: 'ほ5' });
    expect(f.lines[0].allyDown).toBeUndefined();
    f.add(100, 'c', 'd', null, 1, 0, 'い1');
    f.add(200, 'e', 'f', null, 1, 0, 'ほ5');
    f.add(300, 'g', 'h', null, 0, 1, 'ほ5');
    expect(f.lines).toHaveLength(2);
    expect(f.lines[0]).toMatchObject({ cell: 'ほ5', allyDown: 1, enemyDown: 2, at: 300 });
    // my own kills stay named lines, even in that cell
    f.add(400, 'me', 'x', 'kill', 0, 1, 'ほ5');
    expect(f.lines[0]).toMatchObject({ tag: 'kill', killer: 'me' });
    expect(f.lines[1].enemyDown).toBe(2);
    // past feed_group_ms from the cell's first kill, a new group starts
    f.add(FB.feed_group_ms + 1, 'i', 'j', null, 0, 1, 'ほ5');
    expect(f.lines[0].allyDown).toBeUndefined();
  });

  it('a line expires after feed_ms; prune says whether anything changed', () => {
    const f = new KillFeed();
    f.add(0, 'a', 'b', null);
    f.add(1000, 'c', 'd', null);
    expect(f.prune(FB.feed_ms - 1)).toBe(false);
    expect(f.prune(FB.feed_ms + 1)).toBe(true);
    expect(f.lines.map((l) => l.killer)).toEqual(['c']);
    expect(f.prune(FB.feed_ms + 1001)).toBe(true);
    expect(f.lines.length).toBe(0);
    expect(f.prune(FB.feed_ms + 2000)).toBe(false);
  });
});

describe('being hit', () => {
  it('the arc points at the attacker relative to the view: ahead 0, right +90°, behind 180°', () => {
    // looking down −z (yaw 0)
    const fx = 0, fz = -1;
    expect(screenAngle(fx, fz, 0, -5)).toBeCloseTo(0);
    expect(screenAngle(fx, fz, 5, 0)).toBeCloseTo(Math.PI / 2);
    expect(screenAngle(fx, fz, -5, 0)).toBeCloseTo(-Math.PI / 2);
    expect(Math.abs(screenAngle(fx, fz, 0, 5))).toBeCloseTo(Math.PI);
    // looking down +x: an attacker at +z is on the right
    expect(screenAngle(1, 0, 0, 3)).toBeCloseTo(Math.PI / 2);
    // forward not normalised: same answer
    expect(screenAngle(4, 0, 0, 3)).toBeCloseTo(Math.PI / 2);
  });

  it('the red edge grows with the damage share and fades', () => {
    const small = vignetteStrength(5, 1000), big = vignetteStrength(400, 1000);
    expect(small).toBeGreaterThanOrEqual(FB.vignette_min);
    expect(big).toBeGreaterThan(small);
    expect(vignetteStrength(5000, 1000)).toBe(1);
    expect(vignetteStrength(0, 0)).toBe(FB.vignette_min);
    expect(vignetteAt(0.8, 0)).toBeCloseTo(0.8);
    expect(vignetteAt(0.8, FB.vignette_ms / 2)).toBeLessThan(0.8);
    expect(vignetteAt(0.8, FB.vignette_ms)).toBe(0);
    expect(vignetteAt(0.8, -1)).toBe(0);
  });

  it('low HP beats under low_hp only (and not when dead)', () => {
    expect(heartbeat(500, 1000, 0)).toBe(0);
    expect(heartbeat(0, 1000, 0)).toBe(0);
    let max = 0, min = 1;
    for (let t = 0; t < FB.heartbeat_ms; t += 10) {
      const h = heartbeat(200, 1000, t);
      max = Math.max(max, h);
      min = Math.min(min, h);
    }
    expect(max).toBeGreaterThan(0.5);
    expect(min).toBeLessThan(0.3);
    // lower HP beats harder
    let max2 = 0;
    for (let t = 0; t < FB.heartbeat_ms; t += 10) max2 = Math.max(max2, heartbeat(50, 1000, t));
    expect(max2).toBeGreaterThan(max);
  });
});

describe('enemy HP trail', () => {
  it('the lost chunk holds, then falls to the HP; healing pulls it up at once', () => {
    expect(trailStep(0.8, 0.5, 0, 0.016)).toBe(0.8);
    expect(trailStep(0.8, 0.5, FB.trail_hold_ms - 1, 0.1)).toBe(0.8);
    const t = trailStep(0.8, 0.5, FB.trail_hold_ms + 1, 0.1);
    expect(t).toBeCloseTo(0.8 - FB.trail_fall_per_s * 0.1);
    expect(trailStep(0.52, 0.5, FB.trail_hold_ms + 1, 1)).toBe(0.5);
    expect(trailStep(0.3, 0.6, 0, 0.016)).toBe(0.6);
  });

  it('a body I hit is focused for focus_ms; its trail follows its drawn HP drops', () => {
    const f = new EnemyFocus();
    expect(f.focused(5, 0)).toBe(false);
    f.step(5, 1, 0, 0.016);
    f.mark(5, 100);
    expect(f.focused(5, 100 + FB.focus_ms - 1)).toBe(true);
    expect(f.focused(5, 100 + FB.focus_ms + 1)).toBe(false);
    // the drawn HP drops from 1 to 0.6: the trail stays at 1 for the hold
    expect(f.step(5, 0.6, 200, 0.016)).toBe(1);
    expect(f.step(5, 0.6, 200 + FB.trail_hold_ms - 1, 0.016)).toBe(1);
    expect(f.step(5, 0.6, 200 + FB.trail_hold_ms + 1, 0.1)).toBeLessThan(1);
    // a second drop restarts the hold from the current trail
    const before = f.step(5, 0.6, 200 + FB.trail_hold_ms + 2, 0);
    expect(f.step(5, 0.3, 900, 0.016)).toBeCloseTo(before);
    f.forget(5);
    expect(f.focused(5, 901)).toBe(false);
  });
});

describe('plate declutter', () => {
  const box = (sx: number, sy: number, prio: number, want: 'full' | 'bar' = 'full', keep = false): PlateBox =>
    ({ sx, sy, w: 80, h: 22, bw: 46, bh: 8, prio, want, keep, outY: NaN, outMode: 'none' });
  const overlap = (a: PlateBox, b: PlateBox) => {
    const wa = a.outMode === 'full' ? a.w : a.bw, ha = a.outMode === 'full' ? a.h : a.bh;
    const wb = b.outMode === 'full' ? b.w : b.bw, hb = b.outMode === 'full' ? b.h : b.bh;
    return Math.abs(a.sx - b.sx) < (wa + wb) / 2 && a.outY - ha < b.outY && b.outY - hb < a.outY;
  };

  it('tunables', () => {
    expect([FB.plate_full_max, FB.plate_nudges, FB.plate_gap_px, FB.plate_lift_max_px]).toEqual([6, 3, 2, 48]);
  });

  it('priority: my target, then a focus, then the nearest', () => {
    expect(platePrio(true, false, 40)).toBeLessThan(platePrio(false, true, 1));
    expect(platePrio(false, true, 40)).toBeLessThan(platePrio(false, false, 1));
    expect(platePrio(false, false, 5)).toBeLessThan(platePrio(false, false, 6));
  });

  it('apart plates stay where they are, full', () => {
    const b = [box(100, 100, 3), box(300, 100, 2)];
    expect(declutterPlates(b, 2, new PlateScratch())).toBe(2);
    expect(b.map((x) => [x.outMode, x.outY])).toEqual([['full', 100], ['full', 100]]);
  });

  it('an overlapping plate moves up just past the one placed first (by priority, not by order given)', () => {
    const b = [box(110, 105, 50), box(100, 100, 0)];
    declutterPlates(b, 2, new PlateScratch());
    expect(b[1]).toMatchObject({ outMode: 'full', outY: 100 }); // the target keeps its spot
    expect(b[0].outMode).toBe('full');
    expect(b[0].outY).toBe(100 - 22 - FB.plate_gap_px);
    expect(overlap(b[0], b[1])).toBe(false);
  });

  it('a pile of plates on one spot: the first few stack up, the rest lose their names, then hide; kept ones stay bars', () => {
    const b = Array.from({ length: 9 }, (_, i) => box(200, 300, 10 + i));
    b[8].keep = true;
    b[8].prio = 1; // a focus: placed second
    declutterPlates(b, 9, new PlateScratch());
    const full = b.filter((x) => x.outMode === 'full');
    // 48 px of lift holds the base plate and two nudged ones (24 px each)
    expect(full.length).toBe(3);
    expect(b[8].outMode).toBe('full');
    const shown = b.filter((x) => x.outMode !== 'none');
    for (const x of shown) for (const y of shown) if (x !== y && !(x.keep && x.outMode === 'bar')) expect(overlap(x, y)).toBe(false);
    for (const x of shown) expect(300 - x.outY).toBeLessThanOrEqual(FB.plate_lift_max_px);
    expect(b.some((x) => x.outMode === 'none')).toBe(true);
  });

  it('a kept plate that fits nowhere stays a bar at its own spot', () => {
    const b = [box(200, 300, 0), box(200, 300, 1, 'full', true)];
    declutterPlates(b, 2, new PlateScratch(), 6, 0, 2, 0);
    expect(b[1]).toMatchObject({ outMode: 'bar', outY: 300 });
  });

  it('at most plate_full_max plates are named, the nearest; the rest are bars', () => {
    const b = Array.from({ length: 10 }, (_, i) => box(i * 200, 100, platePrio(false, false, 10 - i)));
    expect(declutterPlates(b, 10, new PlateScratch())).toBe(FB.plate_full_max);
    expect(b.slice(10 - FB.plate_full_max).every((x) => x.outMode === 'full')).toBe(true);
    expect(b.slice(0, 10 - FB.plate_full_max).every((x) => x.outMode === 'bar')).toBe(true);
  });

  it('dots and none pass through; bars nudge too', () => {
    const b = [box(100, 100, 0, 'bar'), box(100, 100, 1, 'bar'), { ...box(100, 100, 2), want: 'dot' as const }];
    declutterPlates(b, 3, new PlateScratch());
    expect(b[0]).toMatchObject({ outMode: 'bar', outY: 100 });
    expect(b[1]).toMatchObject({ outMode: 'bar', outY: 100 - 8 - FB.plate_gap_px });
    expect(b[2]).toMatchObject({ outMode: 'dot', outY: 100 });
  });

  it('reuses its scratch (more than its first capacity is fine)', () => {
    const sc = new PlateScratch();
    const b = Array.from({ length: 100 }, (_, i) => box((i % 10) * 100, Math.floor(i / 10) * 40 + 50, i, 'bar'));
    declutterPlates(b, 100, sc);
    const rects = sc.rects, order = sc.order;
    declutterPlates(b, 100, sc);
    expect(sc.rects).toBe(rects);
    expect(sc.order).toBe(order);
    expect(b.every((x) => x.outMode === 'bar')).toBe(true);
  });

  it('plate sizes: a bar is the track alone; the target name is wider and taller; tag lines add height', () => {
    const o = [0, 0];
    plateSize(textPx('ボット太郎', 12), 0, 'bar', false, false, o);
    expect(o).toEqual([46, 8]);
    plateSize(60, 0, 'bar', true, false, o);
    expect(o).toEqual([106, 12]);
    plateSize(60, 0, 'full', false, false, o);
    const [w, h] = o;
    plateSize(60, 1, 'full', false, false, o);
    expect(o[1]).toBe(h + 13);
    plateSize(60, 0, 'full', false, true, o);
    expect(o[0]).toBeGreaterThan(w);
    expect(o[1]).toBeGreaterThan(h);
    expect(textPx('ab', 10)).toBeCloseTo(12);
    expect(textPx('あい', 10)).toBe(20);
  });
});

describe('wordFloatShows (mass war: status words only where I am involved)', () => {
  it('shows on me, on my target and from me; hides others on others', () => {
    expect(wordFloatShows(1, 7, 1, 9)).toBe(true);
    expect(wordFloatShows(1, 7, 7, 9)).toBe(true);
    expect(wordFloatShows(1, 7, 5, 1)).toBe(true);
    expect(wordFloatShows(1, 7, 5, 9)).toBe(false);
    expect(wordFloatShows(1, -1, 5, -1)).toBe(false);
  });
});
