import { describe, expect, it } from 'vitest';
import { CAMP_HINT_KEY, CampMenu, applyExtraProps, inReach, restyleBlock, takeCampHint, warehouseOf, type RestyleCtx } from './basecamp';
import { Heightfield, type MapData } from './terrain';
import { fakeParent } from './fakedom';
import { TOWN_GRAIN, TOWN_PROP_KINDS, townModel } from './props/props';
import { teamOfLook, teamRoof } from './props/storehouse';

const grid = 64;
const flatMap = (): MapData => {
  const hf = new Heightfield(new Float32Array(65 * 65).fill(5), 65, 1, 64, [{ kind: 'rock', min: [1, 4, 1], max: [2, 6, 2] }]);
  return { hf, water: new Uint8Array(grid * grid), buildable: new Uint8Array(grid * grid).fill(1), territory: new Uint8Array(grid * grid).fill(1), grid, heightScale: 0.001, decor: new Uint8Array(grid * grid).fill(1) };
};

describe('base camp', () => {
  it('appends the server placed props after the file ones and clears Buildable round them like the server', () => {
    const map = flatMap();
    applyExtraProps(map, { extraProps: [{ kind: 'storehouse', min: [10, 4.75, 20], max: [14.5, 8.625, 23], face: 'n', look: 'team1' }], keepBuildM: 0.75 });
    expect(map.hf.props).toHaveLength(2);
    expect(map.hf.props[1]).toMatchObject({ kind: 'storehouse', face: 'n', look: 'team1' });
    // cells with their centre within 0.75 m of the box: x 9.25..15.25 → i 9..14, z 19.25..23.75 → j 19..23
    const b = (i: number, j: number) => map.buildable[j * grid + i];
    expect(b(9, 19)).toBe(0);
    expect(b(14, 23)).toBe(0);
    expect(b(8, 20)).toBe(1);
    expect(b(15, 20)).toBe(1);
    expect(b(12, 24)).toBe(1);
    expect(map.decor![21 * grid + 12]).toBe(0);
    // the collision copy stands on it (the props index is rebuilt)
    expect(map.hf.surfaceAt(12, 21)).toBeCloseTo(8.625, 3);
  });

  it('nothing to add: the map is left alone', () => {
    const map = flatMap();
    applyExtraProps(map, {});
    expect(map.hf.props).toHaveLength(1);
    expect(map.buildable.every((v) => v === 1)).toBe(true);
  });

  it('reach: near the base point or near the warehouse building (3D), never elsewhere', () => {
    const wh = warehouseOf({ warehouses: [{ team: 0, x: 30, y: 5, z: 41, face: 'n' }] }, 0);
    expect(warehouseOf({ warehouses: [{ team: 0, x: 30, y: 5, z: 41, face: 'n' }] }, 1)).toBeNull();
    expect(inReach([30, 5, 33], [30, 30], 5, wh, 8)).toBe(true); // both
    expect(inReach([30, 5, 48.9], [30, 30], 5, wh, 8)).toBe(true); // the building only
    expect(inReach([30, 5, 49.1], [30, 30], 5, wh, 8)).toBe(false);
    expect(inReach([30, 14, 41], [30, 30], 5, wh, 8)).toBe(false); // 9 m above it
    expect(inReach([30, 5, 22.5], [30, 30], 5, null, 8)).toBe(true); // a map without the building: the base point
  });

  it('restyleBlock mirrors the server: summon, death, horse, place, combat, cooldown, in that order', () => {
    const ok: RestyleCtx = { active: true, dead: false, summoned: false, mounted: false, atCamp: true, combatAt: 0, readyAt: 0, now: 100000, peaceMs: 5000 };
    expect(restyleBlock(ok)).toBeNull();
    expect(restyleBlock({ ...ok, active: false, atCamp: false })).toBeNull(); // before the war: the prep screen's rules
    expect(restyleBlock({ ...ok, summoned: true, dead: true })).toContain('召喚');
    expect(restyleBlock({ ...ok, dead: true })).toContain('倒れて');
    expect(restyleBlock({ ...ok, mounted: true })).toContain('馬');
    expect(restyleBlock({ ...ok, atCamp: false })).toContain('本拠地');
    expect(restyleBlock({ ...ok, combatAt: 96500 })).toBe('戦闘中（あと 2 秒）');
    expect(restyleBlock({ ...ok, combatAt: 95000 })).toBeNull();
    expect(restyleBlock({ ...ok, readyAt: 112000 })).toBe('あと 12 秒');
  });

  it('the warehouse hint shows once per session', () => {
    const m = new Map<string, string>();
    const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
    expect(takeCampHint(store)).toBe(true);
    expect(m.get(CAMP_HINT_KEY)).toBe('1');
    expect(takeCampHint(store)).toBe(false);
    expect(takeCampHint(null)).toBe(false);
  });

  it('the camp menu: 倉庫, 職業を変える (with the reason it is closed), 設定; taps call them', () => {
    const g = globalThis as { document?: unknown };
    const was = g.document;
    const { doc, parent, asHtml } = fakeParent();
    g.document = doc;
    try {
      const calls: string[] = [];
      const menu = new CampMenu(asHtml, { warehouse: () => calls.push('wh'), restyle: () => calls.push('rs'), settings: () => calls.push('st') }, () => false);
      expect(menu.titleText).toBe('本拠地の倉庫');
      const btns = parent.findAll('camp-btn');
      expect(btns.map((b) => b.find('camp-lbl')!.textContent)).toEqual(['倉庫', '職業を変える', '設定']);
      expect(btns.map((b) => b.find('camp-key')!.textContent)).toEqual(['V', 'P', 'Esc']);
      menu.frame(null, null, false);
      expect(menu.shown).toBe(false);
      menu.frame([300, 200], '戦闘中（あと 3 秒）', true);
      expect(menu.shown).toBe(true);
      expect(menu.root.style.display).toBe('block');
      expect(btns[1].classList.contains('off')).toBe(true);
      expect(btns[1].find('camp-sub')!.textContent).toBe('戦闘中（あと 3 秒）');
      expect(menu.root.classList.contains('touch')).toBe(true);
      for (const b of btns) b.dispatch('pointerdown', { preventDefault: () => {}, stopPropagation: () => {} });
      expect(calls).toEqual(['wh', 'rs', 'st']);
    } finally {
      g.document = was;
    }
  });
});

describe('storehouse model', () => {
  const flat = new Heightfield(new Float32Array(65 * 65).fill(10), 65, 1, 64);
  it('is a town kind: walls on its box, the roof in the team colour', () => {
    expect(TOWN_PROP_KINDS.has('storehouse')).toBe(true);
    expect(teamOfLook('team1')).toBe(1);
    expect(teamOfLook(undefined)).toBe(0);
    const colours = (team: number) => {
      const p = { kind: 'storehouse', min: [20, 9.75, 20] as [number, number, number], max: [24.5, 13.625, 23] as [number, number, number], face: 's', look: `team${team}` };
      const m = townModel(p, flat, 0, [0, 0])!;
      expect(m).not.toBeNull();
      const g = TOWN_GRAIN;
      const at = (x: number, y: number, z: number) => m.grid.get(Math.floor((x - m.origin[0]) / g), Math.floor((y - m.origin[1]) / g), Math.floor((z - m.origin[2]) / g));
      // the corner posts stand on the box corners
      for (const [x, z] of [[20.05, 20.05], [24.45, 20.05], [20.05, 22.95], [24.45, 22.95]]) expect(at(x, 11, z)).not.toBe(0);
      return new Set(m.grid.data);
    };
    const a = colours(0), b = colours(1);
    expect(a.has(teamRoof(0)[0])).toBe(true);
    expect(b.has(teamRoof(1)[0])).toBe(true);
    expect(a.has(teamRoof(1)[0])).toBe(false);
    expect(a.has(0x5f9cff)).toBe(true); // the team banner
    expect(b.has(0xff7a5c)).toBe(true);
  });
});
