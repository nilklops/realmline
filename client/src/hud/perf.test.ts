import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FakeDoc, type FakeEl } from '../fakedom';
import { FrameWindow, PERF_KEY, PERF_TOP_PX, PERF_WINDOW_MS, PerfOverlay, PingMeter, perfWanted, savePerf } from './perf';

describe('FrameWindow: fps and frame ms p50/p95 over the last 5 s', () => {
  it('a fixed sample: 0.5..50 ms frames give p50 25, p95 47.5 (nearest rank), fps 100 / 2.525 s', () => {
    expect(PERF_WINDOW_MS).toBe(5000);
    const w = new FrameWindow();
    let t = 0;
    w.frame(t); // the first frame only starts the clock
    // shuffled order on purpose
    const ms = Array.from({ length: 100 }, (_, i) => (((i * 37) % 100) + 1) / 2);
    for (const d of ms) w.frame((t += d));
    const s = w.stats();
    expect(s.n).toBe(100);
    expect(s.p50).toBe(25);
    expect(s.p95).toBe(47.5);
    expect(s.fps).toBeCloseTo(100 / 2.525, 6);
  });

  it('steady 16.7 ms frames: fps ~60, p50 = p95 = 16.7', () => {
    const w = new FrameWindow();
    for (let i = 0; i <= 600; i++) w.frame(i * 16.7);
    const s = w.stats();
    expect(s.fps).toBeCloseTo(1000 / 16.7, 1);
    expect(s.p50).toBeCloseTo(16.7, 6);
    expect(s.p95).toBeCloseTo(16.7, 6);
  });

  it('only the last 5 s count: old slow frames fall out', () => {
    const w = new FrameWindow();
    let t = 0;
    w.frame(t);
    for (let i = 0; i < 20; i++) w.frame((t += 100)); // 2 s of 10 fps
    for (let i = 0; i < 400; i++) w.frame((t += 12.5)); // then 5 s of 80 fps
    const s = w.stats();
    expect(s.p95).toBeCloseTo(12.5, 6);
    expect(s.fps).toBeCloseTo(80, 6);
    expect(s.n).toBe(400);
  });

  it('a mixed fixed sample: 90 frames of 10 ms and 10 of 50 ms → p50 10, p95 50, fps 100 / 1.4 s', () => {
    const w = new FrameWindow();
    let t = 1000;
    w.frame(t);
    for (let i = 0; i < 100; i++) w.frame((t += i % 10 === 9 ? 50 : 10));
    const s = w.stats();
    expect(s.p50).toBe(10);
    expect(s.p95).toBe(50);
    expect(s.fps).toBeCloseTo(100 / 1.4, 6);
  });

  it('empty: all zero', () => {
    expect(new FrameWindow().stats()).toEqual({ n: 0, fps: 0, p50: 0, p95: 0 });
  });
});

describe('PingMeter: input sent → acknowledged', () => {
  it('measures the time from an input to the first snapshot acknowledging it; median of the recent ones', () => {
    const p = new PingMeter();
    expect(p.ms()).toBeNull();
    p.sent(1, 1000);
    p.sent(2, 1016);
    p.sent(3, 1033);
    p.acked(1, 1040); // 40
    p.acked(1, 1050); // the same ack again: no new sample
    p.acked(3, 1093); // 60 (seq 2 skipped: not measured)
    p.sent(4, 1100);
    p.acked(4, 1150); // 50
    expect(p.ms()).toBe(50);
  });
  it('reset: a new session numbers its inputs from the start again', () => {
    const p = new PingMeter();
    p.sent(500, 0);
    p.acked(500, 30);
    p.reset();
    expect(p.ms()).toBeNull();
    p.sent(1, 100);
    p.acked(1, 120);
    expect(p.ms()).toBe(20);
  });
  it('without a reset, a session restarting at seq 1 is never measured (why reconnects must reset)', () => {
    const p = new PingMeter();
    p.sent(500, 0);
    p.acked(500, 30);
    p.sent(1, 100);
    p.acked(1, 120); // 1 <= last ack 500: dropped, the old 30 ms stays
    expect(p.ms()).toBe(30);
  });
  it('every place that starts a new Reconciler (seq from 1) also resets the ping meter', () => {
    const body = (file: string, head: RegExp): string => {
      const s = readFileSync(new URL(file, import.meta.url), 'utf8');
      const i = s.search(head);
      expect(i).toBeGreaterThan(-1);
      const j = s.indexOf('\n  }\n', i);
      return s.slice(i, j);
    };
    for (const [file, head] of [['../scene.ts', /\n  rebind\(w: Welcome\): void \{/]] as const) {
      const b = body(file, head);
      expect(b, file).toMatch(/this\.rec = new Reconciler\(/);
      expect(b, file).toMatch(/this\.ping\.reset\(\);/);
    }
  });
  it('an ack for an input it never saw is ignored', () => {
    const p = new PingMeter();
    p.acked(9, 100);
    expect(p.ms()).toBeNull();
  });
});

describe('perf setting (localStorage ryoiki.perf)', () => {
  const store = (v: string | null) => (k: string) => (k === PERF_KEY ? v : null);
  it('?perf or the stored setting turns it on', () => {
    expect(perfWanted('?perf', store(null))).toBe(true);
    expect(perfWanted('?debug&perf&webgl', store(null))).toBe(true);
    expect(perfWanted('', store('1'))).toBe(true);
    expect(perfWanted('', store(null))).toBe(false);
    expect(perfWanted('?perfx', store(null))).toBe(false);
    expect(perfWanted('', () => { throw new Error('blocked'); })).toBe(false);
  });
  it('savePerf stores 1 / 0', () => {
    const w: Record<string, string> = {};
    savePerf(true, (k, v) => void (w[k] = v));
    expect(w[PERF_KEY]).toBe('1');
    savePerf(false, (k, v) => void (w[k] = v));
    expect(w[PERF_KEY]).toBe('0');
  });
});

describe('PerfOverlay', () => {
  const make = () => {
    const doc = new FakeDoc();
    const parent = doc.createElement('div');
    const ping = new PingMeter();
    let transport: 'WT' | 'WS' = 'WT';
    const o = new PerfOverlay(parent as unknown as HTMLElement, { ping, transport: () => transport });
    return { parent, o, ping, setT: (t: 'WT' | 'WS') => (transport = t) };
  };

  it('hidden until shown; shows fps, p50/p95, ping and the transport', () => {
    const { parent, o, ping } = make();
    const root = parent.children[0] as FakeEl;
    expect(root.classList.contains('perf-ov')).toBe(true);
    expect(root.classList.contains('on')).toBe(false);
    o.toggle(true);
    expect(o.on).toBe(true);
    ping.sent(1, 0);
    ping.acked(1, 42);
    for (let i = 0; i <= 120; i++) o.frame(i * 20);
    expect(root.classList.contains('on')).toBe(true);
    expect(root.textContent).toBe('50 fps　20.0 / 20.0 ms　ping 42 ms　WT');
  });

  it('writes the text at most twice a second, and only while on', () => {
    const { parent, o, setT } = make();
    const root = parent.children[0] as FakeEl;
    for (let i = 0; i <= 10; i++) o.frame(i * 20);
    expect(root.textContent).toBe(''); // off: frames are still counted, nothing written
    o.toggle(true);
    o.frame(220);
    const first = root.textContent;
    expect(first).toMatch(/ping —　WT$/);
    setT('WS');
    o.frame(240);
    expect(root.textContent).toBe(first);
    o.frame(800);
    expect(root.textContent).toMatch(/WS$/);
  });

  it('stays under the top-left HUD (the war econ line) when given one; else keeps its CSS place under ≡', () => {
    const doc = new FakeDoc();
    const parent = doc.createElement('div');
    let under: number | null = 71.2; // bottom of the top-left region, in the parent's px
    const o = new PerfOverlay(parent as unknown as HTMLElement, { ping: new PingMeter(), transport: () => 'WT', under: () => under });
    const root = parent.children[0] as FakeEl;
    o.frame(0);
    expect(root.style.top ?? '').toBe(''); // off: no layout read
    o.toggle(true);
    o.frame(10);
    expect(root.style.top).toBe('76px'); // ceil(71.2) + 4
    under = 30; // a short region: never above the ≡ button's clearance
    o.frame(600);
    expect(root.style.top).toBe(`${PERF_TOP_PX}px`);
    under = null; // region hidden: back to the CSS place
    o.frame(1200);
    expect(root.style.top).toBe('');
    const plain = new PerfOverlay(parent as unknown as HTMLElement, { ping: new PingMeter(), transport: () => 'WT' });
    plain.toggle(true);
    plain.frame(0);
    expect((parent.children[1] as FakeEl).style.top ?? '').toBe(''); // the town: CSS only
  });

  it('toggle() flips; dispose removes it', () => {
    const { parent, o } = make();
    o.toggle();
    expect(o.on).toBe(true);
    o.toggle();
    expect(o.on).toBe(false);
    o.dispose();
    expect(parent.children.length).toBe(0);
  });
});
