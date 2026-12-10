// The same cases as Go combat TestLoadoutBudget (combat/loadout_test.go):
// the TS port of ValidateLoadout must accept and refuse exactly the same.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MASTER, TUNING, defaultLoadout, skill } from './master';
import { PrepScreen, loadoutData, loadoutPoints, rangeData, restLoadout, validateLoadout } from './prep';
import { FakeDoc, type FakeEl } from './fakedom';

describe('validateLoadout (port of combat.ValidateLoadout)', () => {
  it('accepts every master default loadout of the offered styles', () => {
    for (const st of ['guardian', 'vanguard', 'pyromancer', 'frostbinder', 'stormcaller', 'ranger', 'infiltrator', 'mender']) expect(validateLoadout(st, defaultLoadout(st)), st).toBeNull();
  });

  it('refuses the TestLoadoutBudget bad cases with the same rule', () => {
    const bad: [string, string, string[], string][] = [
      ['budget 17', 'vanguard', ['heavy_cleave', 'triple_cleave', 'leap_strike', 'shock_line', 'repel', 'war_fury', 'whirlwind', 'axe_strike'], 'budget'],
      ['9 slots', 'vanguard', ['basic_melee', 'resolve', 'wind_cut', 'axe_strike', 'shock_line', 'repel', 'leap_strike', 'whirlwind', 'war_fury'], 'slots'],
      ['wrong style', 'ranger', ['basic_bow', 'axe_strike'], 'wrong_style'],
      ['unknown skill', 'ranger', ['basic_bow', 'nope'], 'unknown_skill'],
      ['duplicate', 'ranger', ['basic_bow', 'basic_bow'], 'duplicate'],
      ['style disabled in master', 'greatblade', ['basic_melee'], 'style'],
      ['unknown style', 'nobody', ['basic_magic'], 'style'],
    ];
    for (const [name, style, skills, code] of bad) {
      const e = validateLoadout(style, skills);
      expect(e?.code, name).toBe(code);
      expect(e?.text, name).toMatch(/[ぁ-んァ-ヶ一-龠]/); // a Japanese reason
    }
  });

  it('offers the 8 enabled styles', () => {
    expect(loadoutData().offered).toEqual(['guardian', 'vanguard', 'pyromancer', 'frostbinder', 'stormcaller', 'ranger', 'infiltrator', 'mender']);
  });

  it('refuses an enabled style that tuning does not offer', () => {
    const d = loadoutData();
    d.offered = ['guardian'];
    expect(validateLoadout('vanguard', ['basic_melee'], d)?.code).toBe('not_offered');
  });

  it('accepts exactly 16 points in 8 slots', () => {
    const ok = ['heavy_cleave', 'triple_cleave', 'leap_strike', 'shock_line', 'repel', 'war_fury', 'axe_strike', 'resolve'];
    expect(loadoutPoints(ok)).toBe(16);
    expect(validateLoadout('vanguard', ok)).toBeNull();
  });

  it('counts only geometry "self" effects of another equipped skill as producers', () => {
    const d = loadoutData();
    d.skills.set('t_needs_snare', { id: 't_needs_snare', style_ids: ['frostbinder'], enabled: true, geometry: 'cone', required_effect: 'snare', effects: [], build_points: 0 });
    expect(validateLoadout('frostbinder', ['ice_field', 't_needs_snare'], d)?.code).toBe('requires');
    d.skills.set('t_self_ready', { id: 't_self_ready', style_ids: ['frostbinder'], enabled: true, geometry: 'self', required_effect: 'rally', effects: [{ status_id: 'rally' }], build_points: 0 });
    expect(validateLoadout('frostbinder', ['t_self_ready'], d)?.code).toBe('requires');
    d.skills.set('t_rally', { id: 't_rally', style_ids: ['frostbinder'], enabled: true, geometry: 'self', required_effect: null, effects: [{ status_id: 'rally' }], build_points: 0 });
    expect(validateLoadout('frostbinder', ['t_rally', 't_self_ready'], d)).toBeNull();
    expect(validateLoadout('frostbinder', ['basic_magic', 'ice_spear'], d)).toBeNull(); // the cast_ready gate is gone
  });

  it('names the skill and the missing effect in Japanese', () => {
    const d = loadoutData();
    d.skills.set('t_needs_stealth', { id: 't_needs_stealth', style_ids: ['infiltrator'], enabled: true, geometry: 'cone', required_effect: 'stealth', effects: [], build_points: 0 });
    expect(validateLoadout('infiltrator', ['basic_melee', 't_needs_stealth'], d)?.text).toBe('「t_needs_stealth」には「影」を付ける技（影 など）が要ります');
    expect(validateLoadout('infiltrator', ['basic_melee', 'ambush'])).toBeNull(); // 急襲 needs no stealth since the 2026-12-08 kits
  });

  it('locked crafted skill', () => {
    const e = validateLoadout('pyromancer', ['basic_magic', 'frostfire_bolt'], loadoutData());
    expect(e?.code).toBe('locked');
    expect(e?.skill).toBe('frostfire_bolt');
    expect(e?.text).toBe('「氷炎弾」は「氷炎の杖」を作ると使えます');
    expect(validateLoadout('pyromancer', ['basic_magic', 'frostfire_bolt'], loadoutData(['frostfire_staff']))).toBeNull();
    expect(validateLoadout('pyromancer', ['basic_magic', 'frostfire_bolt'], loadoutData(['flame_axe']))?.code).toBe('locked');
  });
});

describe('PrepScreen', () => {
  const g = globalThis as { document?: unknown };
  const was = g.document;
  let doc: FakeDoc;
  beforeAll(() => {
    doc = new FakeDoc();
    g.document = doc;
    vi.stubGlobal('Image', class { onload: (() => void) | null = null; onerror: (() => void) | null = null; src = ''; });
  });
  afterAll(() => {
    g.document = was;
    vi.unstubAllGlobals();
  });

  it('builds no icons while closed (lazy: the pool icons load when the screen opens)', () => {
    const asHtml = doc.body as unknown as HTMLElement;
    const p = new PrepScreen(asHtml, 'vanguard', defaultLoadout('vanguard'), { submit: () => {} });
    p.accepted('pyromancer', defaultLoadout('pyromancer'));
    p.refused();
    expect((p.root as unknown as FakeEl).findAll('k-ic')).toHaveLength(0);
    p.toggle(true);
    expect((p.root as unknown as FakeEl).findAll('k-ic').length).toBeGreaterThan(0);
  });

  it('slots show the skill icon with the name as fallback', () => {
    const asHtml = doc.body as unknown as HTMLElement;
    const sent: string[][] = [];
    const ev = { submit: (_st: string, sk: string[]) => void sent.push(sk) };
    const p = new PrepScreen(asHtml, 'vanguard', defaultLoadout('vanguard'), ev);
    p.toggle(true);
    const root = p.root as unknown as FakeEl;
    const slots = root.findAll('k-slot').filter((e) => e.parent?.classList.contains('prep-slots'));
    expect(slots).toHaveLength(8);
    const ic = slots[0].find('k-ic');
    expect(ic).toBeDefined();
    expect(ic!.find('k-ic-fb')!.textContent).toBe(skill('basic_melee')!.name);
    expect(root.findAll('prep-style')).toHaveLength(TUNING.offered_styles.length);
    // an empty slot keeps the text fallback
    const few = new PrepScreen(asHtml, 'vanguard', ['basic_melee'], ev);
    few.toggle(true);
    const s2 = (few.root as unknown as FakeEl).findAll('k-slot').filter((e) => e.parent?.classList.contains('prep-slots'));
    expect(s2[1].textContent).toContain('— 空き —');
    // behaviour: clicking a slot removes that skill, the budget gauge shows the points
    s2[0].dispatch('click');
    expect(few.skills).toEqual([]);
    expect((few.root as unknown as FakeEl).find('k-gauge')).toBeDefined();
  });
  it('a 無線 button (touch: no Tab key) opens the team radio when the scene gives one', () => {
    const asHtml = doc.body as unknown as HTMLElement;
    const none = new PrepScreen(asHtml, 'vanguard', defaultLoadout('vanguard'), { submit: () => {} });
    expect((none.root as unknown as FakeEl).find('prep-radio')).toBeUndefined();
    let n = 0;
    const p = new PrepScreen(asHtml, 'vanguard', defaultLoadout('vanguard'), { submit: () => {}, onRadio: () => n++ });
    p.toggle(true);
    const b = (p.root as unknown as FakeEl).find('prep-radio')!;
    expect(b.textContent).toContain('無線');
    b.dispatch('pointerdown', { preventDefault() {}, stopPropagation() {} });
    expect(n).toBe(1);
  });
  it('shows my team\'s composition (味方の編成), redrawn live, hidden in the practice range', () => {
    const asHtml = doc.body as unknown as HTMLElement;
    const p = new PrepScreen(asHtml, 'vanguard', defaultLoadout('vanguard'), { submit: () => {} });
    const root = p.root as unknown as FakeEl;
    p.setTeam([{ style: 'guardian', n: 3 }, { style: 'pyromancer', n: 2 }]);
    p.toggle(true);
    const team = root.find('prep-team')!;
    expect((team as unknown as { hidden: boolean }).hidden).toBe(false);
    expect(team.textContent).toContain('味方の編成（5 人）');
    expect(team.findAll('k-comp-chip').map((c) => [c.dataset.style, c.find('k-comp-n')!.textContent])).toEqual([['guardian', '×3'], ['pyromancer', '×2']]);
    p.setTeam([{ style: 'guardian', n: 2 }, { style: 'ranger', n: 1 }, { style: 'pyromancer', n: 2 }]);
    expect(root.find('prep-team')!.textContent).toContain('味方の編成（5 人）');
    expect(root.find('prep-team')!.findAll('k-comp-chip').map((c) => c.dataset.style)).toEqual(['guardian', 'ranger', 'pyromancer']);
    p.setRange();
    expect((root.find('prep-team') as unknown as { hidden: boolean }).hidden).toBe(true);
  });

  it('locked crafted skills are listed but not selectable', () => {
    const asHtml = doc.body as unknown as HTMLElement;
    const p = new PrepScreen(asHtml, 'pyromancer', ['basic_magic', 'focus'], { submit: () => {} });
    p.toggle(true);
    const rows = () => (p.root as unknown as FakeEl).findAll('prep-skill');
    const row = (id: string) => rows().find((r) => r.dataset.skill === id)!;
    // master skills first, then the style's crafted skills in crafting.json order
    const ids = rows().map((r) => r.dataset.skill);
    expect(ids.slice(-2)).toEqual(['frostfire_bolt', 'frostfire_cage']);
    expect(ids).not.toContain('flame_slash');
    const cage = row('frostfire_cage');
    expect(cage.classList.contains('locked')).toBe(true);
    expect(cage.classList.contains('crafted')).toBe(false);
    expect(cage.disabled).toBe(true);
    expect(cage.dataset.tip).toBe('「氷炎の杖」を工房で作ると使えます');
    cage.dispatch('click');
    expect(p.skills).toEqual(['basic_magic', 'focus']);
    expect(row('fire_bolt').classList.contains('locked')).toBe(false);
    // the server says we own the staff
    p.setOwned(['frostfire_staff']);
    const owned = row('frostfire_cage');
    expect(owned.classList.contains('crafted')).toBe(true);
    expect(owned.classList.contains('locked')).toBe(false);
    expect(owned.disabled).toBe(false);
    const badge = owned.find('badge')!;
    expect(badge).toBeDefined();
    expect(badge.dataset.tip).toBe('氷炎の杖');
    expect(badge.children.map((c) => c.className)).toEqual(['el-ice', 'el-fire']); // element colours (kit.css)
    owned.dispatch('click');
    expect(p.skills).toEqual(['basic_magic', 'focus', 'frostfire_cage']);
    const slots = (p.root as unknown as FakeEl).findAll('k-slot').filter((e) => e.parent?.classList.contains('prep-slots'));
    expect(slots[2].find('k-ic-fb')!.textContent).toBe(skill('frostfire_cage')!.name);
    expect((p.root as unknown as FakeEl).find('prep-reason')!.classList.contains('bad')).toBe(false);
    // losing the weapon (another welcome) locks it again and the reason names it
    p.setOwned([]);
    expect(row('frostfire_cage').classList.contains('locked')).toBe(true);
    expect((p.root as unknown as FakeEl).find('prep-reason')!.classList.contains('bad')).toBe(true);
  });
});

describe('PrepScreen touch close (✕)', () => {
  const g = globalThis as { document?: unknown };
  const was = g.document;
  beforeAll(() => {
    g.document = new FakeDoc();
    vi.stubGlobal('Image', class { onload: (() => void) | null = null; onerror: (() => void) | null = null; src = ''; });
  });
  afterAll(() => {
    g.document = was;
    vi.unstubAllGlobals();
  });

  it('range mode: every crafted skill, no budget, 残りの技 and 「この構成で試す」', () => {
    const sent: [string, string[]][] = [];
    const p = new PrepScreen((g.document as FakeDoc).body as unknown as HTMLElement, 'ranger', defaultLoadout('ranger'), { submit: (st, sk) => void sent.push([st, sk]) });
    p.setRange();
    p.toggle(true);
    const root = p.root as unknown as FakeEl;
    expect(root.find('prep-title')!.textContent).toBe('職業と技を選ぶ（練習場）');
    expect(root.findAll('prep-skill').filter((r) => r.classList.contains('locked'))).toHaveLength(0);
    // 残りの技: the basic attack and every skill the default set leaves out (the crafted ones too)
    root.find('prep-rest')!.dispatch('click');
    expect(p.skills).toEqual(restLoadout('ranger'));
    expect(p.skills).toEqual(['basic_bow', 'charged_arrow', 'retreat_arrow', 'thunder_arrow', 'thunder_strike']);
    // default + rest cover the whole kit
    const pool = MASTER.skills.filter((s) => s.enabled && s.style_ids.includes('ranger')).map((s) => s.id);
    expect(new Set([...defaultLoadout('ranger'), ...restLoadout('ranger')])).toEqual(new Set(pool));
    // over the war's budget and crafted: still valid here
    const big = ['basic_bow', 'arrow_rain', 'charged_arrow', 'thunder_arrow', 'thunder_strike', 'piercing_arrow', 'longshot', 'retreat_arrow'];
    expect(validateLoadout('ranger', big)).not.toBeNull();
    expect(validateLoadout('ranger', big, rangeData())).toBeNull();
    expect(root.find('prep-ok')!.textContent).toContain('この構成で試す');
    root.find('prep-ok')!.dispatch('click');
    expect(sent).toEqual([['ranger', restLoadout('ranger')]]);
  });

  it('range mode: every style\'s whole kit fits in its default set plus 残りの技', () => {
    for (const st of TUNING.offered_styles) {
      const pool = MASTER.skills.filter((s) => s.enabled && s.style_ids.includes(st)).map((s) => s.id);
      const both = new Set([...defaultLoadout(st), ...restLoadout(st)]);
      expect(both, st).toEqual(new Set(pool));
      expect(validateLoadout(st, restLoadout(st), rangeData()), st).toBeNull();
      expect(validateLoadout(st, defaultLoadout(st), rangeData()), st).toBeNull();
    }
  });

  it('the sheet has a ✕ in its title bar that closes it (the Esc / P path)', () => {
    const toggles: boolean[] = [];
    const p = new PrepScreen((g.document as FakeDoc).body as unknown as HTMLElement, 'vanguard', defaultLoadout('vanguard'), { submit: () => {}, onToggle: (o) => toggles.push(o) });
    p.toggle(true);
    const x = (p.root as unknown as FakeEl).find('prep-head')!.find('k-x')!;
    expect(x.textContent).toBe('✕');
    x.dispatch('click');
    expect(p.open).toBe(false);
    expect(toggles).toEqual([true, false]);
  });
});

describe('PrepScreen decided state (M13: 決定 before the start)', () => {
  const g = globalThis as { document?: unknown };
  const was = g.document;
  beforeAll(() => {
    g.document = new FakeDoc();
    vi.stubGlobal('Image', class { onload: (() => void) | null = null; onerror: (() => void) | null = null; src = ''; });
  });
  afterAll(() => {
    g.document = was;
    vi.unstubAllGlobals();
  });

  const make = () => {
    const sent: [string, string[]][] = [];
    const p = new PrepScreen((g.document as FakeDoc).body as unknown as HTMLElement, 'vanguard', defaultLoadout('vanguard'), { submit: (st, sk) => void sent.push([st, sk]) });
    p.toggle(true);
    const root = p.root as unknown as FakeEl;
    const ok = root.find('prep-ok')!;
    const change = root.find('prep-change')!;
    const row = (id: string) => root.findAll('prep-skill').find((r) => r.dataset.skill === id)!;
    const slots = () => root.findAll('k-slot').filter((e) => e.parent?.classList.contains('prep-slots'));
    const status = root.find('prep-status')!;
    const reason = root.find('prep-reason')!;
    return { p, root, sent, ok, change, row, slots, status, reason };
  };
  const hidden = (e: FakeEl) => !!(e as unknown as { hidden?: boolean }).hidden;

  it('sending shows 送信中…, the ack in a war shows ✓ 決定済み with the countdown, the set locked', () => {
    const { p, root, sent, ok, change, status, reason } = make();
    expect(ok.textContent).toBe('この構成で決定');
    expect(hidden(change)).toBe(true);
    expect(hidden(status)).toBe(true);
    p.setClock('開戦まで 23 秒');
    ok.dispatch('click');
    expect(sent).toHaveLength(1);
    expect(ok.textContent).toBe('送信中…');
    expect(ok.disabled).toBe(true);
    ok.dispatch('click'); // no second send while pending
    expect(sent).toHaveLength(1);
    expect(p.accepted('vanguard', defaultLoadout('vanguard'), true)).toBe(true);
    expect(p.confirmed).toBe(true);
    expect(ok.textContent).toBe('✓ 決定済み');
    expect(ok.classList.contains('done')).toBe(true);
    expect(ok.getAttribute('aria-disabled')).toBe('true');
    expect(hidden(change)).toBe(false);
    expect(hidden(status)).toBe(false);
    expect(hidden(reason)).toBe(true);
    expect(status.textContent).toContain('この構成で出撃します。開戦まで 23 秒');
    expect((root.find('prep-box')!).classList.contains('locked')).toBe(true);
    // the live countdown
    p.setClock('開戦まで 22 秒');
    expect(status.textContent).toContain('開戦まで 22 秒');
    // the queue: the header shows the head count, the status what happens next
    p.setClock('待機中 A 3/5・B 5/5', '人数がそろうと開戦準備に入ります（A 3/5・B 5/5）');
    expect(status.textContent).toContain('この構成で出撃します。人数がそろうと開戦準備に入ります（A 3/5・B 5/5）');
    // ✓ 決定済み sends nothing
    ok.dispatch('click');
    expect(sent).toHaveLength(1);
  });

  it('decided: style, pool, slot and 既定に戻す clicks are ignored', () => {
    const { p, root, ok, row, slots } = make();
    ok.dispatch('click');
    p.accepted('vanguard', defaultLoadout('vanguard'), true);
    const before = [...p.skills];
    row('basic_melee').dispatch('click'); // equipped: would remove
    slots()[1].dispatch('click');
    root.findAll('prep-style').find((b) => b.textContent.includes('火術士'))!.dispatch('click');
    root.findAll('k-btn').find((b) => b.textContent === '既定の構成に戻す')!.dispatch('click');
    expect(p.style).toBe('vanguard');
    expect(p.skills).toEqual(before);
  });

  it('変更する unlocks; 決定 again re-decides with the new set', () => {
    const { p, sent, ok, change, row, status, reason } = make();
    ok.dispatch('click');
    p.accepted('vanguard', defaultLoadout('vanguard'), true);
    change.dispatch('click');
    expect(p.confirmed).toBe(false);
    expect(ok.textContent).toBe('この構成で決定');
    expect(hidden(change)).toBe(true);
    expect(hidden(status)).toBe(true);
    expect(reason.textContent).toContain('もう一度「この構成で決定」');
    row('basic_melee').dispatch('click');
    expect(p.skills).not.toContain('basic_melee');
    ok.dispatch('click');
    expect(sent).toHaveLength(2);
    expect(sent[1][1]).not.toContain('basic_melee');
    p.accepted('vanguard', sent[1][1], true);
    expect(p.confirmed).toBe(true);
    expect(ok.textContent).toBe('✓ 決定済み');
  });

  it('refused() returns to editable; without confirm (practice, town) the ack does not lock', () => {
    const { p, sent, ok, row } = make();
    ok.dispatch('click');
    p.refused();
    expect(p.confirmed).toBe(false);
    expect(ok.textContent).toBe('この構成で決定');
    expect(ok.disabled).toBe(false);
    row('basic_melee').dispatch('click');
    expect(p.skills).not.toContain('basic_melee');
    ok.dispatch('click');
    expect(sent).toHaveLength(2);
    expect(p.accepted('vanguard', sent[1][1])).toBe(false);
    expect(p.confirmed).toBe(false);
    expect(ok.textContent).toBe('この構成で決定');
  });

  it('closing and reopening keeps the decided state; the war start releases it', () => {
    const { p, ok } = make();
    ok.dispatch('click');
    p.accepted('vanguard', defaultLoadout('vanguard'), true);
    p.toggle(false);
    p.toggle(true);
    expect(ok.textContent).toBe('✓ 決定済み');
    p.release();
    expect(p.confirmed).toBe(false);
    expect(ok.textContent).toBe('この構成で決定');
  });

  it('a rejoin welcome with another set ends the decided state; the same set keeps it', () => {
    const { p, ok } = make();
    ok.dispatch('click');
    p.accepted('vanguard', defaultLoadout('vanguard'), true);
    p.accepted('vanguard', defaultLoadout('vanguard'));
    expect(p.confirmed).toBe(true);
    p.accepted('pyromancer', defaultLoadout('pyromancer'));
    expect(p.confirmed).toBe(false);
  });
});
