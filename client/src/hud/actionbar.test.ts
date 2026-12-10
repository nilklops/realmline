import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildErrorText } from '../build';
import { FakeDoc, type FakeEl } from '../fakedom';
import { ACTION_KEYS, type ActionId, ActionBar, type ActionState, actionStates, buildKeyRefusal } from './actionbar';
import { MINE_REFUSE_TEXT } from './minetoggle';
import { SUMMON_ERROR_TEXT } from './summon';

const idle = { mineOn: false, mineRefusal: null, warActive: true, hadWar: true, buildOpen: false, summonOpen: false, summoned: false } as const;

describe('actionStates', () => {
  it('mine shows the refusal as its reason', () => {
    expect(actionStates({ ...idle, mineRefusal: 'dry' }).mine.why).toBe(MINE_REFUSE_TEXT.dry);
    // no node nearby is not a refusal to show
    expect(actionStates({ ...idle, mineRefusal: 'none' }).mine.why).toBeNull();
    expect(actionStates({ ...idle, mineOn: true, mineRefusal: 'dry' }).mine).toMatchObject({ on: true, why: null });
    expect(actionStates(idle).mine).toMatchObject({ icon: { family: 'actions', id: 'mine' }, label: '採掘', on: false });
  });

  it('build is refused while summoned, then outside the war', () => {
    expect(actionStates({ ...idle, summoned: true }).build.why).toBe(SUMMON_ERROR_TEXT.summoned);
    expect(actionStates({ ...idle, hadWar: true, warActive: false }).build.why).toBe(buildErrorText('phase'));
    expect(actionStates({ ...idle, hadWar: false, warActive: false }).build.why).toBeNull();
    expect(actionStates({ ...idle, buildOpen: true }).build).toMatchObject({ icon: { family: 'actions', id: 'build' }, label: '建築', on: true, why: null });
    // a summon that may build (master can_build) is not refused
    expect(actionStates({ ...idle, summoned: true, buildWhileSummoned: true }).build.why).toBeNull();
  });

  it('B is refused exactly when the build button is greyed, with the same text (no build mode outside the war)', () => {
    const out = { ...idle, warActive: false };
    expect(buildKeyRefusal(out)).toBe(`建築: ${buildErrorText('phase')}`);
    expect(buildKeyRefusal(out)).toContain(actionStates(out).build.why!);
    expect(buildKeyRefusal({ ...idle, summoned: true })).toBe(`建築: ${SUMMON_ERROR_TEXT.summoned}`);
    // allowed: in the active war, in practice (no war), a summon that may build
    expect(buildKeyRefusal(idle)).toBeNull();
    expect(buildKeyRefusal({ ...idle, hadWar: false, warActive: false })).toBeNull();
    expect(buildKeyRefusal({ ...idle, summoned: true, buildWhileSummoned: true })).toBeNull();
    // B always closes an open build panel, even once the war has ended
    expect(buildKeyRefusal({ ...out, buildOpen: true })).toBeNull();
  });

  it('summon turns into release while summoned', () => {
    expect(actionStates({ ...idle, summoned: true }).summon).toMatchObject({ icon: { family: 'actions', id: 'summon' }, label: '解除', on: true, why: null });
    expect(actionStates(idle).summon).toMatchObject({ label: '召喚', on: false });
    expect(actionStates({ ...idle, summonOpen: true }).summon.on).toBe(true);
  });
});

describe('ActionBar', () => {
  const g = globalThis as { document?: unknown };
  const was = g.document;
  let doc: FakeDoc;
  beforeAll(() => { doc = new FakeDoc(); g.document = doc; });
  afterAll(() => { g.document = was; });

  it('ActionBar writes only changes and wires clicks', () => {
    const host = doc.createElement('div') as FakeEl;
    const pressed: ActionId[] = [];
    const bar = new ActionBar(host as unknown as HTMLElement, (id) => pressed.push(id));
    const root = bar.root as unknown as FakeEl;
    const btns = root.findAll('act-btn');
    expect(btns.map((b) => b.dataset.act)).toEqual(['mine', 'build', 'summon', 'horse', 'F', 'G']);
    expect(btns.map((b) => b.find('k-key')!.textContent)).toEqual(['X', 'B', 'T', 'R', 'F', 'G']);
    expect(Object.values(ACTION_KEYS)).toEqual(['X', 'B', 'T', 'R', 'F', 'G']);

    const b = btns[1];
    let titleWrites = 0, classWrites = 0;
    let cls = b.className;
    // the tooltip is the kit's (data-tip): count its writes
    b.dataset = new Proxy(b.dataset, { set: (t, k, v) => { if (k === 'tip') titleWrites++; t[k as string] = v; return true; } });
    Object.defineProperty(b, 'className', { get: () => cls, set: (v: string) => { classWrites++; cls = v; } });
    const s: ActionState = { icon: { family: 'actions', id: 'build' }, label: '建築', why: buildErrorText('phase'), on: false };
    bar.set('build', s);
    expect(b.dataset.tip).toBe(buildErrorText('phase'));
    expect(b.classList.contains('off')).toBe(true);
    const tw = titleWrites, cw = classWrites;
    expect(tw).toBeGreaterThan(0);
    bar.set('build', { ...s, icon: { ...s.icon } });
    expect([titleWrites, classWrites]).toEqual([tw, cw]);
    bar.set('build', { ...s, why: null, on: true });
    expect(b.dataset.tip).toBe('建築');
    expect(b.classList.contains('on')).toBe(true);
    expect(b.classList.contains('off')).toBe(false);

    // the item label under the button; the short reason on the icon (F/G only)
    bar.set('F', { icon: { family: 'items', id: 'regen' }, label: '回復薬 5', why: '予算不足', on: false });
    const f = btns[4];
    expect(root.findAll('act-lbl')[4].textContent).toBe('回復薬 5');
    expect(f.find('why')!.textContent).toBe('予算不足');
    expect(f.dataset.tip).toBe('予算不足');

    b.dispatch('mousedown');
    f.dispatch('mousedown');
    expect(pressed).toEqual(['build', 'F']);
  });
});

describe('ActionBar on the touch HUD', () => {
  it('ignores the compatibility mousedown after a tap (the touch HUD pressed the key already)', () => {
    const g = globalThis as { document?: unknown };
    const was = g.document;
    const doc = new FakeDoc();
    g.document = doc;
    try {
      const pressed: ActionId[] = [];
      const bar = new ActionBar(doc.body as unknown as HTMLElement, (id) => pressed.push(id));
      const btn = (bar.root as unknown as FakeEl).findAll('act-btn')[0];
      doc.documentElement.setAttribute('data-input', 'touch');
      btn.dispatch('mousedown');
      expect(pressed).toEqual([]);
      doc.documentElement.setAttribute('data-input', 'pc');
      btn.dispatch('mousedown');
      expect(pressed).toEqual(['mine']);
    } finally {
      g.document = was;
    }
  });
});
