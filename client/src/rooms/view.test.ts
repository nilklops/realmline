import { describe, expect, it } from 'vitest';
import {
  type ListEntry, type RoomView, type ScreenState, backNotice, controls, rangeBackNotice, rejoinEntry, screenFor, sideCount, sideOf, sizeLabel, stateLabel,
  ticketTokens, titleSkipped,
} from './view';

const member = (id: string, extra: object = {}) => ({ id, name: id, style: 'guardian', online: true, ...extra });

function room(over: Partial<RoomView> = {}): RoomView {
  return {
    t: 'room', id: 1, name: 'r', mode: 'war_5', per: 5, map: 'kirinuma_5', mapName: '霧の渡し沼', fill: true, state: 'waiting', owner: 'a',
    sides: [{ players: [member('a', { owner: true }), member('c')], bots: 3 }, { players: [member('b')], bots: 4 }],
    ...over,
  };
}

describe('rooms view', () => {
  it('labels', () => {
    expect(sizeLabel(50)).toBe('50 対 50');
    expect(stateLabel('battle')).toBe('戦闘中');
    expect(stateLabel('waiting')).toBe('待機中');
    expect(sideCount(2, 3)).toBe('2 人 + ボット 3');
    expect(sideCount(5, 0)).toBe('5 人');
  });

  it('owner controls and the start rule', () => {
    const r = room();
    expect(sideOf(r, 'b')).toBe(1);
    const a = controls(r, 'a');
    expect(a).toMatchObject({ owner: true, side: 0, move: [false, true], settings: true, start: true, reason: '', rejoin: false, waiting: false });
    const b = controls(r, 'b');
    expect(b).toMatchObject({ owner: false, settings: false, start: false, move: [true, false] });
    // fill off: 開始 only with both sides full of online players
    expect(controls(room({ fill: false }), 'a').reason).not.toBe('');
  });

  it('a full side offers no move', () => {
    const full = room({ per: 2, sides: [{ players: [member('a'), member('c')], bots: 0 }, { players: [member('b'), member('d')], bots: 0 }] });
    expect(controls(full, 'a').move).toEqual([false, false]);
  });

  it('battle: rejoin for a fighter out of the match, wait for a late joiner', () => {
    const battle = { t: 'sortie' as const, url: '/m/8310', info: { hash: '', port: '4710', path: '/play' }, ticket: 'T', mode: 'war_5' };
    const r = room({ state: 'battle', battle, sides: [{ players: [member('a', { owner: true }), member('late', { wait: true })], bots: 3 }, { players: [member('b')], bots: 4 }] });
    expect(controls(r, 'a')).toMatchObject({ rejoin: true, waiting: false, settings: false, reason: '戦闘中です', move: [false, false] });
    expect(controls(r, 'a', true).rejoin).toBe(false); // already in the match
    expect(controls(room({ state: 'battle' }), 'a').rejoin).toBe(false); // not sent into it
    // back after a reload before our ticket came, or after a closed tab: the server says we were sent in
    expect(controls(room({ state: 'battle', rejoin: true }), 'a').rejoin).toBe(true);
    expect(controls(room({ state: 'waiting', rejoin: true }), 'a').rejoin).toBe(false); // the battle is over
    const late = controls({ ...r, battle: undefined }, 'late');
    expect(late).toMatchObject({ waiting: true, rejoin: false, move: [false, true] });
  });

  it('reconnect tokens are kept per match, so a fresh ticket of the same war finds the token', () => {
    const m = new Map<string, string>();
    const st = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
    const t1 = ticketTokens(st, '/m/8310')!;
    const t2 = ticketTokens(st, '/m/8311')!;
    t1.setItem('ryoiki.token', 'tok1');
    expect(t1.getItem('ryoiki.token')).toBe('tok1');
    expect(t2.getItem('ryoiki.token')).toBeNull();
    t1.removeItem('x');
    expect(t1.getItem('ryoiki.token')).toBeNull();
    expect(ticketTokens(null, 'x')).toBeNull();
  });

  it('back notices', () => {
    expect(backNotice('done')).toContain('部屋に戻りました');
    expect(rangeBackNotice('done')).toBe('練習場から戻りました');
    expect(rangeBackNotice('error', '切断されました')).toBe('切断されました　ロビーに戻りました');
    expect(backNotice('ticket', 'この入場券はもう使われています。街から出撃し直してください')).toBe('この入場券はもう使われています。次の戦いを待ちます');
    expect(backNotice('left')).toBe('戦場を離れました。あなたの席はBOTが引き継いでいます');
  });
});

describe('screenFor', () => {
  const base: ScreenState = { titleDone: true, hasName: true, editingName: false, connected: true, roomId: 0, inMatch: false, wantList: false };
  const at = (over: Partial<ScreenState>) => screenFor({ ...base, ...over });

  it('a running match hides every screen', () => {
    expect(at({ inMatch: true })).toBe('away');
    expect(at({ inMatch: true, titleDone: false, roomId: 3 })).toBe('away');
  });
  it('the title comes first, even when seated in a room', () => {
    expect(at({ titleDone: false })).toBe('title');
    expect(at({ titleDone: false, roomId: 4 })).toBe('title');
    expect(at({ titleDone: false, hasName: false })).toBe('title');
  });
  it('no stored name or editing it: the name screen', () => {
    expect(at({ hasName: false })).toBe('name');
    expect(at({ hasName: false, connected: false })).toBe('name');
    expect(at({ editingName: true })).toBe('name');
    expect(at({ editingName: true, roomId: 2 })).toBe('name');
  });
  it('seated in a room (a reload): straight to the room, past the menu', () => {
    expect(at({ roomId: 7 })).toBe('room');
    expect(at({ roomId: 7, wantList: false })).toBe('room');
  });
  it('menu, or the list once 戦争に出る was chosen', () => {
    expect(at({})).toBe('menu');
    expect(at({ connected: false })).toBe('menu');
    expect(at({ wantList: true })).toBe('list');
  });
});

describe('titleSkipped', () => {
  const st = (v: string | null) => ({ getItem: (k: string) => (k === 'ryoiki.rooms.titleDone' ? v : null) });
  it('?title=0 or this tab already passed the title', () => {
    expect(titleSkipped(new URLSearchParams('title=0'), null)).toBe(true);
    expect(titleSkipped(new URLSearchParams(''), st('1'))).toBe(true);
    expect(titleSkipped(new URLSearchParams('title=1'), st(null))).toBe(false);
    expect(titleSkipped(new URLSearchParams(''), null)).toBe(false);
  });
});

describe('rejoinEntry', () => {
  const e = (id: number, rejoin?: boolean): ListEntry => ({
    id, name: `r${id}`, mode: 'war_5', per: 5, map: 'm', mapName: 'M', humans: [1, 1], bots: [0, 0], state: 'battle', rejoin,
  });
  it('finds the war we can go back to', () => {
    expect(rejoinEntry([e(1), e(2, true), e(3)])?.id).toBe(2);
    expect(rejoinEntry([e(1), e(3, false)])).toBeUndefined();
    expect(rejoinEntry([])).toBeUndefined();
  });
});
