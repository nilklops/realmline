import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FakeDoc, type FakeEl } from '../fakedom';
import { defaultLoadout } from '../master';
import { iconEl, iconUrl, preloadIcons, screenIcons, skillFamily, type IconManifest } from './icons';

const m: IconManifest = { skills: { a: [64, 128] }, styles: { v: [64, 128, 256] } };

describe('icons', () => {
  const g = globalThis as { document?: unknown };
  const was = g.document;
  beforeAll(() => { g.document = new FakeDoc(); });
  afterAll(() => { g.document = was; });

  it('iconUrl picks the size', () => {
    expect(iconUrl('skills', 'a', 128, m, './')).toBe('./ui/icons/skills/a_128.webp');
    expect(iconUrl('skills', 'a', 256, m, './')).toBe('./ui/icons/skills/a_128.webp');
    expect(iconUrl('styles', 'v', 64, m, './')).toBe('./ui/icons/styles/v_64.webp');
    expect(iconUrl('styles', 'v', 256, m, './')).toBe('./ui/icons/styles/v_256.webp');
    expect(iconUrl('skills', 'zz', 64, m, './')).toBeNull();
    expect(iconUrl('items', 'a', 64, m, './')).toBeNull();
  });

  it('unknown id gives fallback only', () => {
    const e = iconEl('skills', 'nope', 128, '斧撃') as unknown as FakeEl;
    expect(e.textContent).toBe('斧撃');
    expect(e.classList.contains('k-ic')).toBe(true);
    expect(e.all().some((c) => c.tagName === 'IMG')).toBe(false);
  });

  it('iconEl shows the image after load and keeps the fallback on error', () => {
    // axe_strike is in the shipped manifest (Task 1 prototype art)
    const a = iconEl('skills', 'axe_strike', 128, '斧撃', 'big') as unknown as FakeEl;
    expect(a.className).toContain('big');
    const img = a.all().find((c) => c.tagName === 'IMG')!;
    expect(img).toBeDefined();
    expect((img as unknown as { src: string }).src).toContain('ui/icons/skills/axe_strike_128.webp');
    expect(a.classList.contains('loaded')).toBe(false);
    img.dispatch('load');
    expect(a.classList.contains('loaded')).toBe(true);

    const b = iconEl('skills', 'axe_strike', 128, '斧撃') as unknown as FakeEl;
    b.all().find((c) => c.tagName === 'IMG')!.dispatch('error');
    expect(b.all().some((c) => c.tagName === 'IMG')).toBe(false);
    expect(b.textContent).toBe('斧撃');
    expect(b.classList.contains('loaded')).toBe(false);
  });

  it('match preloads only the loadout and statuses', () => {
    const loadout = defaultLoadout('vanguard');
    expect(loadout).toHaveLength(8);
    const reqs = screenIcons('match', { style: 'vanguard', loadout });
    const skills = reqs.filter((r) => r.family === 'skills');
    expect(skills).toHaveLength(1);
    expect(skills[0].ids).toEqual(loadout);
    expect(skills[0].size).toBe(128);
    const st = reqs.find((r) => r.family === 'statuses')!;
    expect(st.ids).toHaveLength(17); // + aegis, haste (mender)
    expect(st.size).toBe(64);
    expect(reqs.find((r) => r.family === 'actions')!.ids).toEqual(['mine', 'build', 'summon', 'kill']);
    expect(reqs.find((r) => r.family === 'styles')).toEqual({ family: 'styles', ids: ['vanguard'], size: 128 });
    expect(reqs.find((r) => r.family === 'items')!.ids).toEqual(['bread', 'meal', 'regen', 'high_regen', 'pw_potion', 'high_pw']);
    for (const r of reqs) if (r.family === 'skills' || r.family === 'summon_skills') for (const id of r.ids) expect(loadout).toContain(id);
  });

  it('prep lists the style\'s skills', () => {
    const reqs = screenIcons('prep', { style: 'ranger', loadout: [] });
    const s64 = reqs.find((r) => r.family === 'skills' && r.size === 64)!;
    expect(s64.ids).toContain('charged_arrow');
    expect(s64.ids).toContain('retreat_arrow');
    expect(s64.ids).not.toContain('fire_bolt');
    // the style's crafted skills too (listed on the screen, locked or owned)
    expect(s64.ids).toContain('thunder_arrow');
    expect(s64.ids).toContain('thunder_strike');
    expect(s64.ids).not.toContain('frostfire_cage');
    expect(reqs.find((r) => r.family === 'styles' && r.size === 64)!.ids).toContain('ranger');
  });

  it('picker asks for the offered emblems large', () => {
    const [r] = screenIcons('picker', {});
    expect(r.family).toBe('styles');
    expect(r.size).toBe(256);
    expect(r.ids).toContain('vanguard');
  });

  it('skillFamily tells player skills from summon skills', () => {
    expect(skillFamily('axe_strike')).toBe('skills');
    expect(skillFamily('no_such_skill_id')).toBe('summon_skills');
  });

  it('preloadIcons requests each known url once and never rejects', async () => {
    const made: string[] = [];
    class FakeImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(u: string) {
        made.push(u);
        queueMicrotask(() => (u.includes('resolve') ? this.onerror?.() : this.onload?.()));
      }
    }
    vi.stubGlobal('Image', FakeImage);
    try {
      await preloadIcons([{ family: 'skills', ids: ['axe_strike', 'resolve', 'nope'], size: 64 }]);
      await preloadIcons([{ family: 'skills', ids: ['axe_strike'], size: 64 }]);
      expect(made).toHaveLength(2);
      expect(made[0]).toContain('skills/axe_strike_64.webp');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
