import { describe, expect, it } from 'vitest';
import { FakeDoc, type FakeEl } from './fakedom';
import { VOX } from './voxcore';
import {
  FAR_RIG_M, QUALITY, QUALITY_KEY, QUALITY_LABEL, SHADOW_LOW_M, farRigDue, loadQuality, pixelRatioFor, qualityPicker,
  saveQuality, shadowShown, warPlateCap,
} from './quality';

describe('QUALITY table (pinned decision)', () => {
  it('has the three presets with the pinned values', () => {
    expect(QUALITY).toEqual({
      high: { pixelRatioCap: 2, shadows: 'on', distScale: 1, grassScale: 1, farRigEvery: 1, plates: 40 },
      mid: { pixelRatioCap: 1.5, shadows: 'low', distScale: 0.75, grassScale: 0.6, farRigEvery: 2, plates: 25 },
      low: { pixelRatioCap: 1, shadows: 'off', distScale: 0.55, grassScale: 0.3, farRigEvery: 3, plates: 15 },
    });
    expect(FAR_RIG_M).toBe(40);
  });

  it('labels 高 / 中 / 低', () => expect(QUALITY_LABEL).toEqual({ high: '高', mid: '中', low: '低' }));

  it('every knob is no heavier going down the presets', () => {
    const [h, m, l] = [QUALITY.high, QUALITY.mid, QUALITY.low];
    for (const k of ['pixelRatioCap', 'distScale', 'grassScale', 'plates'] as const) {
      expect(h[k]).toBeGreaterThanOrEqual(m[k]);
      expect(m[k]).toBeGreaterThanOrEqual(l[k]);
    }
    expect(h.farRigEvery).toBeLessThanOrEqual(m.farRigEvery);
    expect(m.farRigEvery).toBeLessThanOrEqual(l.farRigEvery);
  });
});

describe('high = today (quality 高 = the look before presets)', () => {
  it('pixel ratio cap 2, as both scenes had (Math.min(2, devicePixelRatio))', () => {
    expect(QUALITY.high.pixelRatioCap).toBe(2);
    expect(pixelRatioFor(QUALITY.high, 3)).toBe(2);
    expect(pixelRatioFor(QUALITY.high, 1)).toBe(1);
    expect(pixelRatioFor(QUALITY.high, 0)).toBe(1); // no devicePixelRatio: 1, as before
  });

  it('the plate cap stays 40 and the war stays uncapped on high', () => {
    expect(QUALITY.high.plates).toBe(40);
    expect(warPlateCap('high')).toBe(Infinity);
  });

  it('every remote shadow and every rig update stays on', () => {
    for (const d of [0, 10, 39, 41, 80, 500]) {
      expect(shadowShown(QUALITY.high, d)).toBe(true);
      for (let f = 0; f < 6; f++) expect(farRigDue(QUALITY.high, d, f, 7)).toBe(true);
    }
  });

  it('distance and grass scales are 1: terrain lod [60, 120] m, grass radius 25 m, fog as before', () => {
    expect(QUALITY.high.distScale).toBe(1);
    expect(QUALITY.high.grassScale).toBe(1);
    expect(VOX.terrainLodM).toEqual([60, 120]);
    expect(VOX.grassRadiusM).toBe(25);
  });
});

describe('knob helpers', () => {
  it('pixelRatioFor caps the device ratio', () => {
    expect(pixelRatioFor(QUALITY.mid, 3)).toBe(1.5);
    expect(pixelRatioFor(QUALITY.low, 3)).toBe(1);
    expect(pixelRatioFor(QUALITY.low, 0.5)).toBe(0.5);
  });

  it('shadows: low keeps those within SHADOW_LOW_M, off none', () => {
    expect(shadowShown(QUALITY.mid, SHADOW_LOW_M - 1)).toBe(true);
    expect(shadowShown(QUALITY.mid, SHADOW_LOW_M + 1)).toBe(false);
    expect(shadowShown(QUALITY.low, 1)).toBe(false);
  });

  it('far rigs (> 40 m) update every farRigEvery frames, staggered by id; near ones every frame', () => {
    const due = (q: keyof typeof QUALITY, d: number, id: number) => [0, 1, 2, 3, 4, 5].filter((f) => farRigDue(QUALITY[q], d, f, id)).length;
    expect(due('mid', 30, 1)).toBe(6);
    expect(due('mid', 41, 1)).toBe(3);
    expect(due('low', 41, 1)).toBe(2);
    expect(due('low', FAR_RIG_M, 1)).toBe(6); // 40 m itself is not far
    // ids spread the updates over the frames
    expect(farRigDue(QUALITY.low, 50, 0, 0)).not.toBe(farRigDue(QUALITY.low, 50, 0, 1));
  });

  it('war plate cap: mid 25, low 15', () => {
    expect(warPlateCap('mid')).toBe(25);
    expect(warPlateCap('low')).toBe(15);
  });
});

describe('loadQuality / saveQuality (localStorage ryoiki.quality)', () => {
  const store = (v: string | null) => (k: string) => (k === QUALITY_KEY ? v : null);
  it('defaults: low in touch mode, high otherwise', () => {
    expect(loadQuality(true, store(null))).toBe('low');
    expect(loadQuality(false, store(null))).toBe('high');
  });
  it('a stored choice wins in both modes', () => {
    for (const q of ['high', 'mid', 'low'] as const) {
      expect(loadQuality(true, store(q))).toBe(q);
      expect(loadQuality(false, store(q))).toBe(q);
    }
  });
  it('an unknown value or blocked storage falls back to the default', () => {
    expect(loadQuality(true, store('ultra'))).toBe('low');
    expect(loadQuality(false, () => { throw new Error('blocked'); })).toBe('high');
  });
  it('saveQuality writes the key and ignores a blocked storage', () => {
    const w: Record<string, string> = {};
    saveQuality('mid', (k, v) => void (w[k] = v));
    expect(w).toEqual({ [QUALITY_KEY]: 'mid' });
    expect(() => saveQuality('low', () => { throw new Error('blocked'); })).not.toThrow();
  });
});

describe('qualityPicker', () => {
  it('draws 画質 with 高 / 中 / 低, marks the current one and reports a pick', () => {
    const doc = new FakeDoc();
    const parent = doc.createElement('div');
    const picked: string[] = [];
    const p = qualityPicker(parent as unknown as HTMLElement, 'low', (q) => picked.push(q));
    const row = parent.children[0] as FakeEl;
    expect(row.textContent).toBe('画質高中低');
    const btns = row.children.filter((c) => c.tagName === 'BUTTON');
    expect(btns.map((b) => b.textContent)).toEqual(['高', '中', '低']);
    expect(btns.map((b) => b.classList.contains('on'))).toEqual([false, false, true]);
    btns[1].dispatch('click', {});
    expect(picked).toEqual(['mid']);
    expect(btns.map((b) => b.classList.contains('on'))).toEqual([false, true, false]);
    p.set('high');
    expect(btns.map((b) => b.classList.contains('on'))).toEqual([true, false, false]);
  });
});
