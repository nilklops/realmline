import { describe, expect, it } from 'vitest';
import { fakeParent, type FakeEl } from '../fakedom';
import { keyRows } from './keys';
import { SettingsPanel, levelText } from './settings';
import { lookPrefs, resetLookPrefsCache, setLookPrefs } from '../lookprefs';

function rig() {
  const g = globalThis as { document?: unknown };
  const was = g.document;
  const { doc, parent, asHtml } = fakeParent();
  g.document = doc;
  const got: string[] = [];
  const p = new SettingsPanel(asHtml, asHtml, {
    onToggle: (o) => got.push(`open:${o}`),
    onVolume: (v) => got.push(`vol:${v}`),
    onMusicVolume: (v) => got.push(`music:${v}`),
    onShake: (v) => got.push(`shake:${v}`),
    onHoldRepeat: (on) => got.push(`hold:${on}`),
    onVoiceVolume: (v) => got.push(`voice:${v}`),
    onVoice: (v) => got.push(`speak:${v}`),
    onRadioVoices: (v) => got.push(`radio:${v}`),
    onRadioBots: (on) => got.push(`bots:${on}`),
  });
  return { p, got, root: p.root as unknown as FakeEl, parent, restore: () => (g.document = was) };
}

describe('settings screen', () => {
  it('マウス感度 / タッチ感度 / 上下反転: shown, applied at once and remembered', () => {
    const store = new Map<string, string>();
    const g = globalThis as { localStorage?: unknown };
    const was = g.localStorage;
    g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) };
    resetLookPrefsCache();
    const r = rig();
    try {
      const rows = r.root.findAll('set-sens');
      expect(rows.map((row) => row.children[0].textContent)).toEqual(['マウス感度', 'タッチ感度']);
      const mouse = rows[0].children[1] as unknown as { value: string; min: string; max: string; dispatch(t: string): void };
      expect([mouse.value, mouse.min, mouse.max]).toEqual(['100', '20', '300']);
      expect(rows[0].children[2].textContent).toBe('1.0×');
      mouse.value = '250';
      mouse.dispatch('input');
      expect(lookPrefs().mouse).toBe(2.5);
      expect(rows[0].children[2].textContent).toBe('2.5×');
      const inv = r.root.find('set-invert')!;
      expect(inv.textContent).toBe('上下反転');
      const box = inv.children[0] as unknown as { checked: boolean; dispatch(t: string): void };
      box.checked = true;
      box.dispatch('change');
      expect(lookPrefs().invertY).toBe(true);
      // remembered: a fresh load reads it back (clamped)
      resetLookPrefsCache();
      expect(lookPrefs()).toEqual({ mouse: 2.5, touch: 1, invertY: true });
      setLookPrefs({ touch: 9 });
      expect(lookPrefs().touch).toBe(3);
    } finally {
      r.restore();
      g.localStorage = was;
      resetLookPrefsCache();
    }
  });

  it('level text', () => {
    expect(levelText(0.5)).toBe('50');
    expect(levelText(0.5, { muted: true })).toBe('ミュート');
    expect(levelText(0, { zero: 'オフ' })).toBe('オフ');
  });

  it('opens and closes from the ⚙ button, its ✕ and 閉じる; the sliders and the hold box report', () => {
    const r = rig();
    try {
      expect(r.p.open).toBe(false);
      expect(r.root.classList.contains('on')).toBe(false);
      (r.p.gear as unknown as FakeEl).dispatch('click');
      expect(r.p.open).toBe(true);
      expect(r.root.classList.contains('on')).toBe(true);
      r.root.find('k-x')!.dispatch('click');
      expect(r.p.open).toBe(false);
      r.p.toggle();
      r.root.find('set-close')!.dispatch('click');
      expect(r.got.filter((s) => s.startsWith('open'))).toEqual(['open:true', 'open:false', 'open:true', 'open:false']);
      // the sections: 音と画面 and 操作
      expect(r.root.findAll('set-sec').map((s) => s.children[0].textContent)).toEqual(['音と画面', '操作']);
      const inputs = r.root.findAll('set-row').map((row) => row.children[1] as unknown as { value: string; dispatch(t: string): void });
      expect(r.root.findAll('set-row').map((row) => row.children[0].textContent)).toEqual(['全体', '音楽', '効果音', '環境音', 'ボイス音量', 'ボイス', '無線の声', '揺れ', 'マウス感度', 'タッチ感度']);
      inputs[2].value = '40';
      inputs[2].dispatch('input');
      inputs[1].value = '0';
      inputs[1].dispatch('input');
      inputs[7].value = '100';
      inputs[7].dispatch('input');
      const hold = r.root.findAll('set-check')[1].children[0] as unknown as { checked: boolean; dispatch(t: string): void };
      r.p.setHoldRepeat(true);
      expect(hold.checked).toBe(true);
      hold.checked = false;
      hold.dispatch('change');
      expect(r.got.slice(4)).toEqual(['vol:0.4', 'music:0', 'shake:1', 'hold:false']);
      // the radio: ボイス音量 and 男声 / 女声
      inputs[4].value = '80';
      inputs[4].dispatch('input');
      const voices = r.root.find('set-seg')!.children;
      expect(voices.map((b) => b.textContent)).toEqual(['男声', '女声']);
      voices[1].dispatch('click');
      expect(r.got.slice(8)).toEqual(['voice:0.8', 'speak:f1']);
      expect(voices[1].classList.contains('on')).toBe(true);
      r.p.setVoice('m1');
      expect(voices[0].classList.contains('on')).toBe(true);
      expect(voices[1].classList.contains('on')).toBe(false);
      expect(r.root.findAll('set-check')[1].textContent).toBe('押しっぱなしで連続攻撃');
      // the radio in a busy war: 無線の声 すべて / 人の味方だけ / なし, BOTの無線を表示
      const modes = r.root.findAll('set-seg')[1].children;
      expect(modes.map((b) => b.textContent)).toEqual(['すべて', '人の味方だけ', 'なし']);
      r.p.setRadio({ voices: 'humans', bots: true });
      expect(modes[1].classList.contains('on')).toBe(true);
      modes[2].dispatch('click');
      expect(modes[2].classList.contains('on') && !modes[1].classList.contains('on')).toBe(true);
      const bots = r.root.find('set-radio-bots')!;
      expect(bots.textContent).toBe('BOTの無線を表示');
      const box = bots.children[0] as unknown as { checked: boolean; dispatch(t: string): void };
      expect(box.checked).toBe(true);
      box.checked = false;
      box.dispatch('change');
      expect(r.got.slice(10)).toEqual(['radio:off', 'bots:false']);
      // Esc typed into a focused input closes the screen (the game's key handler skips inputs)
      r.p.toggle(true);
      r.root.dispatch('keydown', { code: 'Escape', target: { tagName: 'INPUT' }, preventDefault() {} } as never);
      expect(r.p.open).toBe(false);
      // the shown values
      r.p.setVolume(0.7, false);
      r.p.setMusicVolume(0, false);
      r.p.setShake(0);
      r.p.setVoiceVolume(0.8, false);
      expect(r.root.findAll('set-n').map((n) => n.textContent)).toEqual(['', 'オフ', '70', '', '80', 'なし', '1.0×', '1.0×']);
      r.p.setVolume(0.7, true);
      expect(r.root.findAll('set-n')[2].textContent).toBe('ミュート');
      // 全体 / 環境音: straight to the audio manager, and they follow it
      const calls: string[] = [];
      const mix = {
        masterVolume: 1, ambVolume: 0.3, muted: false, listeners: new Set<() => void>(),
        setMasterVolume(v: number) { calls.push(`master:${v}`); this.masterVolume = v; for (const f of this.listeners) f(); },
        setAmbVolume(v: number) { calls.push(`amb:${v}`); this.ambVolume = v; for (const f of this.listeners) f(); },
      };
      r.p.bindMix(mix);
      expect([r.root.findAll('set-n')[0].textContent, r.root.findAll('set-n')[3].textContent]).toEqual(['100', '30']);
      inputs[0].value = '60';
      inputs[0].dispatch('input');
      inputs[3].value = '0';
      inputs[3].dispatch('input');
      expect(calls).toEqual(['master:0.6', 'amb:0']);
      expect([r.root.findAll('set-n')[0].textContent, r.root.findAll('set-n')[3].textContent]).toEqual(['60', 'オフ']);
      r.p.dispose();
      expect(mix.listeners.size).toBe(0);
    } finally {
      r.restore();
    }
  });

  it('通信方式: only with onTransport; one shared value; a note says when it applies (in a war: the next connection)', () => {
    const g = globalThis as { document?: unknown };
    const was = g.document;
    const { doc, asHtml } = fakeParent();
    g.document = doc;
    try {
      // without onTransport (no picker to save to) there is no row
      const none = new SettingsPanel(asHtml, asHtml, {});
      expect((none.root as unknown as FakeEl).find('set-xport')).toBeUndefined();
      const got: string[] = [];
      const p = new SettingsPanel(asHtml, asHtml, { onTransport: (v) => got.push(v) });
      const root = p.root as unknown as FakeEl;
      const row = root.find('set-xport')!;
      expect(row.children[0].textContent).toBe('通信方式');
      const btns = row.find('set-seg')!.children;
      expect(btns.map((b) => b.textContent)).toEqual(['自動', 'WebSocket', 'WebTransport']);
      // no note until one is given (the lobby: the next sortie is the next connection anyway)
      expect(root.find('set-xport-note')).toBeUndefined();
      p.setTransport('wt');
      expect(btns[2].classList.contains('on')).toBe(true);
      btns[1].dispatch('click');
      expect(got).toEqual(['ws']);
      expect(btns[1].classList.contains('on') && !btns[2].classList.contains('on')).toBe(true);
      p.setTransportNote('次の接続から有効');
      p.setTransportNote('次の接続から有効'); // idempotent: one note
      expect(root.findAll('set-xport-note').map((n) => n.textContent)).toEqual(['次の接続から有効']);
    } finally {
      g.document = was;
    }
  });

  it('the key table: two columns of [key, action]', () => {
    const r = rig();
    try {
      r.p.setKeys(keyRows());
      const keys = r.root.findAll('set-key').map((k) => [k.children[0].textContent, k.children[1].textContent]);
      expect(keys).toContainEqual(['左クリック', '発動（押しっぱなしで連続）']);
      expect(keys).toContainEqual(['H ・ Esc', '設定（この画面）を開く・閉じる']);
      expect(keys).toContainEqual(['B', '建築']);
    } finally {
      r.restore();
    }
  });
});

describe('keyRows', () => {
  it('the range leaves out the keys it refuses', () => {
    const war = keyRows().map((r) => r[0]);
    expect(war).toEqual(expect.arrayContaining(['R', 'X', 'T', 'B', 'Z', 'V', 'P', 'M', 'K', 'Tab']));
    const range = keyRows({ range: true });
    expect(range.map((r) => r[0])).not.toEqual(expect.arrayContaining(['X']));
    for (const k of ['X', 'T', 'B', 'Z', 'V']) expect(range.map((r) => r[0])).not.toContain(k);
    expect(range).toContainEqual(['P', '職業と技を選ぶ']);
  });
});

describe('戦場を離れる (a battle room war)', () => {
  it('is absent by default; asks with the kit confirm (never the browser), and leaves only on yes', async () => {
    const r = rig();
    const g = globalThis as { confirm?: unknown };
    const wasConfirm = g.confirm;
    g.confirm = () => {
      throw new Error('browser confirm used');
    };
    const body = (r.root as unknown as { ownerDocument: { body: FakeEl } }).ownerDocument.body;
    const answer = async (yes: boolean) => {
      const dlg = body.find('k-confirm')!;
      expect(dlg.find('k-title')!.textContent).toBe('戦場を離れる');
      expect(dlg.find('k-confirm-text')!.textContent).toContain('BOTが引き継ぎ');
      dlg.find(yes ? 'k-confirm-yes' : 'k-confirm-no')!.dispatch('click');
      for (let i = 0; i < 4; i++) await Promise.resolve();
    };
    try {
      expect(r.root.find('set-leave')).toBeUndefined();
      let left = 0;
      r.p.setLeave(() => left++);
      const btn = r.root.find('set-leave')!;
      expect(btn.find('k-lbl')!.textContent).toBe('戦場を離れる');
      expect(btn.classList.contains('k-danger')).toBe(true);
      r.p.toggle(true);
      btn.dispatch('click');
      btn.dispatch('click'); // a second press while it is open: still one dialog
      expect(body.findAll('k-confirm')).toHaveLength(1);
      await answer(false);
      expect(left).toBe(0);
      expect(r.p.open).toBe(true);
      btn.dispatch('click');
      await answer(true);
      expect(left).toBe(1);
      expect(r.p.open).toBe(false); // the screen closes as the match ends
      r.p.setLeave(null);
      expect(r.root.find('set-leave')).toBeUndefined();
    } finally {
      g.confirm = wasConfirm;
      r.restore();
    }
  });
});
