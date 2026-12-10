// The battle-room view model (cmd/rooms):
// the server's messages as types, and the pure rules the screens show (labels, who may do what, why 開始 is
// refused). The server decides everything; this only mirrors it so a button is never offered for nothing.

export type RoomState = 'waiting' | 'starting' | 'battle';

export interface ModeInfo {
  id: string;
  per: number;
  maps: { id: string; name: string }[];
  /** the 試合時間 a room may pick (minutes, ascending; absent: the mode's own length only) */
  lengths?: number[];
  /** the mode's own length (minutes) */
  defaultMin?: number;
  /** a new room's length (minutes) */
  pickMin?: number;
}

export interface Welcome {
  t: 'welcome';
  id: string;
  token: string;
  name: string;
  style: string;
  modes: ModeInfo[];
  styles: string[];
  /** the lobby offers the tutorial (its 「チュートリアル」 card) */
  tutorial?: boolean;
  /** the lobby offers the practice range (its 「練習場」 button) */
  range?: boolean;
}

export interface ListEntry {
  id: number;
  name: string;
  mode: string;
  per: number;
  map: string;
  mapName: string;
  humans: [number, number];
  bots: [number, number];
  state: RoomState;
  rejoin?: boolean;
  /** 試合時間 (minutes) */
  war?: number;
}

export interface MemberView {
  id: string;
  name: string;
  /** absent for the other side's members: only my side's composition is known */
  style?: string;
  owner?: boolean;
  online: boolean;
  wait?: boolean;
}

export interface SideView {
  players: MemberView[];
  bots: number;
}

/** the town's sortie message (the match's address and our ticket) */
export interface SortieMsg {
  t: 'sortie';
  url: string;
  info: { hash: string; port: string; path: string; host?: string };
  ticket: string;
  mode: string;
  map?: string;
}

export interface RoomView {
  t: 'room';
  id: number; // 0: not in a room
  name?: string;
  mode?: string;
  per?: number;
  map?: string;
  mapName?: string;
  fill?: boolean;
  /** 試合時間 (minutes) */
  war?: number;
  state?: RoomState;
  owner?: string;
  sides?: SideView[];
  last?: string;
  battle?: SortieMsg;
  /** we were sent into the running battle: 「戦いに戻る」 asks the room for a fresh ticket (t 'rejoin') */
  rejoin?: boolean;
}

export const SIDE_NAME = ['陣営A', '陣営B'] as const;

export const sizeLabel = (per: number) => `${per} 対 ${per}`;

/** "15 分" (0 / absent: '') */
export const warLabel = (min: number | undefined) => (min ? `${min} 分` : '');

/** the 試合時間 choices of a mode: value (minutes) and label, the mode's own length marked 「標準」 */
export function warOptions(md: ModeInfo | undefined): { value: number; label: string; std: boolean }[] {
  return (md?.lengths ?? []).map((v) => ({ value: v, label: warLabel(v), std: v === md?.defaultMin }));
}

/** a new room's length for a mode: its pick, else its own length */
export const warPick = (md: ModeInfo | undefined) => md?.pickMin ?? md?.defaultMin ?? 0;

/** the room list's second line: "焔の大釜・50 対 50・15 分" */
export function rowSub(e: Pick<ListEntry, 'mapName' | 'per' | 'war'>): string {
  return [e.mapName, sizeLabel(e.per), warLabel(e.war)].filter(Boolean).join('・');
}

export function stateLabel(s: RoomState | undefined): string {
  return s === 'battle' ? '戦闘中' : s === 'starting' ? '開始中' : '待機中';
}

/** "3 人 + ボット 2" for a side of the list */
export function sideCount(humans: number, bots: number): string {
  return bots > 0 ? `${humans} 人 + ボット ${bots}` : `${humans} 人`;
}

/** which side member id is on (-1: not in the room) */
export function sideOf(r: RoomView, id: string): number {
  return (r.sides ?? []).findIndex((s) => s.players.some((p) => p.id === id));
}

export interface Controls {
  owner: boolean;
  side: number;
  /** 「ここに移る」 per side */
  move: [boolean, boolean];
  /** the owner may change the size / map / fill */
  settings: boolean;
  /** 開始 is offered (owner), and enabled when reason is '' */
  start: boolean;
  reason: string;
  /** the running battle can be rejoined (we were sent into it) */
  rejoin: boolean;
  /** the room is in battle and we are not in it: we wait for the next one */
  waiting: boolean;
}

/** what member me may do in room r now */
export function controls(r: RoomView, me: string, inMatch = false): Controls {
  const per = r.per ?? 0;
  const side = sideOf(r, me);
  const owner = r.owner === me;
  const waitingRoom = r.state === 'waiting';
  const sides = r.sides ?? [];
  const n = [0, 1].map((t) => sides[t]?.players.length ?? 0);
  const online = [0, 1].map((t) => sides[t]?.players.filter((p) => p.online).length ?? 0);
  const inWar = r.state === 'battle' && !sides[side]?.players.find((p) => p.id === me)?.wait;
  const move: [boolean, boolean] = [0, 1].map((t) => side >= 0 && side !== t && n[t] < per && !inWar) as [boolean, boolean];
  let reason = '';
  if (!waitingRoom) reason = r.state === 'battle' ? '戦闘中です' : '開始しています…';
  else if (!r.fill && (online[0] < per || online[1] < per)) reason = 'ボットで埋めない場合は、両陣営が満員のときだけ開始できます';
  return {
    owner, side, move, settings: owner && waitingRoom, start: owner, reason,
    rejoin: (!!r.rejoin || !!r.battle) && r.state === 'battle' && !inMatch,
    waiting: r.state === 'battle' && side >= 0 && !inWar,
  };
}

/**
 * A Storage for one match's reconnect token (runMatch's MatchTicket.tokens): the token goes into sessionStorage
 * under a key of the match (its url, /m/<port>), so a reloaded page rejoins at once with it. A 「戦いに戻る」
 * brings a fresh ticket each time, so the key is not the ticket; a token of an earlier war of the same match is
 * refused there and the ticket (which takes the account's seat back) does the join.
 */
export function ticketTokens(store: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null, match: string): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null {
  if (!store) return null;
  const key = `ryoiki.rooms.token.${match}`;
  return {
    getItem: () => store.getItem(key),
    setItem: (_k, v) => store.setItem(key, v),
    removeItem: () => store.removeItem(key),
  };
}

/** the lobby's line after the practice range ends */
export function rangeBackNotice(kind: 'done' | 'cancelled' | 'ticket' | 'error' | 'left', msg = ''): string {
  if (kind === 'done') return '練習場から戻りました';
  return `${msg || '練習場を続けられませんでした'}　ロビーに戻りました`;
}

/** the line shown in the room after a battle ended for us (runMatch's MatchEnd) */
export function backNotice(kind: 'done' | 'cancelled' | 'ticket' | 'error' | 'left', msg = ''): string {
  switch (kind) {
    case 'done':
      return '戦いが終わりました。部屋に戻りました';
    case 'cancelled':
      return '人数がそろわず、開戦が取りやめになりました';
    case 'ticket':
      return `${msg.split('。')[0] || '入場券が使えませんでした'}。次の戦いを待ちます`;
    case 'error':
      return `${msg}　部屋に戻りました`;
    case 'left':
      return '戦場を離れました。あなたの席はBOTが引き継いでいます';
  }
}

// ---- the page's screens ----

export type Screen = 'title' | 'name' | 'menu' | 'list' | 'room' | 'away';

export interface ScreenState {
  /** the title was clicked through (or skipped) in this page */
  titleDone: boolean;
  /** a stored name exists */
  hasName: boolean;
  editingName: boolean;
  /** welcome received */
  connected: boolean;
  /** 0 = not in a room */
  roomId: number;
  /** a match (war/tutorial/range) runs */
  inMatch: boolean;
  /** the player chose 戦争に出る (the room list) from the menu */
  wantList: boolean;
}

/**
 * Which screen the page shows. A running match hides them all; then the title (once per page load); then the name
 * (first visit or 名前を変える); a player seated in a room (a reload) goes straight to the room, past the menu;
 * otherwise the menu, or the room list once 戦争に出る was chosen.
 */
export function screenFor(s: ScreenState): Screen {
  if (s.inMatch) return 'away';
  if (!s.titleDone) return 'title';
  if (!s.hasName || s.editingName) return 'name';
  if (s.roomId > 0) return 'room';
  return s.wantList ? 'list' : 'menu';
}

export const TITLE_DONE_KEY = 'ryoiki.rooms.titleDone';

/** the title is skipped: ?title=0 (the test scripts' direct entry), or the store says this tab passed it */
export function titleSkipped(params: URLSearchParams, store: Pick<Storage, 'getItem'> | null): boolean {
  if (params.get('title') === '0') return true;
  try {
    return store?.getItem(TITLE_DONE_KEY) === '1';
  } catch {
    return false;
  }
}

/** the room list's entry whose running war we may go back to (「戦いに戻る」) */
export function rejoinEntry(list: ListEntry[]): ListEntry | undefined {
  return list.find((e) => e.rejoin === true);
}
