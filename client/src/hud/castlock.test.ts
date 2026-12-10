import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { skill } from '../master';
import { St } from '../protocol';
import { READY_FLASH_MS, castLock } from './castlock';

describe('castLock', () => {
  const act = { skill: 'axe_strike', t0: 1000, startup: 200, active: 100, recovery: 450 };

  it('the sweep runs over startup+active+recovery', () => {
    expect(castLock(St.Startup, act, 1375)).toEqual({ locked: true, skill: 'axe_strike', left: 0.5 });
    expect(castLock(St.Startup, act, 1000)).toEqual({ locked: true, skill: 'axe_strike', left: 1 });
  });

  it('a predicted press locks before the server state arrives', () => {
    expect(castLock(St.Idle, act, 1010).locked).toBe(true);
    expect(castLock(St.Idle, act, 1010).skill).toBe('axe_strike');
  });

  it("the lock ends with the skill's time", () => {
    expect(castLock(St.Idle, act, 1750)).toEqual({ locked: false, skill: null, left: 0 });
  });

  it('a server state in Startup..Recovery locks without an action', () => {
    expect(castLock(St.Recovery, null, 0)).toEqual({ locked: true, skill: null, left: 0 });
    expect(castLock(St.Startup, null, 0).locked).toBe(true);
    expect(castLock(St.Active, null, 0).locked).toBe(true);
    expect(castLock(St.Step, null, 0)).toEqual({ locked: false, skill: null, left: 0 });
    expect(castLock(St.Jump, null, 0)).toEqual({ locked: false, skill: null, left: 0 });
  });

  it('timings are the master values', () => {
    const raw = JSON.parse(readFileSync(new URL('../../../data/master.json', import.meta.url), 'utf8')) as {
      skills: { id: string; startup_ms: number; active_ms: number; recovery_ms: number }[];
    };
    const row = raw.skills.find((s) => s.id === 'axe_strike')!;
    const sk = skill('axe_strike')!;
    expect([sk.startup_ms, sk.active_ms, sk.recovery_ms]).toEqual([row.startup_ms, row.active_ms, row.recovery_ms]);
  });

  it('the ready flash is short', () => {
    expect(READY_FLASH_MS).toBe(250);
  });
});
