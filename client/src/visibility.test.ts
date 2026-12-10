import { describe, expect, it } from 'vitest';
import { type ActorRig, makeRig } from './rigs';
import type { SkinRig } from './anim/skinrig';
import { St } from './protocol';
import { MASTER } from './master';
import { STATUS_ORDER, hasStatus, lookFor, stealthNoticeHides } from './visibility';

const statuses = ['stun', 'slow', 'snare', 'stealth'];

describe('hasStatus', () => {
  it('reads only the bit of the named status', () => {
    expect(hasStatus(1 << 3, statuses, 'stealth')).toBe(true);
    expect(hasStatus(1 << 3, statuses, 'snare')).toBe(false);
    expect(hasStatus(1 << 2, statuses, 'snare')).toBe(true);
    expect(hasStatus(0, statuses, 'stealth')).toBe(false);
    expect(hasStatus(0xff, statuses, 'nope')).toBe(false);
  });
});

describe('lookFor', () => {
  const me = { team: 0 };
  it('shows a stealthed enemy as a shimmer without a plate', () => {
    expect(lookFor({ team: 1, stealth: true }, me)).toEqual({ look: 'enemyShimmer', plate: false });
  });
  it('keeps a stealthed ally visible, translucent, with a plate', () => {
    expect(lookFor({ team: 0, stealth: true }, me)).toEqual({ look: 'allyStealth', plate: true });
  });
  it('draws a plain actor normally with a plate', () => {
    expect(lookFor({ team: 1, stealth: false }, me)).toEqual({ look: 'normal', plate: true });
    expect(lookFor({ team: 0, stealth: false }, me)).toEqual({ look: 'normal', plate: true });
  });
});

describe('stealthNoticeHides', () => {
  it('hides only for an enemy whose stealth turns on', () => {
    expect(stealthNoticeHides({ status: 'stealth', on: true }, 1, 0)).toBe(true);
    expect(stealthNoticeHides({ status: 'stealth', on: true }, 0, 0)).toBe(false);
    expect(stealthNoticeHides({ status: 'stealth', on: false }, 1, 0)).toBe(false);
    expect(stealthNoticeHides({ status: 'slow', on: true }, 1, 0)).toBe(false);
  });
});

describe('Rig.setLook', () => {
  const sample = (state: number) => ({ x: 0, y: 0, z: 0, yaw: 0, state, flags: 0, hp: 1, maxHp: 1, statusBits: 0 });
  const mats = (rig: ActorRig) => (rig as SkinRig).lookMats;
  it('shimmers faintly without a shadow, then restores', () => {
    const rig = makeRig(1, 'guardian', false);
    rig.update(sample(St.Idle), null, 0, 0.016, 0, null, 0);
    rig.setLook('enemyShimmer', 100);
    expect(mats(rig).length).toBeGreaterThanOrEqual(2);
    for (const m of mats(rig)) expect([m.opacity, m.transparent]).toEqual([0.25, true]);
    expect(rig.shadow.visible).toBe(false);
    rig.setLook('normal', 200);
    for (const m of mats(rig)) expect([m.opacity, m.transparent]).toEqual([1, false]);
    expect(rig.shadow.visible).toBe(true);
  });
  it('allyStealth is 0.45 and hidden hides the rig', () => {
    const rig = makeRig(0, undefined, false);
    rig.setLook('allyStealth', 0);
    for (const m of mats(rig)) expect(m.opacity).toBe(0.45);
    rig.setLook('hidden', 0);
    expect(rig.root.visible).toBe(false);
  });
  it('a dead rig stays at or below 0.45, and a respawn restores every material', () => {
    const rig = makeRig(1, 'guardian', false);
    rig.update(sample(St.Dead), null, 0, 0.016, 0, null, 0);
    rig.update(sample(St.Dead), null, 800, 0.016, 0, null, 0);
    rig.setLook('normal', 0);
    for (const m of mats(rig)) expect(m.opacity).toBeLessThanOrEqual(0.45);
    rig.setLook('enemyShimmer', 0);
    for (const m of mats(rig)) expect(m.opacity).toBeLessThanOrEqual(0.25);
    rig.setLook('normal', 0);
    rig.update(sample(St.Idle), null, 10, 0.016, 0, null, 0);
    for (const m of mats(rig)) expect([m.opacity, m.transparent]).toEqual([1, false]);
  });
});

describe('STATUS_ORDER', () => {
  it('STATUS_ORDER is the server bit order (sorted ids)', () => {
    expect(STATUS_ORDER).toEqual(MASTER.statuses.map((s) => s.id).sort());
  });
});
