import { describe, expect, it, vi } from 'vitest';
import { WT_READY_MS } from './transport';
import { CLOSE_LEFT, CONNECT_TIMEOUT_MS, RECONNECT_GIVE_UP_MS, DEAD_MS, DeadWatch, Reconnector, SERVER_ERROR_TEXT, TokenStore, closeAction, dropWorker, reconnectSchedule, serverErrorAction, watchNetwork } from './reconnect';

/** a fixed retry gap (the first attempt at once), for the older timing tests */
const every = (ms: number) => (n: number) => (n === 0 ? 0 : ms);

class MemStorage {
  m = new Map<string, string>();
  getItem(k: string) { return this.m.get(k) ?? null; }
  setItem(k: string, v: string) { this.m.set(k, v); }
  removeItem(k: string) { this.m.delete(k); }
}

describe('token store', () => {
  it('keeps the newest token (it rotates on every rejoin)', () => {
    const s = new MemStorage();
    const t = new TokenStore(s);
    expect(t.get()).toBeNull();
    t.set('a'.repeat(32));
    t.set('b'.repeat(32));
    expect(t.get()).toBe('b'.repeat(32));
    expect(new TokenStore(s).get()).toBe('b'.repeat(32)); // survives a reload (sessionStorage)
    t.clear();
    expect(t.get()).toBeNull();
  });

  it('ignores a missing or throwing storage', () => {
    const t = new TokenStore(null);
    t.set('x');
    expect(t.get()).toBe('x'); // kept in memory
    const bad = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); }, removeItem: () => {} };
    const u = new TokenStore(bad);
    u.set('y');
    expect(u.get()).toBe('y');
  });
});

describe('reconnector', () => {
  it('retries every retryMs for the 90 s reserve with a countdown, then gives up', () => {
    const r = new Reconnector(90000, every(2000));
    expect(r.active).toBe(false);
    r.start(1000);
    expect(r.active).toBe(true);
    expect(r.due(1000)).toBe(true); // first attempt at once
    r.attemptClosed();
    expect(r.due(1500)).toBe(false); // spaced by retryMs
    expect(r.due(3000)).toBe(true);
    r.attemptClosed();
    expect(r.remainingSec(3000)).toBe(88);
    expect(r.text(3000)).toContain('88');
    let n = 2;
    for (let t = 3001; t < 91000; t += 100)
      if (r.due(t)) {
        n++;
        r.attemptClosed(); // each attempt fails fast (server unreachable)
      }
    expect(n).toBe(45); // attempts at 1000, 3000, ..., 89000
    expect(r.expired(90999)).toBe(false);
    expect(r.expired(91000)).toBe(true);
    expect(r.due(91000)).toBe(false);
    expect(r.text(91000)).toMatch(/再接続できませんでした/);
  });

  it('starts no new attempt while one is pending', () => {
    const r = new Reconnector(90000, every(2000), 10000);
    r.start(0);
    expect(r.due(0)).toBe(true);
    expect(r.attempt).toBe('connecting');
    for (let t = 250; t < 10000; t += 250) expect(r.due(t), `t=${t}`).toBe(false);
    // still connecting (no join sent) after the connect timeout: it may be replaced
    expect(r.due(10000)).toBe(true);
    r.attemptClosed();
    expect(r.due(12000)).toBe(true); // after a close: the next one on the retry clock
  });

  it('never abandons an attempt that sent its join', () => {
    const r = new Reconnector(90000, every(2000), 10000);
    r.start(0);
    expect(r.due(0)).toBe(true);
    r.joinSent();
    expect(r.joinPending).toBe(true);
    for (let t = 250; t < 80000; t += 250) expect(r.due(t), `t=${t}`).toBe(false);
    // its close (refused / lost) frees the next attempt
    r.attemptClosed();
    expect(r.joinPending).toBe(false);
    expect(r.due(80000)).toBe(true);
    // its welcome ends the reconnect
    r.joinSent();
    r.succeed();
    expect(r.active).toBe(false);
    expect(r.due(81000)).toBe(false);
  });

  it('restarts the clock on a new disconnect after success', () => {
    const r = new Reconnector(90000, every(2000));
    r.start(0);
    r.succeed();
    expect(r.active).toBe(false);
    r.start(50000);
    expect(r.remainingSec(50000)).toBe(90);
  });

  it('names the configured reserve length when it gives up', () => {
    const r = new Reconnector(45000, every(2000));
    r.start(0);
    expect(r.text(45000)).toContain('45 秒');
    expect(r.text(45000)).not.toContain('90');
  });
});

describe('fast reconnect (phones)', () => {
  it('retries at once, then after 500 ms, 1 s, 2 s, then every 3 s', () => {
    expect([0, 1, 2, 3, 4, 5, 20].map(reconnectSchedule)).toEqual([0, 500, 1000, 2000, 3000, 3000, 3000]);
  });

  it('the reconnector follows the schedule by default', () => {
    const r = new Reconnector(90000);
    r.start(1000);
    const at: number[] = [];
    for (let t = 1000; t < 12000; t += 50)
      if (r.due(t)) {
        at.push(t);
        r.attemptClosed();
      }
    expect(at).toEqual([1000, 1500, 2500, 4500, 7500, 10500]);
  });

  it('hurry: the network is back, try at once and restart the schedule', () => {
    const r = new Reconnector(90000);
    r.start(0);
    for (let t = 0; t <= 4500; t += 50) if (r.due(t)) r.attemptClosed(); // 0, 500, 1500, 3500: next at 6500
    expect(r.due(5000)).toBe(false);
    r.hurry(5000);
    expect(r.due(5000)).toBe(true);
    r.attemptClosed();
    expect(r.due(5400)).toBe(false);
    expect(r.due(5500)).toBe(true); // 500 ms after the hurried attempt
    // a still-connecting attempt (opened while offline) is replaced at once
    r.hurry(5600);
    expect(r.due(5600)).toBe(true);
    // a join in flight is never abandoned
    r.joinSent();
    r.hurry(5700);
    expect(r.due(5700)).toBe(false);
    // not reconnecting: nothing to hurry
    r.succeed();
    r.hurry(6000);
    expect(r.due(6000)).toBe(false);
  });

  it('shows a short 再接続中… line; a sortie gives up after RECONNECT_GIVE_UP_MS', () => {
    const r = new Reconnector(Math.min(90000, RECONNECT_GIVE_UP_MS));
    r.start(0);
    expect(r.short(1000)).toBe('再接続中…　あと 59 秒');
    expect(r.expired(59999)).toBe(false);
    expect(r.expired(60000)).toBe(true);
  });

  it('gives a connecting attempt CONNECT_TIMEOUT_MS before it is replaced', () => {
    const r = new Reconnector(90000);
    r.start(0);
    expect(r.due(0)).toBe(true);
    expect(r.due(CONNECT_TIMEOUT_MS - 50)).toBe(false);
    expect(r.due(CONNECT_TIMEOUT_MS)).toBe(true);
  });

  it('outlasts the worker giving WebTransport up, so its fallback message is never dropped', () => {
    // the worker's WT_READY_MS starts a little after the attempt (worker start-up, messages) and the
    // fallback message needs a tick to arrive: replacing the attempt at the same 4 s lost it, and a
    // reconnect on a network that drops UDP never moved to the WebSocket (whole-branch review)
    expect(CONNECT_TIMEOUT_MS).toBeGreaterThanOrEqual(WT_READY_MS + 1500);
    const r = new Reconnector(90000);
    r.start(0);
    expect(r.due(0)).toBe(true);
    expect(r.due(WT_READY_MS + 1000)).toBe(false);
  });

  it('an attempt that moved to the WebSocket fallback gets a fresh connect timeout', () => {
    const r = new Reconnector(90000);
    r.start(0);
    expect(r.due(0)).toBe(true);
    r.stillConnecting(2000); // the worker gave WebTransport up at 2 s and dials the WebSocket
    expect(r.due(2000 + CONNECT_TIMEOUT_MS - 50)).toBe(false);
    expect(r.due(2000 + CONNECT_TIMEOUT_MS)).toBe(true);
    // only a connecting attempt is extended
    r.joinSent();
    r.stillConnecting(9000);
    expect(r.joinPending).toBe(true);
    r.succeed();
    r.stillConnecting(10000);
    expect(r.attempt).toBe('none');
  });
});

describe('dead session watch', () => {
  const setup = () => {
    let now = 0;
    let dead = 0;
    const w = new DeadWatch(() => dead++, () => now);
    return { w, at: (t: number) => (now = t), dead: () => dead };
  };

  it('fires once after 1500 ms without datagrams while visible', () => {
    const { w, at, dead } = setup();
    expect(DEAD_MS).toBe(1500);
    for (let t = 0; t <= 5000; t += 250) {
      at(t);
      w.check();
    }
    expect(dead()).toBe(0); // no datagram yet: nothing to watch (the session is not up)
    at(5000);
    w.datagram();
    for (let t = 5000; t < 6500; t += 100) {
      at(t);
      if (t % 300 === 0) w.datagram();
      w.check();
    }
    expect(dead()).toBe(0);
    for (let t = 6500; t < 7500; t += 250) {
      at(t);
      w.check();
    }
    expect(dead()).toBe(0); // last datagram at 6300
    at(7800);
    w.check();
    expect(dead()).toBe(1);
    at(9000);
    w.check();
    expect(dead()).toBe(1); // once: disarmed until datagrams flow again
    w.datagram();
    for (let t = 9250; t <= 10500; t += 250) {
      at(t);
      w.check();
    }
    expect(dead()).toBe(2);
  });

  it('does not fire while hidden, and gives a fresh window on return', () => {
    const { w, at, dead } = setup();
    w.datagram();
    w.visibility(false);
    for (let t = 0; t <= 60000; t += 250) {
      at(t);
      w.check();
    }
    expect(dead()).toBe(0);
    at(60000);
    w.visibility(true);
    for (let t = 60250; t <= 61250; t += 250) {
      at(t);
      w.check();
    }
    expect(dead()).toBe(0);
    at(61500);
    w.check();
    expect(dead()).toBe(1);
  });

  it('a stalled checker (thread busy, timers frozen) does not count as silence', () => {
    const { w, at, dead } = setup();
    w.datagram();
    at(250);
    w.check();
    at(4000); // the first check in 3.75 s
    w.check();
    expect(dead()).toBe(0);
    at(4900);
    w.check();
    expect(dead()).toBe(0);
    at(5500);
    w.check();
    expect(dead()).toBe(1);
  });

  it('fires on online after offline (a network switch)', () => {
    const { w, at, dead } = setup();
    w.datagram();
    w.online();
    expect(dead()).toBe(0); // online without an offline: nothing changed
    at(100);
    w.offline();
    w.datagram(); // still flowing on the old path for a moment
    at(300);
    w.online();
    expect(dead()).toBe(1);
    w.online();
    expect(dead()).toBe(1);
  });

  it('ignores a network switch with no live session', () => {
    const { w, dead } = setup();
    w.offline();
    w.online();
    expect(dead()).toBe(0);
  });

  it('stays quiet after close', () => {
    const { w, at, dead } = setup();
    w.datagram();
    w.close();
    at(5000);
    w.check();
    w.offline();
    w.online();
    expect(dead()).toBe(0);
  });
});

describe('network events', () => {
  it('tells the worker about online / offline / visibility and hurries on the way back', () => {
    const win = new EventTarget();
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    const sent: unknown[] = [];
    let back = 0;
    const off = watchNetwork(win, doc, (m) => sent.push(m), () => back++);
    win.dispatchEvent(new Event('offline'));
    expect(back).toBe(0);
    win.dispatchEvent(new Event('online'));
    expect(back).toBe(1);
    doc.visibilityState = 'hidden';
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(back).toBe(1);
    doc.visibilityState = 'visible';
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(back).toBe(2);
    expect(sent).toEqual([{ t: 'offline' }, { t: 'online' }, { t: 'visible', v: false }, { t: 'visible', v: true }]);
    off();
    win.dispatchEvent(new Event('online'));
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(sent.length).toBe(4);
    expect(back).toBe(2);
  });

  it('drops a worker without a bye, then stops it', () => {
    vi.useFakeTimers();
    try {
      const msgs: unknown[] = [];
      let stopped = false;
      dropWorker({ postMessage: (m: unknown) => msgs.push(m), terminate: () => (stopped = true) });
      expect(msgs).toEqual([{ t: 'abort' }]);
      expect(stopped).toBe(false);
      vi.advanceTimersByTime(500);
      expect(stopped).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('server errors', () => {
  it('is fatal only for join-time codes before the welcome', () => {
    for (const c of ['version', 'bad_join', 'full', 'loadout']) expect(serverErrorAction(c, false), c).toBe('fatal');
    for (const c of ['phase', 'loadout', 'full', 'anything']) expect(serverErrorAction(c, true), c).toBe('toast');
  });

  it('retries a busy refusal while rejoining (the old session still holds one of the IP\'s slots)', () => {
    expect(serverErrorAction('busy', false, true)).toBe('retry');
    expect(serverErrorAction('busy', false)).toBe('fatal'); // a first join: back to the town
    for (const c of ['version', 'bad_join', 'full']) expect(serverErrorAction(c, false, true), c).toBe('fatal');
    expect(serverErrorAction('busy', true, true)).toBe('toast');
  });

  it('has a Japanese reason for the loadout-time codes', () => {
    expect(SERVER_ERROR_TEXT.phase).toMatch(/準備/);
    expect(SERVER_ERROR_TEXT.loadout).toMatch(/編成/);
  });

  it('reconnects unless the session was replaced or refused at join', () => {
    expect(closeAction(0)).toBe('reconnect');
    expect(closeAction(3)).toBe('reconnect');
    expect(closeAction(undefined)).toBe('reconnect');
    expect(closeAction(6)).toBe('replaced');
    expect(closeAction(4)).toBe('fatal');
    expect(closeAction(5)).toBe('fatal');
    expect(closeAction(1)).toBe('fatal');
    expect(closeAction(CLOSE_LEFT)).toBe('fatal'); // the seat went to a bot for good: never reconnect
  });
});
