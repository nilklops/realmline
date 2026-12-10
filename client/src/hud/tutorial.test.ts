import { describe, expect, it } from 'vitest';
import { fakeParent, type FakeEl } from '../fakedom';
import { CLEARED_MS, TOUCH_TEXT, TutorialHud, type TutMsg, type TutOp, chapterLine, distanceText, markerPlace, stepDots, stepText } from './tutorial';

const CHS = ['基本の動き', '戦い方', '大軍の中で', '戦争の勝ち方', 'しあげの戦い'];
const msg = (o: Partial<TutMsg> = {}): TutMsg => ({ t: 'tut', ch: 1, chs: CHS, step: 'move', idx: 0, n: 8, text: '光の柱まで歩きましょう。', target: [46, 6, 84], show: true, ...o });

function rig() {
  const g = globalThis as { document?: unknown; confirm?: unknown };
  const was = [g.document, g.confirm];
  const { doc, parent, asHtml } = fakeParent();
  g.document = doc;
  const ops: TutOp[] = [];
  const ends: string[] = [];
  const hud = new TutorialHud(asHtml, asHtml, (o) => ops.push(o), (h) => ends.push(h));
  const root = hud.root as unknown as FakeEl;
  return { hud, ops, ends, root, parent, g, restore: () => ([g.document, g.confirm] = was) };
}

describe('tutorial panel helpers', () => {
  it('chapter line, dots and distance', () => {
    expect(chapterLine({ ch: 2, chs: CHS })).toBe('2 / 5　戦い方');
    expect(stepDots(2, 4)).toEqual(['done', 'done', 'cur', 'todo']);
    expect(distanceText(17.6)).toBe('18 m');
    expect(distanceText(0.4)).toBe('');
  });

  it('places the marker on screen, on the edge with an arrow, and behind the camera', () => {
    const on = markerPlace(0, 0, false, 1000, 600);
    expect(on).toMatchObject({ x: 500, y: 300, edge: false });
    const right = markerPlace(3, 0, false, 1000, 600, 50);
    expect(right.edge).toBe(true);
    expect(right.x).toBeCloseTo(950);
    expect(right.y).toBeCloseTo(300);
    expect(right.ang).toBeCloseTo(0);
    // behind the camera and to the right on the mirrored projection: the arrow points left
    const back = markerPlace(0.3, 0, true, 1000, 600, 50);
    expect(back.edge).toBe(true);
    expect(back.x).toBeCloseTo(50);
    expect(Math.abs(back.ang)).toBeCloseTo(Math.PI);
    // straight behind: the bottom edge
    const dead = markerPlace(0, 0, true, 1000, 600, 50);
    expect(dead.y).toBeCloseTo(550);
  });
});

describe('TutorialHud', () => {
  it('shows the step, the counter, 「できた！」 on a completion, and the marker', () => {
    const r = rig();
    try {
      expect(r.hud.on).toBe(false);
      expect(r.root.style.display).toBe('none');
      r.hud.set(msg(), 0);
      expect(r.hud.on).toBe(true);
      expect(r.root.style.display).toBe('');
      expect(r.root.find('tut-ch')!.textContent).toBe('1 / 5　基本の動き');
      expect(r.root.find('tut-text')!.textContent).toBe('光の柱まで歩きましょう。');
      expect(r.root.findAll('tut-dot')).toHaveLength(8);
      expect(r.root.find('tut-count')!.style.display).toBe('none');
      expect(r.hud.target).toEqual([46, 6, 84]);
      r.hud.frame(10, { x: 0.1, y: 0.2, behind: false }, 12.2, 1000, 600);
      const mk = r.parent.find('tut-marker')!;
      expect(mk.style.display).toBe('');
      expect(mk.find('tut-marker-d')!.textContent).toBe('12 m');
      expect(r.root.find('tut-cleared')!.style.display).toBe('none');
      // the next step: 「できた！」 for a moment, the count shows
      r.hud.set(msg({ ch: 2, step: 'aim', idx: 0, n: 5, text: '的を 2 回撃ちましょう。', count: [1, 2], cleared: 'move', target: undefined, show: false }), 100);
      r.hud.frame(200, null, 0, 1000, 600);
      expect(r.root.find('tut-cleared')!.style.display).toBe('');
      expect(r.root.find('tut-count')!.textContent).toBe('1 / 2');
      expect(mk.style.display).toBe('none');
      r.hud.frame(100 + CLEARED_MS + 1, null, 0, 1000, 600);
      expect(r.root.find('tut-cleared')!.style.display).toBe('none');
      // a hidden target (the front step) draws no marker
      r.hud.set(msg({ ch: 3, step: 'front', target: [1, 2, 3], show: false }), 300);
      expect(r.hud.target).toBeNull();
    } finally {
      r.restore();
    }
  });

  it('skip, chapter select and quit send the ops; nothing after the end', async () => {
    const r = rig();
    const body = (r.parent as FakeEl).ownerDocument.body;
    // the kit confirm (never the browser's): answer it with its own buttons
    const answer = async (yes: boolean) => {
      const dlg = body.find('k-confirm')!;
      expect(dlg.find('k-confirm-text')!.textContent).toBe('チュートリアルをやめますか？（ロビーに戻ります）');
      expect(dlg.find('k-confirm-yes')!.textContent).toContain('やめる');
      expect(dlg.find('k-confirm-no')!.textContent).toContain('続ける');
      dlg.find(yes ? 'k-confirm-yes' : 'k-confirm-no')!.dispatch('click');
      await Promise.resolve();
      await Promise.resolve();
    };
    try {
      r.g.confirm = () => { throw new Error('browser confirm used'); };
      r.hud.set(msg(), 0);
      r.root.find('tut-skip')!.dispatch('click');
      r.root.find('tut-chs')!.dispatch('click');
      const gotos = r.root.findAll('tut-goto');
      expect(gotos.map((b) => b.textContent)).toEqual(CHS.map((t, i) => `${i + 1}　${t}`));
      gotos[2].dispatch('click');
      r.root.find('tut-quit')!.dispatch('click');
      await answer(true);
      expect(r.ops).toEqual([{ op: 'skip' }, { op: 'goto', ch: 3 }, { op: 'quit' }]);
      // the final fight cannot be skipped
      r.hud.set(msg({ ch: 5, step: 'final', idx: 0, n: 1 }), 10);
      expect(r.root.classList.contains('final')).toBe(true);
      r.hud.skip();
      expect(r.ops).toHaveLength(3);
      // a refused confirm sends nothing
      const q = r.hud.quit();
      await answer(false);
      await q;
      expect(r.ops).toHaveLength(3);
      // the end: the flag callback once, the panel says so, no more ops
      r.hud.set(msg({ ch: 5, step: 'end', text: 'チュートリアル完了です。おつかれさまでした！', done: true, cleared: 'final' }), 20);
      r.hud.set(msg({ ch: 5, step: 'end', text: 'チュートリアル完了です。おつかれさまでした！', done: true }), 30);
      expect(r.ends).toEqual(['done']);
      expect(r.root.classList.contains('over')).toBe(true);
      r.hud.skip();
      r.hud.goto(1);
      expect(r.ops).toHaveLength(3);
      expect(r.hud.target).toBeNull();
    } finally {
      r.restore();
    }
  });

  it('a quit message marks the flag as quit', () => {
    const r = rig();
    try {
      r.hud.set(msg(), 0);
      r.hud.set(msg({ quit: true }), 5);
      expect(r.ends).toEqual(['quit']);
    } finally {
      r.restore();
    }
  });
});

describe('the tutorial on a touch screen', () => {
  it('steps that name keys or the mouse read as touch controls; the others keep the server text', async () => {
    const fs = await import('node:fs');
    const go = fs.readFileSync(new URL('../../../server/tutorial.go', import.meta.url), 'utf8');
    const ids = new Set([...go.matchAll(/\{id: "([a-z_]+)", text: "([^"]*)"/g)].map((m) => m[1]));
    for (const [id, text] of Object.entries(TOUCH_TEXT)) {
      expect(ids.has(id), `${id} is a step of server/tutorial.go`).toBe(true);
      expect(text).not.toMatch(/クリック|マウス|Esc|Space|Shift|キー|W・A|[A-Z] (を|で)/);
    }
    // every server step that names a key has its touch wording
    for (const [, id, text] of go.matchAll(/\{id: "([a-z_]+)", text: "([^"]*)"/g)) {
      if (/クリック|マウス|Space|Shift|キー|W・A・S・D|(^|[^A-Za-z])[A-Z] ?(を|で|か)/.test(text)) expect(TOUCH_TEXT[id], `${id}: ${text}`).toBeTruthy();
    }
    expect(stepText({ step: 'move', text: 'W・A・S・D で歩きます。' }, true)).toBe(TOUCH_TEXT.move);
    expect(stepText({ step: 'move', text: 'W・A・S・D で歩きます。' }, false)).toBe('W・A・S・D で歩きます。');
    expect(stepText({ step: 'hop', text: '段に乗れます。' }, true)).toBe('段に乗れます。');
  });
});
