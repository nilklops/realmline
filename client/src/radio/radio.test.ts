import { describe, expect, it } from 'vitest';
import {
  CUTIN_BOT_MS, CUTIN_MAX, CUTIN_MS, CutInStack, DUP_MS, RADIO, RADIO_KEY, RADIO_LINES, RadioLimiter, VOICE_EST_MS, VOICE_NEAR_M, VoiceGate,
  WHEEL_CLAMP_PX, WHEEL_DEAD_PX, lineVoice, linePriority, loadRadioPrefs, myVoice, pickMarks, radioLine, saveRadioPrefs, voiceOfId, voiceUrl,
  voiceWanted, wheelMove, wheelSlice,
} from './radio';
import { VoiceSlots } from './voice';
import { keyRows } from '../hud/keys';
import type { FakeDoc } from '../fakedom';

describe('radio data (data/radio.json)', () => {
  it('has the twelve lines with their texts, ids the server checks', () => {
    expect(RADIO_LINES.map((l) => l.id).sort()).toEqual(['attack', 'barrage', 'defend', 'enemy', 'gather', 'heal', 'help', 'nice', 'ok', 'retreat', 'sorry', 'thanks']);
    expect(radioLine('gather')?.text).toBe('こっちに来て！');
    expect(radioLine('help')?.text).toBe('助けて！');
    expect(radioLine('barrage')?.text).toBe('砲撃が来る、散れ！');
    // help and heal follow the sender; gather / defend / attack / enemy stay where they were sent
    expect(RADIO_LINES.filter((l) => l.follow).map((l) => l.id).sort()).toEqual(['heal', 'help']);
    expect(RADIO.voices.map((v) => v.id)).toEqual(['m1', 'f1']);
  });

  it('the key is in the settings key table and not a war key', () => {
    expect(RADIO_KEY.code).toBe('Tab');
    expect(keyRows().map((r) => r[0])).toContain('Tab');
  });
});

describe('wheel angle → slice', () => {
  const n = 12;
  it('slice 0 at the top, then clockwise; the centre picks nothing', () => {
    expect(wheelSlice(0, -100, n)).toBe(0); // up
    expect(wheelSlice(100, 0, n)).toBe(3); // right
    expect(wheelSlice(0, 100, n)).toBe(6); // down
    expect(wheelSlice(-100, 0, n)).toBe(9); // left
    expect(wheelSlice(0, 0, n)).toBe(-1);
    expect(wheelSlice(WHEEL_DEAD_PX - 1, 0, n)).toBe(-1);
    expect(wheelSlice(WHEEL_DEAD_PX + 1, 0, n)).toBe(3);
  });

  it('each slice spans ±15° around its centre (12 slices)', () => {
    const at = (deg: number) => wheelSlice(Math.sin((deg * Math.PI) / 180) * 100, -Math.cos((deg * Math.PI) / 180) * 100, n);
    expect(at(14)).toBe(0);
    expect(at(16)).toBe(1);
    expect(at(-14)).toBe(0);
    expect(at(-16)).toBe(11);
    expect(at(345 + 1)).toBe(0);
    for (let i = 0; i < n; i++) expect(at(i * 30)).toBe(i);
  });

  it('the pointer offset is held within the clamp radius (a turn back is quick)', () => {
    const p = { x: 0, y: 0 };
    wheelMove(p, 1000, 0);
    expect(p).toEqual({ x: WHEEL_CLAMP_PX, y: 0 });
    wheelMove(p, -WHEEL_CLAMP_PX * 2, 0);
    expect(wheelSlice(p.x, p.y, n)).toBe(9);
  });
});

describe('the rate limit (the server radioAllow)', () => {
  it('min gap and the per-window cap', () => {
    const l = new RadioLimiter({ min_gap_ms: 1500, window_ms: 10000, window_max: 4 });
    const got = [0, 1000, 1500, 3000, 4500, 6000, 9999, 10000, 11500].map((t) => l.take(t));
    expect(got).toEqual([true, false, true, true, true, false, false, true, true]);
  });

  it('uses radio.json numbers', () => {
    const l = new RadioLimiter();
    expect(l.take(0)).toBe(true);
    expect(l.take(RADIO.min_gap_ms - 1)).toBe(false);
    expect(l.take(RADIO.min_gap_ms)).toBe(true);
  });
});

describe('the cut-in stack', () => {
  it('newest on top, at most two full cards (humans), each gone after its time', () => {
    const s = new CutInStack();
    expect(CUTIN_MAX).toBe(3);
    s.push(1, 'gather', 0);
    s.push(2, 'help', 100);
    const r = s.push(3, 'ok', 200);
    expect(s.list.map((c) => c.from)).toEqual([3, 2]);
    expect(r.dropped.map((c) => c.from)).toEqual([1]);
    expect(s.expire(100 + CUTIN_MS - 1)).toEqual([]);
    expect(s.expire(100 + CUTIN_MS).map((c) => c.from)).toEqual([2]);
    expect(s.expire(200 + CUTIN_MS).length).toBe(1);
    expect(s.list).toEqual([]);
  });

  it('the same line within its life merges into one card: the newest sender, ×n senders, back on top', () => {
    const s = new CutInStack();
    s.push(1, 'help', 0);
    s.push(2, 'gather', 100);
    const r = s.push(3, 'help', 500);
    expect(r.merged).toBe(true);
    s.push(4, 'help', 900);
    s.push(3, 'help', 1200); // the same sender again is not counted twice
    expect(s.list.length).toBe(2);
    const help = s.list[0];
    expect([help.line, help.from, help.senders]).toEqual(['help', 3, [1, 3, 4]]);
    expect(help.rev).toBe(3);
    // its life runs from the last sender
    expect(s.expire(1200 + CUTIN_MS - 1).map((c) => c.line)).toEqual(['gather']);
    expect(s.list.map((c) => c.line)).toEqual(['help']);
    // gone: the same line later is a new card
    s.expire(1200 + CUTIN_MS);
    expect(s.push(5, 'help', 1200 + CUTIN_MS + 10).merged).toBe(false);
  });

  it("bots' lines are compact, at most two, none when the stack is full; a human saying it makes it full", () => {
    const s = new CutInStack();
    expect(s.push(10, 'help', 0, false).added?.compact).toBe(true);
    expect(s.push(11, 'enemy', 10, false).added?.compact).toBe(true);
    expect(s.push(12, 'retreat', 20, false).added).toBe(null); // two compact already
    s.push(1, 'attack', 30);
    expect(s.list.length).toBe(3);
    expect(s.push(13, 'heal', 40, false).added).toBe(null); // full: only the minimap ping
    // a human's lines push the compact ones out first
    s.push(2, 'gather', 50);
    expect(s.list.map((c) => c.line)).toEqual(['gather', 'attack', 'enemy']);
    s.push(3, 'defend', 60);
    expect(s.list.map((c) => c.line)).toEqual(['defend', 'gather', 'enemy']);
    // a human merging into a bot's card makes it a full card
    const r = s.push(4, 'enemy', 70);
    expect(r.merged && !r.added?.compact).toBe(true);
    // a compact card ends sooner
    const t = new CutInStack();
    t.push(10, 'help', 0, false);
    expect(t.expire(CUTIN_BOT_MS).length).toBe(1);
    expect(CUTIN_BOT_MS).toBeLessThan(CUTIN_MS);
  });

  it('a busy minute: 8 humans and 20 bots, a line each every ~2 s: never more than 3 cards, 2 full', () => {
    const s = new CutInStack();
    const lines = ['help', 'help', 'gather', 'attack', 'ok', 'enemy', 'nice', 'retreat'];
    let peak = 0, peakFull = 0, seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let t = 0; t < 60000; t += 50) {
      s.expire(t);
      for (let id = 1; id <= 28; id++) if (rnd() < 0.025) s.push(id, lines[Math.floor(rnd() * lines.length)], t, id <= 8);
      peak = Math.max(peak, s.list.length);
      peakFull = Math.max(peakFull, s.list.filter((c) => !c.compact).length);
    }
    expect(peak).toBeLessThanOrEqual(3);
    expect(peakFull).toBeLessThanOrEqual(2);
  });
});

describe('calm voices', () => {
  const near = { human: true, squad: false, distM: 20 };
  const far = { human: true, squad: false, distM: VOICE_NEAR_M + 1 };
  const bot = { human: false, squad: false, distM: 5 };
  it('人の味方だけ (default): humans near or my squad; すべて: all; なし: none', () => {
    expect(voiceWanted(near, 'humans')).toBe(true);
    expect(voiceWanted(far, 'humans')).toBe(false);
    expect(voiceWanted({ ...far, squad: true }, 'humans')).toBe(true);
    expect(voiceWanted(bot, 'humans')).toBe(false);
    expect([near, far, bot].every((f) => voiceWanted(f, 'all'))).toBe(true);
    expect([near, far, bot].some((f) => voiceWanted(f, 'off'))).toBe(false);
    expect([linePriority(near), linePriority(far), linePriority(bot)]).toEqual([1, 0, 0]);
  });

  it('one at a time: a new line while one plays is dropped, a line that matters replaces a bot one', () => {
    const g = new VoiceGate();
    expect(g.offer('help', 0, 0)).toBe('play'); // a bot's
    expect(g.offer('enemy', 0, 500)).toBe(null); // another bot's: dropped, not queued
    expect(g.offer('gather', 1, 600)).toBe('replace'); // a near human's replaces it
    expect(g.offer('attack', 1, 900)).toBe(null); // never cuts a line that matters
    expect(g.offer('attack', 1, 600 + VOICE_EST_MS)).toBe('play');
  });

  it('the same line once per DUP_MS, whoever says it; the real length keeps it busy', () => {
    const g = new VoiceGate();
    expect(g.offer('help', 1, 0)).toBe('play');
    expect(g.offer('help', 1, 3000)).toBe(null);
    expect(g.offer('help', 1, DUP_MS - 1)).toBe(null);
    expect(g.offer('help', 1, DUP_MS)).toBe('play');
    g.length(DUP_MS, 2500);
    expect(g.busyUntil).toBe(DUP_MS + 2500);
    expect(g.offer('ok', 1, DUP_MS + 2000)).toBe(null);
    // a stale length (another line started since) changes nothing
    g.length(0, 9000);
    expect(g.busyUntil).toBe(DUP_MS + 2500);
  });

  it('a busy minute: 8 human spammers near and 20 bots, at most ~one voice per line length', () => {
    const g = new VoiceGate();
    let plays = 0, offered = 0, seed = 3;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const lines = ['help', 'help', 'gather', 'attack', 'ok', 'enemy', 'nice', 'retreat'];
    for (let t = 0; t < 60000; t += 50) {
      for (let id = 1; id <= 28; id++) {
        if (rnd() >= 0.025) continue;
        offered++;
        const f = id <= 8 ? near : bot;
        if (!voiceWanted(f, 'humans')) continue;
        if (g.offer(lines[Math.floor(rnd() * lines.length)], linePriority(f), t)) plays++;
      }
    }
    expect(offered).toBeGreaterThan(500);
    expect(plays).toBeLessThanOrEqual(60000 / VOICE_EST_MS + 1);
    expect(plays).toBeGreaterThan(5);
  });

  it('the settings are kept (default 人の味方だけ, bots shown)', () => {
    const kv = new Map<string, string>();
    const store = { get: (k: string) => kv.get(k) ?? null, set: (k: string, v: string) => void kv.set(k, v) };
    expect(loadRadioPrefs(store)).toEqual({ voices: 'humans', bots: true });
    saveRadioPrefs(store, { voices: 'off', bots: false });
    expect(loadRadioPrefs(store)).toEqual({ voices: 'off', bots: false });
    kv.set('rw.radio.voices', 'bogus');
    expect(loadRadioPrefs(store).voices).toBe('humans');
  });
});

describe('world markers', () => {
  const m = (key: number, line: string, x: number, at: number, o: Partial<{ squad: boolean; human: boolean }> = {}) =>
    ({ key, line, x, z: 0, at, distM: Math.abs(x), squad: !!o.squad, human: o.human ?? true });
  it('the same line within 8 m is one marker (the newest, ×n)', () => {
    const got = pickMarks([m(1, 'help', 10, 0), m(2, 'help', 15, 100), m(3, 'help', 30, 200), m(4, 'gather', 12, 300)], 400, 9);
    const help = got.filter((k) => k.line === 'help');
    expect(help.map((k) => [k.key, k.count])).toEqual(expect.arrayContaining([[2, 2], [3, 1]]));
    expect(got.length).toBe(3);
  });

  it('at most three: my squad first, then near and recent', () => {
    const got = pickMarks([m(1, 'a', 5, 0), m(2, 'b', 200, 4900, { squad: true }), m(3, 'c', 40, 5000), m(4, 'd', 10, 5000), m(5, 'e', 100, 5000)], 5000);
    expect(got.map((k) => k.key)).toEqual([2, 4, 3]);
  });
});

describe('voices', () => {
  it('a player without a choice gets a stable voice from the id, about half each', () => {
    expect(voiceOfId(17)).toBe(voiceOfId(17));
    expect(voiceOfId('abc')).toBe(voiceOfId('abc'));
    let f = 0;
    for (let i = 1; i <= 1000; i++) if (voiceOfId(i) === 'f1') f++;
    expect(f).toBeGreaterThan(400);
    expect(f).toBeLessThan(600);
  });

  it('the sender’s voice when sent, else from its id; my default is saved once', () => {
    expect(lineVoice(5, 'f1')).toBe('f1');
    expect(lineVoice(5, 'zz')).toBe(voiceOfId(5));
    expect(lineVoice(5, undefined)).toBe(voiceOfId(5));
    const kv = new Map<string, string>();
    const store = { get: (k: string) => kv.get(k) ?? null, set: (k: string, v: string) => void kv.set(k, v) };
    const v = myVoice(store, 42);
    expect(kv.get('rw.voice')).toBe(v);
    kv.set('rw.voice', v === 'm1' ? 'f1' : 'm1');
    expect(myVoice(store, 42)).not.toBe(v);
    expect(voiceUrl('m1', 'help', '/')).toBe('/audio/voice/m1/help.ogg');
  });

  it('one voice at a time (VOICE_CAP 1); with a cap of two a third cuts the oldest', () => {
    const one = new VoiceSlots();
    const cut: number[] = [];
    one.add({ started: 1, stop: () => cut.push(1) });
    one.add({ started: 2, stop: () => cut.push(2) });
    expect([one.size, cut]).toEqual([1, [1]]);
    one.stopAll();
    expect([one.size, cut]).toEqual([0, [1, 2]]);
    const s = new VoiceSlots(2);
    const stopped: number[] = [];
    const v = (k: number) => ({ started: k, stop: () => stopped.push(k) });
    const a = v(1), b = v(2);
    s.add(a);
    s.add(b);
    expect(stopped).toEqual([]);
    s.add(v(3));
    expect(stopped).toEqual([1]);
    expect(s.size).toBe(2);
    s.remove(b);
    s.add(v(4));
    expect(stopped).toEqual([1]);
  });
});

describe('the wheel view', () => {
  it('the centre says how to send for the input that opened it (タップで送る on touch, the key on a PC)', async () => {
    const { FakeDoc } = await import('../fakedom');
    const { RadioWheel } = await import('./view');
    const g = globalThis as { document?: unknown };
    const was = g.document;
    const doc = new FakeDoc() as FakeDoc & { createElementNS?: (ns: string, t: string) => unknown };
    doc.createElementNS = (_ns, t) => doc.createElement(t);
    g.document = doc;
    try {
      const w = new RadioWheel(doc.body as unknown as HTMLElement, () => {}, () => {});
      const hint = () => (w.root as unknown as { find(c: string): { textContent: string } }).find('rd-hint').textContent;
      w.show(true);
      expect(hint()).toBe('タップで送る');
      w.hide();
      w.show(false);
      expect(hint()).toBe(`向けて ${RADIO_KEY.label} を離す`);
    } finally {
      g.document = was;
    }
  });
});
