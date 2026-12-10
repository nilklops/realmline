// The result box's fit into the HUD's free middle (kit.css "result"; craft Task 13 fix round 1): the constants in
// the CSS, evaluated against the match HUD's extents (kit.css "match HUD", measured on the GPU at s = 1), at the
// window sizes the brief names and two other aspects. result-shots.mjs checks the same on screen.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { uiScale } from './kit';

const css = readFileSync(new URL('./kit.css', import.meta.url), 'utf8');
const rule = (sel: string): string => {
  const i = css.indexOf(sel + ' {');
  expect(i, sel).toBeGreaterThanOrEqual(0);
  return css.slice(i, css.indexOf('}', i));
};
const box = rule('.k-modal > .k-panel.res-box');
const num = (re: RegExp): number[] => {
  const m = box.match(re);
  expect(m, String(re)).not.toBeNull();
  return m!.slice(1).map(Number);
};
// width: Wpx; max-width: calc((100vw - Apx) / s - Bpx); max-height: calc((100vh - Cpx) / s - Dpx); margin-top: calc(Epx + Fpx * s)
const [W] = num(/\bwidth: (\d+)px/);
const [A, B] = num(/max-width: calc\(\(100vw - (\d+)px\) \/ var\(--ui-scale\) - (\d+)px\)/);
const [C, D] = num(/max-height: calc\(\(100vh - (\d+)px\) \/ var\(--ui-scale\) - (\d+)px\)/);
const [E, F] = num(/margin-top: calc\((\d+)px \+ (\d+)px \* var\(--ui-scale\)\)/);

// the HUD at scale s (CSS px): the top centre gauges end at 10 + 89·s, the bottom centre vitals start 8 + 166·s
// above the bottom, the left panels (help, log) end at 14 + 300·s, the minimap starts 14 + 244·s from the right
const hud = (w: number, h: number, s: number) => ({ top: 10 + 89 * s, bottom: h - 8 - 166 * s, left: 14 + 300 * s, right: w - 14 - 244 * s });

describe('result box layout', () => {
  for (const [w, h] of [[1280, 720], [1920, 1080], [1024, 768], [2560, 1080]]) {
    it(`${w}×${h}: the box keeps 8 px clear of the HUD on every side`, () => {
      const s = uiScale(w, h);
      const width = Math.min(W, (w - A) / s - B) * s;
      const top = E + F * s;
      const bottom = top + ((h - C) / s - D) * s;
      const x0 = (w - width) / 2;
      const g = hud(w, h, s);
      expect(top - g.top).toBeGreaterThanOrEqual(8);
      expect(g.bottom - bottom).toBeGreaterThanOrEqual(8 - 1e-9);
      expect(x0 - g.left).toBeGreaterThanOrEqual(8 - 1e-9);
      expect(g.right - (x0 + width)).toBeGreaterThanOrEqual(8);
      // room for the 戦果 block and ten rows without a scroll bar (414 px at s = 1, measured)
      expect((h - C) / s - D).toBeGreaterThanOrEqual(414);
    });
  }

  it('is opaque, so no HUD text shows through the table', () => {
    expect(box).toMatch(/background: var\(--k-panel-bg-opaque\)/);
    expect(css).toMatch(/--k-panel-bg-opaque: rgb\(\d+, \d+, \d+\);/);
  });

  it('hides the bottom centre prompts under it while open', () => {
    for (const sel of ['.r-bc > .econ-hint', '.r-bc > .mining', '.r-bc .mh-aim']) expect(css).toContain(`body:has(.k-modal.result.on) ${sel}`);
  });
});
