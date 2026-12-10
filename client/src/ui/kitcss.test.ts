import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// A CSS animation's values beat normal author declarations, and fill-mode both keeps the last keyframe after the run.
// So an element whose kit class animates `transform` must not be placed or scaled with `transform` anywhere else:
// that declaration is lost (Task 5 review: the toast sat with its left edge at screen centre, unscaled).
const read = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const kit = read('./kit.css');
const style = read('../style.css');

/** top-level rules (keyframes blocks skipped) as [selector, body] */
function rules(css: string): [string, string][] {
  const out: [string, string][] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  const flat = css.replace(/@keyframes[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');
  for (let m; (m = re.exec(flat)); ) out.push([m[1].trim(), m[2]]);
  return out;
}

/** keyframes names whose frames set transform */
function transformKeyframes(css: string): Set<string> {
  const out = new Set<string>();
  for (const m of css.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)[^{}]*\}/g))
    if (/(^|[\s;{])transform\s*:/.test(m[2])) out.add(m[1]);
  return out;
}

/** kit classes (e.g. "k-toast") whose rule runs an animation that sets transform */
function animatedClasses(): string[] {
  const kf = transformKeyframes(kit);
  const out: string[] = [];
  for (const [sel, body] of rules(kit)) {
    const a = /animation(?:-name)?\s*:\s*([^;]+)/.exec(body);
    if (!a || !a[1].split(/[\s,]+/).some((n) => kf.has(n))) continue;
    for (const c of sel.matchAll(/\.([\w-]+)/g)) out.push(c[1]);
  }
  return out;
}

describe('kit css', () => {
  it('the toast entry animation sets transform (so callers must not)', () => {
    expect(transformKeyframes(kit).has('k-toast-in')).toBe(true);
    expect(animatedClasses()).toContain('k-toast');
  });

  it('no rule places or scales a transform-animated kit element with transform', () => {
    const bad: string[] = [];
    for (const cls of animatedClasses())
      for (const [sel, body] of [...rules(style), ...rules(kit)])
        if (new RegExp(`\\.${cls}(?![\\w-])`).test(sel) && /(^|[\s;])transform\s*:/.test(body)) bad.push(sel);
    expect(bad).toEqual([]);
  });

  it('the game toast is centred and UI-scaled with translate/scale', () => {
    const r = rules(style).find(([sel]) => sel === '.k-toast.toast');
    expect(r).toBeDefined();
    expect(r![1]).toMatch(/(^|[\s;])left\s*:\s*50%/);
    expect(r![1]).toMatch(/(^|[\s;])translate\s*:\s*-50%\s+0/);
    expect(r![1]).toMatch(/(^|[\s;])scale\s*:\s*var\(--ui-scale\)/);
  });
});

describe('phone layout css', () => {
  const all = [...rules(kit), ...rules(style)];
  const body = (sel: string) => all.filter(([s]) => s.split(',').map((x) => x.trim()).includes(sel)).map(([, b]) => b).join(';');

  it('the ✕ close button is hidden on a PC and a ≥ 44 px target on touch', () => {
    expect(body('.k-x')).toMatch(/display\s*:\s*none/);
    const t = body("[data-input='touch'] .k-x");
    expect(t).toMatch(/display\s*:\s*(inline-)?(grid|flex|block)/);
    for (const p of ['min-width', 'min-height']) expect(Number(new RegExp(`${p}\\s*:\\s*(\\d+)px`).exec(t)?.[1]), p).toBeGreaterThanOrEqual(44);
  });

  it('panels on touch are full-height sheets: 100dvh minus the safe areas, the body scrolls', () => {
    for (const sel of ["[data-input='touch'] .k-panel.town-panel", "[data-input='touch'] .k-modal > .k-panel.prep-box", "[data-input='touch'] .k-modal > .k-panel.res-box", "[data-input='touch'] .k-panel.picker-box"]) {
      const b = body(sel);
      expect(b, sel).toMatch(/max-height\s*:\s*calc\(100dvh[^;]*safe-area-inset-top[^;]*safe-area-inset-bottom/);
    }
    for (const sel of ["[data-input='touch'] .k-panel.town-panel > .k-body", "[data-input='touch'] .k-modal > .k-panel.prep-box > .k-body", "[data-input='touch'] .k-modal > .k-panel.res-box > .k-body", "[data-input='touch'] .k-panel.picker-box > .k-body"])
      expect(body(sel), sel).toMatch(/overflow(-y)?\s*:\s*(hidden )?auto/);
  });

  it('the town on touch: the emote and menu buttons and the context button are ≥ 44 px after the HUD scale (0.6 at the least)', () => {
    for (const sel of ["[data-input='touch'] .k-slot.te-slot", "[data-input='touch'] .town-menu .k-slot.act-btn", "[data-input='touch'] .th-ctx.on"]) {
      const b = body(sel);
      const h = Number(/(?:^|[\s;])(?:min-)?height\s*:\s*(\d+)px/.exec(b)?.[1]);
      expect(h * 0.6, sel).toBeGreaterThanOrEqual(44);
    }
    // the PC key help and the F prompt line give way to the context button
    expect(body("[data-input='touch'] .th-keys")).toMatch(/display\s*:\s*none/);
    expect(body("[data-input='touch'] .th-prompt.on")).toMatch(/display\s*:\s*none/);
    expect(body('.th-ctx')).toMatch(/display\s*:\s*none/);
  });

  it('the chat sits top left on touch (out of the left thumb\'s way, above the keyboard) and its input line stays tappable', () => {
    // under the channel line (town/scene.ts mountTouch moves it into r-tl): no shift by the keyboard height,
    // which would push it off the top of the screen
    expect(body("[data-input='touch'] .k-panel.town-chat")).not.toMatch(/translate/);
    expect(body("[data-input='touch'] .town-chat .tc-row")).toMatch(/display\s*:\s*flex/);
    expect(body("[data-input='touch'] .town-chat:not(.typing) .tc-row")).toMatch(/min-height\s*:\s*44px/);
  });

  it('the portrait hint covers the page above everything', () => {
    expect(body('.orient-hint')).toMatch(/display\s*:\s*none/);
    expect(body('.orient-hint.on')).toMatch(/display\s*:\s*(grid|flex)/);
    expect(Number(/z-index\s*:\s*(\d+)/.exec(body('.orient-hint'))?.[1])).toBeGreaterThan(40);
  });
});

