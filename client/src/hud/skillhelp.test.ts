import { describe, expect, it } from 'vitest';
import { defaultLoadout, skill, summonLoadout } from '../master';
import { St } from '../protocol';
import { skillDesc } from '../skillinfo';
import { fakeParent } from '../fakedom';
import { CombatHud, type SelfView } from './combat';

const me = (pw = 100): SelfView => ({ hp: 100, maxHp: 100, pw, maxPw: 100, state: St.Idle, statuses: new Set() });
const free = { locked: false, skill: null, left: 0 };

function withHud(f: (hud: CombatHud, parent: ReturnType<typeof fakeParent>['parent']) => void): void {
  const g = globalThis as { document?: unknown };
  const was = g.document;
  const { doc, parent, asHtml } = fakeParent();
  g.document = doc;
  try {
    f(new CombatHud(asHtml, defaultLoadout('frostbinder'), 8, { family: 'styles', id: 'frostbinder', label: 'x' }, () => {}), parent);
  } finally {
    g.document = was;
  }
}

describe('SkillHelp (M15): the selected skill is named', () => {
  it('the label shows the selected key, name and one-liner, and follows the selection', () => {
    withHud((hud, parent) => {
      const lo = defaultLoadout('frostbinder');
      hud.update(me(), 2, free, 0);
      const label = parent.find('mh-skname')!;
      expect(label.find('skn-key')!.textContent).toBe('3');
      expect(label.find('skn-nm')!.textContent).toBe(skill(lo[2])!.name);
      expect(label.find('skn-desc')!.textContent).toBe(skillDesc(lo[2]));
      expect(label.classList.contains('pop')).toBe(true);
      hud.update(me(), 4, free, 10);
      expect(label.find('skn-nm')!.textContent).toBe(skill(lo[4])!.name);
      // Pw short: the reason beside the name
      hud.update(me(0), 4, free, 20);
      expect(label.find('skn-why')!.textContent).toBe(skill(lo[4])!.pw_cost > 0 ? 'Pw不足' : '');
    });
  });

  it('every slot carries its name; summon skills too', () => {
    withHud((hud, parent) => {
      const names = () => parent.findAll('snm').map((e) => e.textContent);
      expect(names()).toEqual(defaultLoadout('frostbinder').map((id) => skill(id)!.name));
      hud.setLoadout(summonLoadout('war_spirit'), 8, { family: 'summons', id: 'war_spirit', label: 'x' }, true);
      expect(names().length).toBe(summonLoadout('war_spirit').length);
      hud.update(me(), 0, free, 0);
      expect(parent.find('skn-desc')!.textContent).toBe(skillDesc(summonLoadout('war_spirit')[0]));
    });
  });

  it('a tap on the label opens the selected skill card, a second tap closes it', () => {
    withHud((hud, parent) => {
      hud.update(me(), 1, free, 0);
      const label = parent.find('mh-skname')!;
      label.dispatch('pointerdown', { pointerType: 'touch' });
      const card = parent.find('sk-card')!;
      expect(card.dataset.skill).toBe(defaultLoadout('frostbinder')[1]);
      expect(card.find('sk-desc')!.textContent).toBe(skillDesc(defaultLoadout('frostbinder')[1]));
      expect(hud.skillHelp.card).toEqual({ slot: 1, by: 'tap' });
      label.dispatch('pointerdown', { pointerType: 'touch' });
      expect(parent.find('sk-card')).toBeUndefined();
    });
  });
});
