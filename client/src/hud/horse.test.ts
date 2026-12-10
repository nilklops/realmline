import { describe, expect, it } from 'vitest';
import { HorseCasting, HorseDown } from '../protocol';
import { horseShown } from './horse';
import { horseAction } from './actionbar';

const base = { hp: 400, maxHp: 500, flags: 0, wait: 0, mounted: false, castMs: 1500, combatMs: 0 };

describe('horse HUD (M14)', () => {
  it('shows the horse HP, riding, the cast progress, the cooldown and the combat lock', () => {
    expect(horseShown(base)).toEqual({ share: 0.8, num: '400 / 500', tag: '', cls: '' });
    expect(horseShown({ ...base, mounted: true }).tag).toBe('騎乗中');
    const c = horseShown({ ...base, flags: HorseCasting, wait: 0.5 });
    expect(c.cls).toBe('cast');
    expect(c.share).toBeCloseTo(2 / 3, 5);
    const d = horseShown({ ...base, hp: 120, flags: HorseDown, wait: 31.2 });
    expect(d).toMatchObject({ cls: 'down', num: '32s', tag: '休養中' });
    expect(horseShown({ ...base, combatMs: 2100 })).toMatchObject({ cls: 'lock', tag: '戦闘中 3s' });
  });

  it('labels the R button by what it does now', () => {
    expect(horseAction({ mounted: false, casting: false, why: null }).label).toBe('馬');
    expect(horseAction({ mounted: true, casting: false, why: 'x' })).toMatchObject({ label: '降りる', why: null, on: true });
    expect(horseAction({ mounted: false, casting: true, why: null }).label).toBe('やめる');
    expect(horseAction({ mounted: false, casting: false, why: '戦闘中は馬を呼べません' }).why).toBe('戦闘中は馬を呼べません');
  });
});
