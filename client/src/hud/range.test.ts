import { describe, expect, it } from 'vitest';
import { fakeParent, type FakeEl } from '../fakedom';
import { RangeHud, type RangeMsg, type RangeOp, meterLines, num } from './range';

const msg = (o: Partial<RangeMsg> = {}): RangeMsg => ({ t: 'range', style: 'guardian', pw: false, meter: { total: 0, dps: 0, hits: 0, targets: 0, best: 0 }, ...o });

function rig() {
  const g = globalThis as { document?: unknown; confirm?: unknown };
  const was = [g.document, g.confirm];
  const { doc, asHtml } = fakeParent();
  g.document = doc;
  const ops: RangeOp[] = [];
  let picks = 0;
  const hud = new RangeHud(asHtml, (o) => ops.push(o), () => picks++);
  const root = hud.root as unknown as FakeEl;
  return { hud, ops, root, g, doc, picks: () => picks, restore: () => ([g.document, g.confirm] = was) };
}

describe('range meter lines', () => {
  it('formats the totals and the last cast', () => {
    expect(num(12345.4)).toBe('12,345');
    expect(meterLines({ total: 12345, dps: 812, hits: 40, last: 'quake', targets: 6, best: 9 })).toEqual([
      ['合計ダメージ', '12,345'],
      ['DPS（10 秒）', '812'],
      ['命中', '40 回'],
      ['直前の技', '地鳴り　6 体に命中'],
      ['一度に当てた最多', '9 体'],
    ]);
    expect(meterLines({ total: 0, dps: 0, hits: 0, targets: 0, best: 0 })[3][1]).toBe('—');
  });
});

describe('RangeHud', () => {
  it('stays hidden until a range message, then shows the style and the meter', () => {
    const r = rig();
    try {
      expect(r.hud.on).toBe(false);
      expect(r.root.style.display).toBe('none');
      r.hud.set(msg({ style: 'ranger', meter: { total: 900, dps: 90, hits: 3, last: 'arrow_rain', targets: 7, best: 7 } }));
      expect(r.hud.on).toBe(true);
      expect(r.root.style.display).toBe('');
      expect(r.root.find('rng-style')!.textContent).toBe('弓兵');
      const vals = r.root.findAll('rng-v').map((e) => e.textContent);
      expect(vals).toEqual(['900', '90', '3 回', '一斉射　7 体に命中', '7 体']);
      expect(r.root.find('rng-pw')!.textContent).toBe('Pw 無限：オフ');
    } finally {
      r.restore();
    }
  });

  it('sends the toggles, reset, meter reset and quit; opens the picker', async () => {
    const r = rig();
    // the kit confirm (never the browser's): answer it with its own buttons
    const answer = async (yes: boolean) => {
      const dlg = r.doc.body.find('k-confirm')!;
      expect(dlg.find('k-confirm-text')!.textContent).toBe('練習場を出ますか？（ロビーに戻ります）');
      dlg.find(yes ? 'k-confirm-yes' : 'k-confirm-no')!.dispatch('click');
      await Promise.resolve();
      await Promise.resolve();
    };
    try {
      r.g.confirm = () => { throw new Error('browser confirm used'); };
      r.hud.set(msg());
      r.root.find('rng-pw')!.dispatch('click');
      r.hud.set(msg({ pw: true }));
      expect(r.root.find('rng-pw')!.classList.contains('on')).toBe(true);
      r.root.find('rng-pw')!.dispatch('click');
      r.root.find('rng-reset')!.dispatch('click');
      r.root.find('rng-clear')!.dispatch('click');
      r.root.find('rng-pick')!.dispatch('click');
      expect(r.picks()).toBe(1);
      r.root.find('rng-quit')!.dispatch('click');
      r.root.find('rng-quit')!.dispatch('click'); // a second press while it is open: still one dialog
      expect(r.doc.body.findAll('k-confirm')).toHaveLength(1);
      await answer(false);
      expect(r.doc.body.find('k-confirm')).toBeUndefined();
      r.root.find('rng-quit')!.dispatch('click');
      await answer(true);
      expect(r.ops).toEqual([{ op: 'pw', on: true }, { op: 'pw', on: false }, { op: 'reset' }, { op: 'meter' }, { op: 'quit' }]);
      // after the quit nothing more is sent
      r.hud.set(msg({ quit: true }));
      expect(r.root.classList.contains('over')).toBe(true);
      r.hud.togglePw();
      await r.hud.quit();
      expect(r.doc.body.find('k-confirm')).toBeUndefined();
      expect(r.ops).toHaveLength(5);
    } finally {
      r.restore();
    }
  });
});
