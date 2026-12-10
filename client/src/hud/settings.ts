// The settings screen (設定): a modal opened by H, Esc (when nothing else is open) or the ⚙ button. Two sections:
// 音と画面 (the 全体 / 音楽 / 効果音 / 環境音 / ボイス音量 / 揺れ sliders, the team radio's ボイス 男声・女声, 無線の声 すべて・人の味方だけ・なし
// and BOTの無線を表示, and 押しっぱなしで連続攻撃) and 操作 (マウス感度, タッチ感度 on a touch screen, 上下反転 — lookprefs.ts,
// applied at once and remembered; the key table; the touch controls on a touch screen). It replaced the always-visible key list box top left. While it is open the scene suspends the
// input (the pointer is released, held keys drop, keys do not move the character).
import { kitTip } from '../ui/tip';
import { closeX, el, kitButton } from '../ui/kit';
import { kitConfirm } from '../ui/dialog';
import { RADIO_VOICE_MODES, type RadioVoiceMode } from '../radio/radio';
import type { TransportPref } from '../transport';
import { SENS_MAX, SENS_MIN, lookPrefs, sensText, setLookPrefs } from '../lookprefs';

export interface SettingsEvents {
  /** the screen opened or closed (the scene suspends the input) */
  onToggle?(open: boolean): void;
  onVolume?(v: number): void;
  onMusicVolume?(v: number): void;
  onShake?(v: number): void;
  onHoldRepeat?(on: boolean): void;
  /** the team radio's voice volume (0..1) */
  onVoiceVolume?(v: number): void;
  /** the team radio's voice: m1 男声, f1 女声 */
  onVoice?(v: 'm1' | 'f1'): void;
  /** 無線の声: which radio lines are voiced (radio.ts voiceWanted) */
  onRadioVoices?(v: RadioVoiceMode): void;
  /** BOTの無線を表示: bots' radio lines as compact cut-ins and markers */
  onRadioBots?(on: boolean): void;
  /** 通信方式 (the row shows when this is given: the battle rooms' lobby and a war's settings): auto, or force the WebSocket / WebTransport */
  onTransport?(v: TransportPref): void;
}

/** a slider's number: ミュート / オフ / なし / 0..100 */
export function levelText(v: number, opts: { muted?: boolean; zero?: string } = {}): string {
  if (opts.muted) return 'ミュート';
  if (v === 0 && opts.zero) return opts.zero;
  return String(Math.round(v * 100));
}

/** the audio manager's 全体 / 環境音 (audiomgr.ts AudioManager) */
export interface Mix {
  masterVolume: number;
  ambVolume: number;
  muted: boolean;
  setMasterVolume(v: number): void;
  setAmbVolume(v: number): void;
  readonly listeners: Set<() => void>;
}

interface Slider { input: HTMLInputElement; num: HTMLElement; row: HTMLElement }

export class SettingsPanel {
  readonly root: HTMLElement;
  /** the ⚙ button (placed by the caller) */
  readonly gear: HTMLButtonElement;
  open = false;
  private readonly vol: Slider;
  private readonly music: Slider;
  private readonly shake: Slider;
  private readonly voiceVol: Slider;
  private readonly master: Slider;
  private readonly amb: Slider;
  private mix: Mix | null = null;
  private mixOff: (() => void) | null = null;
  private readonly voiceBtns: Record<'m1' | 'f1', HTMLButtonElement>;
  private readonly radioBtns = new Map<RadioVoiceMode, HTMLButtonElement>();
  private readonly radioBots: HTMLInputElement;
  private readonly hold: HTMLInputElement;
  private readonly xportBtns = new Map<TransportPref, HTMLButtonElement>();
  /** the 通信方式 row (null without onTransport) and its note (setTransportNote) */
  private xportRow: HTMLElement | null = null;
  private xportNote: HTMLElement | null = null;
  private readonly keysEl: HTMLElement;
  private readonly touchEl: HTMLElement;
  /** 操作: マウス感度 / タッチ感度 sliders and 上下反転 */
  private readonly mouseSens: Slider;
  private readonly touchSens: Slider;
  private readonly invertY: HTMLInputElement;
  private readonly foot: HTMLElement;
  /** 「戦場を離れる」 (a battle room's war only: setLeave) */
  private leaveBtn: HTMLButtonElement | null = null;
  /** the leave confirm is open */
  private asking = false;

  constructor(parent: HTMLElement, gearParent: HTMLElement, private readonly ev: SettingsEvents = {}) {
    this.root = el('div', 'k-modal settings', parent);
    const box = el('div', 'k-panel set-box', this.root);
    const head = el('div', 'k-title set-head', box);
    el('span', 'set-title', head, '設定');
    closeX(head, () => this.toggle(false));
    const body = el('div', 'k-body set-body', box);

    const snd = el('section', 'set-sec set-sound', body);
    el('h3', '', snd, '音と画面');
    this.master = this.slider(snd, '全体', (v) => this.mix?.setMasterVolume(v));
    this.music = this.slider(snd, '音楽', (v) => this.ev.onMusicVolume?.(v));
    this.vol = this.slider(snd, '効果音', (v) => this.ev.onVolume?.(v));
    this.amb = this.slider(snd, '環境音', (v) => this.mix?.setAmbVolume(v));
    this.voiceVol = this.slider(snd, 'ボイス音量', (v) => this.ev.onVoiceVolume?.(v));
    this.voiceVol.row.classList.add('set-voice-vol');
    const vr = el('div', 'set-row set-voice', snd);
    el('span', 'set-k', vr, 'ボイス');
    const seg = el('div', 'set-seg', vr);
    const vb = (id: 'm1' | 'f1', label: string) => {
      const b = kitButton(seg, label, 'ghost');
      b.onclick = () => {
        this.setVoice(id);
        this.ev.onVoice?.(id);
      };
      return b;
    };
    this.voiceBtns = { m1: vb('m1', '男声'), f1: vb('f1', '女声') };
    // the radio in a busy war: which lines speak, and whether the bots' lines show
    const rr = el('div', 'set-row set-voice set-radio-voices', snd);
    el('span', 'set-k', rr, '無線の声');
    const rseg = el('div', 'set-seg', rr);
    for (const m of RADIO_VOICE_MODES) {
      const b = kitButton(rseg, m.label, 'ghost');
      b.onclick = () => {
        this.setRadio({ voices: m.id });
        this.ev.onRadioVoices?.(m.id);
      };
      this.radioBtns.set(m.id, b);
    }
    const rb = el('label', 'set-check set-radio-bots', snd);
    this.radioBots = el('input', '', rb);
    this.radioBots.type = 'checkbox';
    this.radioBots.addEventListener('change', () => this.ev.onRadioBots?.(this.radioBots.checked));
    this.radioBots.addEventListener('keydown', (e) => e.preventDefault());
    el('span', '', rb, 'BOTの無線を表示');
    this.shake = this.slider(snd, '揺れ', (v) => this.ev.onShake?.(v));
    const hl = el('label', 'set-check', snd);
    this.hold = el('input', '', hl);
    this.hold.type = 'checkbox';
    this.hold.addEventListener('change', () => this.ev.onHoldRepeat?.(this.hold.checked));
    this.hold.addEventListener('keydown', (e) => e.preventDefault());
    el('span', '', hl, '押しっぱなしで連続攻撃');
    // how the wars are reached: 自動 = WebTransport (UDP) first, the WebSocket when it fails; or one of them only
    if (this.ev.onTransport) {
      const xr = (this.xportRow = el('div', 'set-row set-voice set-xport', snd));
      el('span', 'set-k', xr, '通信方式');
      const xseg = el('div', 'set-seg', xr);
      for (const [id, label, tip] of [
        ['auto', '自動', 'WebTransport（UDP）を先に試し、つながらなければ WebSocket'],
        ['ws', 'WebSocket', 'いつも WebSocket（UDP が通らない回線向け）'],
        ['wt', 'WebTransport', 'いつも WebTransport（つながらなければ失敗します）'],
      ] as const) {
        const b = kitButton(xseg, label, 'ghost');
        kitTip(b, tip);
        b.onclick = () => {
          this.setTransport(id);
          this.ev.onTransport?.(id);
        };
        this.xportBtns.set(id, b);
      }
    }

    const ops = el('section', 'set-sec set-keys', body);
    el('h3', '', ops, '操作');
    // camera look: the sliders run SENS_MIN..SENS_MAX in 0.1 steps (the stored value is the multiplier)
    const sens = (label: string, cls: string, key: 'mouse' | 'touch'): Slider => {
      const sl = this.slider(ops, label, () => {
        const v = setLookPrefs({ [key]: Number(sl.input.value) / 100 })[key];
        sl.num.textContent = sensText(v);
      });
      sl.input.min = String(SENS_MIN * 100);
      sl.input.max = String(SENS_MAX * 100);
      sl.input.step = '10';
      sl.row.classList.add('set-sens', cls);
      return sl;
    };
    this.mouseSens = sens('マウス感度', 'set-sens-mouse', 'mouse');
    this.touchSens = sens('タッチ感度', 'set-sens-touch', 'touch');
    // タッチ感度 shows on a touch screen only, as the touch controls ([data-input='touch'], kit.css)
    const il = el('label', 'set-check set-invert', ops);
    this.invertY = el('input', '', il);
    this.invertY.type = 'checkbox';
    this.invertY.addEventListener('change', () => setLookPrefs({ invertY: this.invertY.checked }));
    this.invertY.addEventListener('keydown', (e) => e.preventDefault());
    el('span', '', il, '上下反転');
    this.showLook();
    this.keysEl = el('div', 'set-table', ops);
    this.touchEl = el('div', 'set-touch', ops);

    const foot = (this.foot = el('div', 'set-foot', body));
    const close = kitButton(foot, '閉じる（H・Esc）', 'ghost');
    close.classList.add('set-close');
    close.onclick = () => this.toggle(false);

    // a focused slider or box: the game's key handler skips keys typed into an input, so Esc / H close from here
    this.root.addEventListener('keydown', (e) => {
      const k = (e as KeyboardEvent).code;
      if ((k === 'Escape' || k === 'KeyH') && (e.target as HTMLElement | null)?.tagName === 'INPUT') {
        e.preventDefault();
        this.toggle(false);
      }
    });
    this.gear = el('button', 'k-btn k-ghost set-gear', gearParent);
    this.gear.type = 'button';
    kitTip(this.gear, '設定（H・Esc）', true);
    el('span', 'k-lbl', this.gear, '⚙ 設定');
    this.gear.onclick = () => this.toggle();
  }

  private slider(parent: HTMLElement, label: string, on: (v: number) => void): Slider {
    const row = el('label', 'set-row', parent);
    el('span', 'set-k', row, label);
    const input = el('input', '', row);
    input.type = 'range';
    input.min = '0';
    input.max = '100';
    input.addEventListener('input', () => on(Number(input.value) / 100));
    // keys pressed on the slider must not reach the game (and arrows must not move it)
    input.addEventListener('keydown', (e) => e.preventDefault());
    const num = el('span', 'set-n', row);
    return { input, num, row };
  }

  /** shows the remembered マウス感度 / タッチ感度 / 上下反転 */
  private showLook(): void {
    const lp = lookPrefs();
    for (const [sl, v] of [[this.mouseSens, lp.mouse], [this.touchSens, lp.touch]] as const) {
      sl.input.value = String(Math.round(v * 100));
      sl.num.textContent = sensText(v);
    }
    this.invertY.checked = lp.invertY;
  }

  toggle(open = !this.open): void {
    if (open === this.open) return;
    this.open = open;
    if (open) this.showLook(); // another panel (lobby / war) may have changed them
    this.root.classList.toggle('on', open);
    this.ev.onToggle?.(open);
  }

  /**
   * 「戦場を離れる」 at the foot's left (a battle room's war; null takes it away): asks first with the game's own
   * confirm (never the browser's), then closes the screen and calls onLeave. Leaving gives the seat to a bot for good.
   */
  setLeave(onLeave: (() => void) | null): void {
    this.leaveBtn?.remove();
    this.leaveBtn = null;
    if (!onLeave) return;
    const b = kitButton(this.foot, '戦場を離れる', 'ghost');
    b.classList.add('k-danger');
    b.classList.add('set-leave');
    kitTip(b, 'この戦いから抜けて部屋に戻ります。あなたの席はBOTが引き継ぎます');
    this.foot.prepend(b);
    this.leaveBtn = b;
    b.onclick = async () => {
      if (this.asking) return;
      this.asking = true;
      try {
        const yes = await kitConfirm(this.root.ownerDocument.body, {
          title: '戦場を離れる',
          text: 'この戦いから抜けて部屋に戻ります。あなたの席はBOTが引き継ぎ、この戦いには戻れません。',
          ok: '離れる',
          cancel: '続ける',
          danger: true,
        });
        if (!yes || this.leaveBtn !== b) return;
      } finally {
        this.asking = false;
      }
      this.toggle(false);
      onLeave();
    };
  }

  /** the key table: [key, what it does] rows, laid out in two columns */
  setKeys(rows: readonly [string, string][]): void {
    this.keysEl.replaceChildren();
    for (const [k, t] of rows) {
      const r = el('div', 'set-key', this.keysEl);
      el('span', 'k-key', r, k);
      el('span', 'set-what', r, t);
    }
  }

  /** the touch controls (shown instead of the key table on a touch screen) */
  setTouch(lines: readonly [string, string][]): void {
    this.touchEl.replaceChildren();
    for (const [, t] of lines) el('div', 'set-line', this.touchEl, t.trim());
  }

  setVolume(v: number, muted: boolean): void {
    this.vol.input.value = String(Math.round(v * 100));
    this.vol.num.textContent = levelText(v, { muted });
  }

  setMusicVolume(v: number, muted: boolean): void {
    this.music.input.value = String(Math.round(v * 100));
    this.music.num.textContent = levelText(v, { muted, zero: 'オフ' });
  }

  setShake(v: number): void {
    this.shake.input.value = String(Math.round(v * 100));
    this.shake.num.textContent = levelText(v, { zero: 'なし' });
  }

  setVoiceVolume(v: number, muted: boolean): void {
    this.voiceVol.input.value = String(Math.round(v * 100));
    this.voiceVol.num.textContent = levelText(v, { muted, zero: 'オフ' });
  }

  /** wires 全体 and 環境音 straight to the audio manager (they follow its changes) */
  bindMix(mix: Mix): void {
    this.mixOff?.();
    this.mix = mix;
    const show = () => {
      this.master.input.value = String(Math.round(mix.masterVolume * 100));
      this.master.num.textContent = levelText(mix.masterVolume, { muted: mix.muted, zero: 'オフ' });
      this.amb.input.value = String(Math.round(mix.ambVolume * 100));
      this.amb.num.textContent = levelText(mix.ambVolume, { muted: mix.muted, zero: 'オフ' });
    };
    mix.listeners.add(show);
    this.mixOff = () => mix.listeners.delete(show);
    show();
  }

  /** shows the chosen radio voice */
  setVoice(v: 'm1' | 'f1'): void {
    for (const [id, b] of Object.entries(this.voiceBtns)) {
      b.classList.toggle('on', id === v);
      b.setAttribute('aria-pressed', String(id === v));
    }
  }

  /** shows the radio's 無線の声 / BOTの無線を表示 */
  setRadio(p: { voices?: RadioVoiceMode; bots?: boolean }): void {
    if (p.voices) {
      for (const [id, b] of this.radioBtns) {
        b.classList.toggle('on', id === p.voices);
        b.setAttribute('aria-pressed', String(id === p.voices));
      }
    }
    if (p.bots !== undefined) this.radioBots.checked = p.bots;
  }

  /** shows the 通信方式 choice */
  setTransport(v: TransportPref): void {
    for (const [id, b] of this.xportBtns) {
      b.classList.toggle('on', id === v);
      b.setAttribute('aria-pressed', String(id === v));
    }
  }

  /** a small note under the 通信方式 row (in a war: 「次の接続から有効」, the session it runs on stays) */
  setTransportNote(text: string): void {
    if (!this.xportRow) return;
    if (!this.xportNote) {
      this.xportNote = el('div', 'set-xport-note', undefined, text);
      this.xportRow.after(this.xportNote);
    }
    this.xportNote.textContent = text;
  }

  setHoldRepeat(on: boolean): void {
    this.hold.checked = on;
  }

  dispose(): void {
    this.mixOff?.();
    this.root.remove();
    this.gear.remove();
  }
}
