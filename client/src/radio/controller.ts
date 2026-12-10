// The team radio in a match (and over the 出撃準備 screen before it): Tab held opens the wheel (mouse movement picks a slice, even under pointer lock;
// release sends, release in the centre or Esc cancels; a click sends too), the touch 無線 button opens the same
// wheel for taps. A line goes to the server ({t:'radio', line, voice}); the server relays it to our team only
// (radio.go), and every relayed line — our own included — makes a minimap ping, and a cut-in, a world marker over
// the sender (not over ourselves) and a voice in the sender's voice as the calm rules allow (radio.ts; a 50 対 50
// must stay readable): the same line within DUP_MS merges into one card (「助けて ×3」) and one voice; one voice at a
// time (VoiceGate), only for the lines that matter under 設定 「無線の声」; bots' lines compact and short-lived (or
// only the ping when 「BOTの無線を表示」 is off or the stack is full); at most MARK_SHOW markers. The client predicts
// the server's rate limit: a refused line says 「少し待ってください」 and is not sent.
import { kitTip } from '../ui/tip';
import { browserStore } from '../audio';
import {
  CutInStack, type LineFrom, type MarkCand, MARK_BOT_MS, MARK_MS, RADIO_KEY, RADIO_LINES, RADIO_WAIT_TEXT, RadioLimiter, type RadioPrefs, VoiceGate,
  type VoiceId, lineVoice, linePriority, loadRadioPrefs, myVoice, pickMarks, radioLine, voiceUrl, voiceWanted, wheelMove, wheelSlice,
} from './radio';
import { CutInView, type MarkPlace, type MarkView, RadioMarkers, RadioWheel, type Sender } from './view';
import type { RadioVoice } from './voice';
import { el } from '../ui/kit';
import { PLATE_CLEAR_PX } from '../hud/callouts';

type V3 = [number, number, number];

/** what the controller needs of the scene */
export interface RadioHost {
  myId(): number;
  send(line: string, voice: VoiceId): void;
  toast(text: string): void;
  sender(id: number): Sender;
  /** my squad (none yet: an optional hook for when squads exist) */
  squad?(id: number): boolean;
  /** the drawn position of a player (null: not drawn) */
  posOf(id: number): V3 | null;
  groundY(x: number, z: number): number;
  self(): V3;
  /** a world point's projection (NDC x, y; behind the camera) */
  ndc(x: number, y: number, z: number): { x: number; y: number; behind: boolean };
  /** the screen in CSS px */
  view(): [number, number];
}

/** the part of Input the wheel takes over while open: mouse movement and the left click */
export interface WheelInput {
  capture: { move(dx: number, dy: number): void; click(): void } | null;
}

/** a radio ping on the minimap (MiniView.pings) */
export interface RadioPing { x: number; z: number; ageMs: number; lifeMs: number }

interface Mark { key: number; from: number; line: string; x: number; z: number; at: number; follow: boolean; human: boolean; squad: boolean; ttl: number }

/** a marker that may show this frame (pickMarks), with its mark and point */
type Cand = MarkCand & { m: Mark; pt: { p: V3; on: boolean } };

/** movement this soon after the wheel opens is ignored (ms) */
const WHEEL_SETTLE_MS = 40;
/** at most this many world markers kept (one per sender; the oldest goes); pickMarks shows MARK_SHOW of them */
const MARKS_MAX = 16;

export class RadioController {
  readonly wheel: RadioWheel;
  private readonly cuts: CutInView;
  private readonly markers: RadioMarkers;
  private readonly stack = new CutInStack();
  private readonly gate = new VoiceGate();
  /** 設定 「無線の声」 and 「BOTの無線を表示」 */
  prefs: RadioPrefs = loadRadioPrefs(browserStore);
  private readonly limiter = new RadioLimiter();
  private readonly btn: HTMLButtonElement;
  private marks: Mark[] = [];
  private seq = 0;
  private ptr = { x: 0, y: 0 };
  private openedAt = 0;
  private sel = -1;
  private touch = false;
  private readonly offBlur: () => void;

  constructor(parent: HTMLElement, teamColour: string, private readonly host: RadioHost, private readonly input: WheelInput, private readonly voice: RadioVoice | null) {
    this.cuts = new CutInView(parent, teamColour);
    this.markers = new RadioMarkers(parent, teamColour);
    // outside the slices: a tap cancels; a click with the held key (a free cursor over the 出撃準備 screen) sends as release
    this.wheel = new RadioWheel(parent, (i) => this.pick(i), () => (this.touch ? this.close() : this.release()));
    // the touch screen's 無線 button (hidden on a PC, where Tab opens the wheel)
    this.btn = el('button', 'k-btn rd-btn', parent);
    this.btn.type = 'button';
    kitTip(this.btn, `無線（${RADIO_KEY.label} 長押し）`, true);
    this.btn.appendChild(document.createTextNode('無線'));
    this.btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.toggleTouch();
    });
    const blur = () => this.close();
    window.addEventListener('blur', blur);
    this.offBlur = () => window.removeEventListener('blur', blur);
  }

  get open(): boolean {
    return this.wheel.open;
  }

  /** opens the wheel: touch = taps pick (no hold), else the held key and mouse movement */
  show(touch = false): void {
    this.touch = touch;
    this.ptr = { x: 0, y: 0 };
    this.sel = -1;
    this.openedAt = performance.now();
    this.wheel.show(touch);
    this.input.capture = touch ? null : { move: (dx, dy) => this.move(dx, dy), click: () => this.release() };
  }

  /** a 無線 button (the HUD's, the 出撃準備 screen's): opens the wheel for taps, or closes it */
  toggleTouch(): void {
    if (this.wheel.open) this.close();
    else this.show(true);
  }

  close(): void {
    if (!this.wheel.open) return;
    this.wheel.hide();
    this.input.capture = null;
    this.sel = -1;
  }

  private move(dx: number, dy: number): void {
    // a mouse flick queued before the key went down is not a choice
    if (performance.now() - this.openedAt < WHEEL_SETTLE_MS) return;
    wheelMove(this.ptr, dx, dy);
    this.sel = wheelSlice(this.ptr.x, this.ptr.y, RADIO_LINES.length);
    this.wheel.select(this.sel, this.ptr.x * 0.35, this.ptr.y * 0.35);
  }

  /** the held key came up (or a click): sends the picked slice, or cancels in the centre */
  release(): void {
    if (!this.wheel.open || this.touch) return;
    const i = this.sel;
    this.close();
    if (i >= 0) this.say(RADIO_LINES[i].id);
  }

  private pick(i: number): void {
    this.close();
    const l = RADIO_LINES[i];
    if (l) this.say(l.id);
  }

  /** the voice I speak in: the 設定 choice, else one from my id */
  myVoice(): VoiceId {
    return myVoice(browserStore, this.host.myId());
  }

  /** sends a line (unless the limit says wait) */
  say(line: string, now = performance.now()): boolean {
    if (!radioLine(line)) return false;
    if (!this.limiter.take(now)) {
      this.host.toast(RADIO_WAIT_TEXT);
      return false;
    }
    this.host.send(line, this.myVoice());
    return true;
  }

  /** a relayed radio line (from our team; the server never sends the enemy's) */
  onMsg(m: { [k: string]: unknown }, now = performance.now()): void {
    const from = Number(m.from), line = String(m.line ?? '');
    const l = radioLine(line);
    if (!l || !Number.isFinite(from)) return;
    const x = Number(m.x) || 0, z = Number(m.z) || 0;
    const me = from === this.host.myId();
    const self = this.host.self();
    const who: LineFrom = {
      human: me || !this.host.sender(from).bot,
      squad: me || !!this.host.squad?.(from),
      distM: me ? 0 : Math.hypot(x - self[0], z - self[2]),
    };
    // the marker (and so the minimap ping) always; a bot's lives shorter and shows only with 「BOTの無線を表示」
    this.marks = this.marks.filter((k) => k.from !== from);
    this.marks.push({ key: ++this.seq, from, line, x, z, at: now, follow: l.follow, human: who.human, squad: who.squad, ttl: who.human ? MARK_MS : MARK_BOT_MS });
    if (this.marks.length > MARKS_MAX) this.marks.shift();
    const shown = who.human || this.prefs.bots;
    if (shown) {
      const r = this.stack.push(from, line, now, who.human);
      if (r.added || r.dropped.length) this.renderCuts();
    }
    if (!shown || !voiceWanted(who, this.prefs.voices)) return;
    const go = this.gate.offer(line, linePriority(who), now);
    if (!go || !this.voice) return;
    if (go === 'replace') this.voice.stop();
    void this.voice.play(voiceUrl(lineVoice(from, m.voice), line)).then((ms) => this.gate.length(now, ms));
  }

  /** 設定 changed 「無線の声」 or 「BOTの無線を表示」 */
  setPrefs(p: RadioPrefs): void {
    this.prefs = p;
    if (p.voices === 'off') this.voice?.stop();
  }

  private renderCuts(): void {
    const me = this.host.myId();
    this.cuts.render(this.stack.list, (id) => this.host.sender(id), (id) => id === me);
  }

  /** where a marker is now: the sender (help, heal) while drawn (on: over its body), else where the line was sent */
  private markPoint(k: Mark): { p: V3; on: boolean } {
    if (k.follow) {
      const p = this.host.posOf(k.from);
      if (p) return { p: [p[0], p[1] + 2.2, p[2]], on: true };
    }
    return { p: [k.x, this.host.groundY(k.x, k.z) + 2.4, k.z], on: false };
  }

  /** per frame: expiries, the markers */
  frame(now = performance.now()): void {
    if (this.stack.expire(now).length) this.renderCuts();
    this.marks = this.marks.filter((k) => now - k.at < k.ttl);
    const me = this.host.myId();
    const self = this.host.self();
    const cands: Cand[] = [];
    for (const k of this.marks) {
      if (k.from === me || (!k.human && !this.prefs.bots)) continue;
      const pt = this.markPoint(k);
      cands.push({ key: k.key, line: k.line, x: pt.p[0], z: pt.p[2], at: k.at, distM: Math.hypot(pt.p[0] - self[0], pt.p[2] - self[2]), squad: k.squad, human: k.human, m: k, pt });
    }
    const views: (MarkView & { c: Cand })[] = pickMarks(cands, now).map((c) => {
      const name = this.host.sender(c.m.from).name;
      return { key: c.key, line: c.line, name: c.count > 1 ? `${name} ×${c.count}` : name, mine: false, bot: !c.human, c };
    });
    const [w, h] = this.host.view();
    this.markers.frame(views, (v): MarkPlace => {
      const { m: k, pt } = (v as MarkView & { c: Cand }).c;
      const n = this.host.ndc(pt.p[0], pt.p[1], pt.p[2]);
      const age = now - k.at;
      // a gentle fade in (300 ms) and out (the last 1.5 s; a bot's last second)
      const out = (k.ttl - age) / (k.human ? 1500 : 1000);
      return { ...n, dist: Math.hypot(pt.p[0] - self[0], pt.p[2] - self[2]), alpha: Math.min(1, age / 300, Math.max(0, out)), lift: pt.on ? PLATE_CLEAR_PX + 18 : 0 };
    }, w, h);
  }

  /** the minimap's pings (every line, our own and the bots' too) */
  pings(now = performance.now()): RadioPing[] {
    return this.marks.map((k) => {
      const { p } = this.markPoint(k);
      return { x: p[0], z: p[2], ageMs: now - k.at, lifeMs: k.ttl };
    });
  }

  /** the cut-ins shown (tests, debug) */
  cutIns(): readonly { from: number; line: string }[] {
    return this.stack.list;
  }

  dispose(): void {
    this.close();
    this.offBlur();
    this.wheel.dispose();
    this.cuts.dispose();
    this.markers.dispose();
    this.btn.remove();
  }
}
