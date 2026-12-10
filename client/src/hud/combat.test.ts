import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SUMMON_TYPES, defaultLoadout, skill, summonLoadout, summonSkillDef } from '../master';
import { St } from '../protocol';
import { fakeParent, type FakeEl } from '../fakedom';
import { CAST_FAIL_TEXT, CombatHud, buildPlate, predictsCast, primeMark, pwNeeded, slotBlock, slotSkills, slotView } from './combat';
import { platePrio } from './feedback';
import { ITEM_BLOCK_SHORT, ITEM_ERROR_TEXT, itemBlock } from './econ';

/** every castFail reason the server can send: the Reason literals in
 * server/game.go plus every value castReason returns. "error" is the
 * fallback for an unknown engine error and shows the generic text. */
function serverCastFailReasons(): Set<string> {
  const src = readFileSync(new URL('../../../server/game.go', import.meta.url), 'utf8');
  const codes = new Set<string>();
  for (const m of src.matchAll(/castFailMsg\{[^}]*Reason:\s*"([a-z_]+)"/g)) codes.add(m[1]);
  const fn = src.match(/func castReason\(err error\) string \{([\s\S]*?)\n\}/);
  if (!fn) throw new Error('castReason not found in server/game.go');
  for (const m of fn[1].matchAll(/return "([a-z_]+)"/g)) codes.add(m[1]);
  codes.delete('error');
  return codes;
}

describe('CAST_FAIL_TEXT', () => {
  it('has Japanese text for every castFail reason the server can send', () => {
    const codes = serverCastFailReasons();
    expect(codes.size).toBeGreaterThanOrEqual(9);
    expect(codes.has('item_lock')).toBe(true);
    for (const c of codes) expect(CAST_FAIL_TEXT[c], c).toBeTruthy();
  });
});

describe('summoned slots', () => {
  const me = { hp: 100, maxHp: 100, pw: 100, maxPw: 100, state: St.Idle, statuses: new Set<string>() };

  it('a summon fills as many slots as its skills; the rest are empty and refused like the server (slot)', () => {
    for (const id of SUMMON_TYPES) {
      const ids = summonLoadout(id);
      const defs = slotSkills(ids, 8, 'war_5');
      expect(defs.length).toBe(8);
      defs.slice(0, ids.length).forEach((d, i) => expect(d?.id, `${id} ${i}`).toBe(ids[i]));
      for (const d of defs.slice(ids.length)) expect(d).toBeUndefined();
      // an empty slot is dark with the empty reason; the server answers castFail slot
      expect(slotBlock(defs[ids.length], me)).toBe('空き');
      expect(CAST_FAIL_TEXT.slot).toMatch(/技がありません/);
    }
    // the cannon carries its range in metres (1.25 blocks of 31.25 m) for the arc preview
    expect(slotSkills(summonLoadout('siege_beast'), 8, 'war_5').find((d) => d?.id === 'cannon')?.range_m).toBeCloseTo(39.0625, 6);
    // on foot the slots are the infantry skills
    expect(slotSkills(['basic_bow'], 8, 'war_5')[0]?.id).toBe('basic_bow');
  });

  it('the item slots say 召喚中 while summoned (before any other reason, as the server checks)', () => {
    const v = { budget: 0, lockUntil: 5000, now: 1000, state: St.Idle, regenUntil: { HP: 0, PW: 0 }, summoned: true };
    expect(itemBlock('regen', v)).toBe('summoned');
    expect(ITEM_BLOCK_SHORT.summoned).toBe('召喚中');
    expect(ITEM_ERROR_TEXT.summoned).toMatch(/召喚中/);
    expect(itemBlock('regen', { ...v, summoned: false, budget: 60, lockUntil: 0 })).toBeNull();
  });
});

describe('predictsCast', () => {
  const me = { hp: 100, maxHp: 100, pw: 100, maxPw: 100, state: St.Idle, statuses: new Set<string>() };
  const aura = summonSkillDef('dark_aura', 'war_5')!;
  const sickle = summonSkillDef('sickle', 'war_5')!;

  it('starting the channel predicts the stance and telegraph', () => {
    expect(predictsCast(aura, me)).toBe(true);
  });

  it('re-pressing the running channel only stops it: no local stance or telegraph (server sends no cast)', () => {
    expect(predictsCast(aura, me, 'dark_aura')).toBe(false);
    expect(predictsCast(aura, { ...me, pw: 0 }, 'dark_aura')).toBe(false);
  });

  it('another skill while channelling still predicts; a blocked slot never does', () => {
    expect(predictsCast(sickle, me, 'dark_aura')).toBe(true);
    expect(predictsCast(sickle, { ...me, pw: 0 })).toBe(false);
  });
});

describe('name plates', () => {
  /** the few DOM calls buildPlate makes, without a browser */
  class FakeEl {
    className = '';
    textContent = '';
    children: FakeEl[] = [];
    dataset: Record<string, string> = {};
    style: Record<string, string> = {};
    constructor(readonly tagName: string) {}
    appendChild(c: FakeEl) {
      this.children.push(c);
      return c;
    }
    get text(): string {
      return this.textContent + this.children.map((c) => c.text).join('');
    }
  }
  const withDoc = <T>(f: () => T): T => {
    const g = globalThis as { document?: unknown };
    const was = g.document;
    g.document = { createElement: (t: string) => new FakeEl(t) };
    try {
      return f();
    } finally {
      g.document = was;
    }
  };

  it('a bot plate carries a small "BOT" tag before the name; a player plate does not', () => {
    withDoc(() => {
      const parent = new FakeEl('div');
      const bot = buildPlate(parent as unknown as HTMLElement, 'ボット太郎', 1, '', true);
      const tag = (bot.e as unknown as FakeEl).children.find((c) => c.className === 'ptag');
      expect(tag?.textContent).toBe('BOT');
      expect((bot.e as unknown as FakeEl).text).toContain('BOT');
      expect(bot.name.textContent).toBe('ボット太郎');
      const human = buildPlate(parent as unknown as HTMLElement, 'ひと', 0, '', false);
      expect((human.e as unknown as FakeEl).text).not.toContain('BOT');
      expect(parent.children).toHaveLength(2);
    });
  });
});

describe('slot states', () => {
  const me = () => ({ hp: 100, maxHp: 100, pw: 100, maxPw: 100, state: St.Idle as number, statuses: new Set<string>() });
  const free = { locked: false, skill: null, left: 0 };

  it('slotView: empty, Pw short, blocked, locked', () => {
    expect(slotView(undefined, me(), free).why).toBe('空き');
    const cut = skill('wind_cut')!;
    expect(cut.pw_cost).toBe(18);
    expect(slotView(cut, { ...me(), pw: 10 }, free)).toMatchObject({ why: 'Pw不足', nopw: true });
    expect(slotView(cut, { ...me(), state: St.Dead }, free)).toMatchObject({ why: '戦闘不能', nopw: false });
    const lock = { locked: true, skill: 'axe_strike', left: 0.5 };
    expect(slotView(skill('axe_strike')!, me(), lock)).toMatchObject({ locked: true, sweep: 0.5 });
    expect(slotView(skill('whirlwind')!, me(), lock)).toMatchObject({ locked: true, sweep: 0 });
    expect(slotView(skill('axe_strike')!, me(), free)).toMatchObject({ why: null, nopw: false, locked: false, sweep: 0 });
  });

  it('setLoadout clears the sweep and the ready flash', () => {
    const g = globalThis as { document?: unknown };
    const was = g.document;
    const { doc, parent, asHtml } = fakeParent();
    g.document = doc;
    try {
      const hud = new CombatHud(asHtml, defaultLoadout('vanguard'), 8, { family: 'styles', id: 'vanguard', label: 'x' }, () => {});
      const axe = defaultLoadout('vanguard').indexOf('axe_strike');
      expect(axe).toBeGreaterThanOrEqual(0);
      hud.update(me(), 0, { locked: true, skill: 'axe_strike', left: 0.5 }, 0);
      const slots = () => parent.findAll('k-slot').filter((e) => e.find('sweep'));
      expect(slots()[axe].classList.contains('locked')).toBe(true);
      expect(slots()[axe].find('sweep')!.style['--sweep']).toBe('180deg');
      // the lock ends: the cast slot flashes ready
      hud.update(me(), 0, free, 10);
      expect(slots()[axe].classList.contains('flash')).toBe(true);
      hud.update(me(), 0, { locked: true, skill: 'axe_strike', left: 0.5 }, 20);
      hud.setLoadout(summonLoadout('cavalier'), 8, { family: 'summons', id: 'cavalier', label: 'x' }, true);
      const all: FakeEl[] = parent.all();
      expect(all.filter((e) => e.classList.contains('locked') || e.classList.contains('flash'))).toEqual([]);
      const sw = slots()[0].find('sweep')!.style['--sweep'];
      expect(sw === undefined || sw === '0deg').toBe(true);
      // the next frame after a summon (no lock) does not flash a stale skill either
      hud.update(me(), 0, free, 30);
      expect(parent.all().some((e) => e.classList.contains('flash'))).toBe(false);
    } finally {
      g.document = was;
    }
  });

  it('no ready flash when the lock ends on a slot that is still refused (a stun cut the cast)', () => {
    const g = globalThis as { document?: unknown };
    const was = g.document;
    const { doc, parent, asHtml } = fakeParent();
    g.document = doc;
    try {
      const hud = new CombatHud(asHtml, defaultLoadout('vanguard'), 8, { family: 'styles', id: 'vanguard', label: 'x' }, () => {});
      const axe = defaultLoadout('vanguard').indexOf('axe_strike');
      const slots = () => parent.findAll('k-slot').filter((e) => e.find('sweep'));
      hud.update(me(), 0, { locked: true, skill: 'axe_strike', left: 0.5 }, 0);
      // the stun state ends the lock: the slot says 行動不能 and does not flash ready
      hud.update({ ...me(), state: St.Stun }, 0, free, 10);
      expect(slots()[axe].classList.contains('blocked')).toBe(true);
      expect(slots()[axe].classList.contains('flash')).toBe(false);
      // the same with the stun status
      hud.update(me(), 0, { locked: true, skill: 'axe_strike', left: 0.5 }, 1000);
      hud.update({ ...me(), statuses: new Set(['stun']) }, 0, free, 1010);
      expect(slots()[axe].classList.contains('flash')).toBe(false);
    } finally {
      g.document = was;
    }
  });
});

describe('plate declutter in the HUD', () => {
  it('layoutPlates stacks overlapping plates by priority, names at most plate_full_max, hides the bars that fit nowhere', () => {
    const g = globalThis as { document?: unknown };
    const was = g.document;
    const { doc, parent, asHtml } = fakeParent();
    g.document = doc;
    try {
      const hud = new CombatHud(asHtml, defaultLoadout('vanguard'), 8, { family: 'styles', id: 'vanguard', label: 'x' }, () => {});
      // ten enemies on one spot; id 1 is my target
      for (let id = 1; id <= 10; id++) {
        hud.plate(id, `敵${id}`, 1, 50, 100, 400, 300, true, '', false, platePrio(id === 1, false, 10 + id), id === 1);
        hud.plateMode(id, id <= 3 ? 'full' : 'bar');
        hud.plateMark(id, false, 0, id === 1);
      }
      // a building plate (no prio) is written at once and takes no part
      hud.plate(99, '塔', 0, 1, 1, 400, 300, true, 'bplate');
      const named = hud.layoutPlates();
      const plates = parent.findAll('plate');
      const byName = (n: string) => plates.find((e) => e.find('pname')?.textContent === n)!;
      expect(byName('敵1').style.transform).toBe('translate(400px, 300px) translate(-50%, -100%)');
      expect(byName('敵1').classList.contains('noname')).toBe(false);
      expect(named).toBeGreaterThanOrEqual(1);
      expect(named).toBeLessThanOrEqual(3);
      // the second plate went up past the target's
      const y2 = Number(/translate\(400px, ([-\d.]+)px\)/.exec(byName('敵2').style.transform)![1]);
      expect(y2).toBeLessThan(300);
      expect(plates.filter((e) => e.style.display === 'none').length).toBeGreaterThan(0);
      expect(byName('塔').style.transform).toBe('translate(400px, 300px) translate(-50%, -100%)');
      // the next frame the crowd spreads out: every plate shows again, as asked
      for (let id = 1; id <= 10; id++) {
        hud.plate(id, `敵${id}`, 1, 50, 100, id * 150, 300, true, '', false, platePrio(id === 1, false, 10 + id), id === 1);
        hud.plateMode(id, id <= 3 ? 'full' : 'bar');
      }
      expect(hud.layoutPlates()).toBe(3);
      expect(plates.filter((e) => e.style.display === 'none' && e.find('pname')?.textContent !== '塔')).toEqual([]);
      expect(byName('敵5').classList.contains('noname')).toBe(true);
      expect(byName('敵2').classList.contains('noname')).toBe(false);
      // a plate removed mid-frame is skipped
      hud.plate(2, '敵2', 1, 50, 100, 300, 300, true, '', false, 5);
      hud.removePlate(2);
      expect(hud.layoutPlates()).toBe(0);
    } finally {
      g.document = was;
    }
  });
});

describe('呼び水 primer on the slots', () => {
  const me = (pw: number, primed: boolean) => ({ hp: 100, maxHp: 100, pw, maxPw: 100, state: St.Idle as number, statuses: new Set<string>(), primed });
  const free = { locked: false, skill: null, left: 0 };

  it('pwNeeded mirrors combat primedSkill: a primed fire spell needs ceil(cost / 2), nothing else changes', () => {
    expect(skill('fire_bolt')!.pw_cost).toBe(15);
    expect(pwNeeded(skill('fire_bolt')!, true)).toBe(8); // (15 + 1) / 2 in integers
    expect(pwNeeded(skill('inferno')!, true)).toBe(38);
    expect(pwNeeded(skill('fire_bolt')!, false)).toBe(15);
    expect(pwNeeded(skill('ice_spear')!, true)).toBe(30);
    expect(pwNeeded(skill('lightning')!, true)).toBe(18);
    expect(pwNeeded(skill('basic_magic')!, true)).toBe(0);
    expect(pwNeeded(skill('focus')!, true)).toBe(20);
  });

  it('the Pw不足 check uses the primed cost', () => {
    const bolt = skill('fire_bolt')!;
    expect(slotBlock(bolt, me(10, false))).toBe('Pw不足');
    expect(slotBlock(bolt, me(10, true))).toBeNull();
    expect(slotBlock(bolt, me(7, true))).toBe('Pw不足');
    expect(slotView(skill('ice_bolt')!, me(10, true), free)).toMatchObject({ why: 'Pw不足', nopw: true });
    expect(predictsCast(bolt, me(8, true))).toBe(true);
  });

  it('primeMark: the 呼び水 slot and the element spells while primed; nothing without a primer', () => {
    expect(primeMark(skill('focus'), true)).toBe('primer');
    expect(primeMark(skill('fire_lance'), true)).toBe('fire');
    expect(primeMark(skill('ice_field'), true)).toBe('ice');
    expect(primeMark(skill('storm'), true)).toBe('lightning');
    expect(primeMark(skill('basic_magic'), true)).toBe('');
    expect(primeMark(skill('axe_strike'), true)).toBe('');
    expect(primeMark(skill('focus'), false)).toBe('');
    expect(primeMark(undefined, true)).toBe('');
  });

  it('the HUD glows the primer and the fire spells and shows the halved cost', () => {
    const g = globalThis as { document?: unknown };
    const was = g.document;
    const { doc, parent, asHtml } = fakeParent();
    g.document = doc;
    try {
      const lo = defaultLoadout('pyromancer');
      const hud = new CombatHud(asHtml, lo, 8, { family: 'styles', id: 'pyromancer', label: 'x' }, () => {});
      const slots = () => parent.findAll('k-slot').filter((e) => e.find('sweep'));
      const focus = lo.indexOf('focus'), bolt = lo.indexOf('fire_bolt'), basic = lo.indexOf('basic_magic');
      expect(Math.min(focus, bolt, basic)).toBeGreaterThanOrEqual(0);
      hud.update(me(10, false), 0, free, 0);
      expect(slots()[bolt].classList.contains('nopw')).toBe(true);
      expect(slots()[bolt].find('cost')!.textContent).toBe('15');
      hud.update(me(10, true), 0, free, 10);
      expect(slots()[focus].classList.contains('primer')).toBe(true);
      expect(slots()[bolt].classList.contains('primed')).toBe(true);
      expect(slots()[bolt].classList.contains('el-fire')).toBe(true);
      expect(slots()[bolt].classList.contains('nopw')).toBe(false);
      expect(slots()[bolt].find('cost')!.textContent).toBe('8');
      expect(slots()[basic].classList.contains('primed')).toBe(false);
      // the primer is spent: back to normal
      hud.update(me(10, false), 0, free, 20);
      expect(slots()[focus].classList.contains('primer')).toBe(false);
      expect(slots()[bolt].classList.contains('primed')).toBe(false);
      expect(slots()[bolt].find('cost')!.textContent).toBe('15');
    } finally {
      g.document = was;
    }
  });
});

describe('toasts go to the message log', () => {
  it('a toast is also a system line; a repeat within the dedupe time is not', async () => {
    const { MessageLog } = await import('./msglog');
    const g = globalThis as { document?: unknown };
    const was = g.document;
    const { doc, asHtml } = fakeParent();
    g.document = doc;
    try {
      const hud = new CombatHud(asHtml, defaultLoadout('vanguard'), 8, { family: 'styles', id: 'vanguard', label: 'x' }, () => {});
      const log = new MessageLog();
      hud.log = log;
      hud.toast('開戦！', 100, 2500);
      hud.toast('開戦！', 300, 2500);
      expect(log.lines.map((l) => [l.kind, l.text])).toEqual([['system', '開戦！']]);
    } finally {
      g.document = was;
    }
  });
});
