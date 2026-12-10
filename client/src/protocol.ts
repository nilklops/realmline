// Datagram formats shared with sim/protocol.go (little-endian; the full description is there).
//   C->S MsgInput: u8 1 | u8 n | n × (u32 seq | u16 buttons | f32 yaw | f32 pitch | u8 slot | f32 gx | f32 gz)
//   S->C MsgSnap : u8 2 | u32 tick | u32 ackSeq | self (89 B) | u8 n | n × entity (16 B)
//   entity       : u32 id | u16 x | u16 z | u16 y | u8 yaw | u8 hp | u32 word
//     x, z: u16 grid over the map square [0, mapSize]; y: SNAP_Y_MIN + q / SNAP_Y_PER_M; yaw: u8 of a turn;
//     hp: share of MaxHP in 1/255 (0 only at 0 HP); word: bits 0-19 statusBits, 20-23 state,
//     24-27 flags, 28-29 team, 30-31 kind.
//   self ends (M14) with u16 horseHp | u16 horseMaxHp | u8 horseFlags | u16 horseWait (1/10 s).
//   S->C MsgSnapW: u8 3 | u32 tick | u32 ackSeq | u16 winX | u16 winZ | self | u8 n | n × entity (world channels)
//     the window origin is win × 64 m (windowOrigin of the viewer); entity x, z: u16 at 1/128 m from it
//     (512 m span); y: SNAPW_Y_MIN + q / SNAPW_Y_PER_M (-32 .. +480 m). War and town traffic stays MsgSnap.
// A tick may come in two datagrams (same header and self, disjoint entities): the first one's self
// counts (reconcile ignores the same tick again), the entities of both.
import type { Mods, RideMods } from './predict';
import type { InputRec } from './reconcile';

export const MSG_INPUT = 1;
export const MSG_SNAP = 2;
/** the windowed snapshot of world channels (sim.MsgSnapW) */
export const MSG_SNAPW = 3;
export const INPUT_REC_SIZE = 23;
export const MAX_INPUTS_PER_DGM = 4;
export const BODY_STATE_LEN = 18;
const SELF_SIZE = 4 + BODY_STATE_LEN * 4 + 2 * 4 + 1 + 4 + 1 + 4 + 2 + 2 + 1 + 2;
export const SNAP_ENT_SIZE = 4 + 3 * 2 + 1 + 1 + 4;
const HEAD = 9;
const HEAD_W = HEAD + 4;
/** how many entities one snapshot datagram holds (sim.SnapMaxEntities) */
export const SNAP_MAX_ENTITIES = Math.floor((1100 - HEAD - SELF_SIZE - 1) / SNAP_ENT_SIZE);
export const SNAP_STATUS_BITS = 20;
export const SNAP_Y_MIN = -64, SNAP_Y_PER_M = 256;
/** MsgSnapW grids (sim.SnapWinM, SnapWinCells, SnapWXZPerM, SnapWYMin, SnapWYPerM) */
export const SNAPW_WIN_M = 64, SNAPW_WIN_CELLS = 4, SNAPW_XZ_PER_M = 128, SNAPW_Y_MIN = -32, SNAPW_Y_PER_M = 128;

/** the MsgSnapW window origin (64 m units) of a viewer at v on one axis (sim.WindowOrigin) */
export function windowOrigin(v: number): number {
  const c = Math.floor(v / SNAPW_WIN_M) - SNAPW_WIN_CELLS;
  return c > 0 ? Math.min(c, 65535) : 0;
}
/** the entity hp share's full value: SnapEntity.maxHp */
export const SNAP_HP_FULL = 255;

/** SnapSelf.modFlags: ModPrimed = a 呼び水 primer waits for the next spell with an element (HUD only) */
export const ModRooted = 1, ModNoStep = 2, ModInvuln = 4, ModPrimed = 8;
export const EntCrouch = 1, EntOnGround = 2, EntStepping = 4, EntMounted = 8;
/** SnapSelf.horseFlags */
export const HorseCasting = 1, HorseDown = 2;

/** combat.State */
export const St = { Idle: 0, Startup: 1, Active: 2, Recovery: 3, Step: 4, Jump: 5, Hitstun: 6, Stun: 7, Down: 8, Dead: 9, Unsummon: 10 } as const;
/** combat.ActorKind */
export const Kind = { Infantry: 0, Building: 1, Dummy: 2, Summon: 3 } as const;
/** a player-controlled body: on foot or summoned */
export const isPlayerKind = (k: number): boolean => k === Kind.Infantry || k === Kind.Summon;

export function encodeInputs(recs: InputRec[]): ArrayBuffer {
  const rs = recs.slice(-MAX_INPUTS_PER_DGM);
  const buf = new ArrayBuffer(2 + rs.length * INPUT_REC_SIZE);
  const v = new DataView(buf);
  v.setUint8(0, MSG_INPUT);
  v.setUint8(1, rs.length);
  rs.forEach((r, i) => {
    const o = 2 + i * INPUT_REC_SIZE;
    v.setUint32(o, r.seq, true);
    v.setUint16(o + 4, r.buttons, true);
    v.setFloat32(o + 6, r.yaw, true);
    v.setFloat32(o + 10, r.pitch, true);
    v.setUint8(o + 14, r.slot);
    v.setFloat32(o + 15, r.gx, true);
    v.setFloat32(o + 19, r.gz, true);
  });
  return buf;
}

export interface SnapSelf {
  id: number;
  body: Float32Array;
  hp: number;
  maxHp: number;
  pw: number;
  maxPw: number;
  state: number;
  statusBits: number;
  modFlags: number;
  speedMul: number;
  /** M14: the horse's HP (0/0: no horse in this mode), flags (HorseCasting, HorseDown), and the cast or cooldown left (s) */
  horseHp: number;
  horseMaxHp: number;
  horseFlags: number;
  horseWait: number;
}

export interface SnapEntity {
  id: number;
  team: number;
  kind: number;
  x: number;
  y: number;
  z: number;
  /** radians (u8 on the wire) */
  yaw: number;
  /** share of MaxHP in 1/255 (0 only at 0 HP); the absolute MaxHP is in the player message */
  hp: number;
  /** always SNAP_HP_FULL: hp / maxHp is the HP bar */
  maxHp: number;
  state: number;
  flags: number;
  statusBits: number;
}

export interface Snapshot {
  tick: number;
  ackSeq: number;
  self: SnapSelf;
  /** in world metres for both forms */
  entities: SnapEntity[];
  /** MsgSnapW only: the window origin in 64 m units */
  win?: { x: number; z: number };
  /** MsgSnapD: this datagram had no self block (a later one of its tick); self is the decoder's last */
  noSelf?: boolean;
}

/**
 * Parses a MsgSnap or MsgSnapW datagram; null if it is not a well-formed one. mapSize: welcome mapInfo.size
 * (MsgSnap only; a windowed snapshot carries its window).
 */
export function decodeSnapshot(buf: ArrayBuffer, mapSize: number): Snapshot | null {
  const v = new DataView(buf);
  const type = buf.byteLength > 0 ? v.getUint8(0) : 0;
  if (type !== MSG_SNAP && type !== MSG_SNAPW) return null;
  const head = type === MSG_SNAPW ? HEAD_W : HEAD;
  const base = head + SELF_SIZE + 1;
  if (buf.byteLength < base) return null;
  const n = v.getUint8(base - 1);
  if (n > SNAP_MAX_ENTITIES || buf.byteLength !== base + n * SNAP_ENT_SIZE) return null;
  const win = type === MSG_SNAPW ? { x: v.getUint16(9, true), z: v.getUint16(11, true) } : undefined;
  let o = head;
  const body = new Float32Array(BODY_STATE_LEN);
  const id = v.getUint32(o, true);
  for (let i = 0; i < BODY_STATE_LEN; i++) body[i] = v.getFloat32(o + 4 + 4 * i, true);
  o += 4 + 4 * BODY_STATE_LEN;
  const self: SnapSelf = {
    id,
    body,
    hp: v.getUint16(o, true),
    maxHp: v.getUint16(o + 2, true),
    pw: v.getUint16(o + 4, true),
    maxPw: v.getUint16(o + 6, true),
    state: v.getUint8(o + 8),
    statusBits: v.getUint32(o + 9, true),
    modFlags: v.getUint8(o + 13),
    speedMul: v.getFloat32(o + 14, true),
    horseHp: v.getUint16(o + 18, true),
    horseMaxHp: v.getUint16(o + 20, true),
    horseFlags: v.getUint8(o + 22),
    horseWait: v.getUint16(o + 23, true) / 10,
  };
  const entities: SnapEntity[] = [];
  // MsgSnap: x = q · size/65535, y = SNAP_Y_MIN + q/SNAP_Y_PER_M; MsgSnapW: x = win·64 + q/128, y = -32 + q/128
  const xz = win ? 1 / SNAPW_XZ_PER_M : mapSize / 65535;
  const x0 = win ? win.x * SNAPW_WIN_M : 0, z0 = win ? win.z * SNAPW_WIN_M : 0;
  const y0 = win ? SNAPW_Y_MIN : SNAP_Y_MIN, yPerM = win ? SNAPW_Y_PER_M : SNAP_Y_PER_M;
  o = base;
  for (let i = 0; i < n; i++, o += SNAP_ENT_SIZE) {
    const w = v.getUint32(o + 12, true);
    entities.push({
      id: v.getUint32(o, true),
      team: (w >>> 28) & 3,
      kind: (w >>> 30) & 3,
      x: x0 + v.getUint16(o + 4, true) * xz,
      z: z0 + v.getUint16(o + 6, true) * xz,
      y: y0 + v.getUint16(o + 8, true) / yPerM,
      yaw: (v.getUint8(o + 10) / 256) * Math.PI * 2,
      hp: v.getUint8(o + 11),
      maxHp: SNAP_HP_FULL,
      state: (w >>> 20) & 15,
      flags: (w >>> 24) & 15,
      statusBits: w & ((1 << SNAP_STATUS_BITS) - 1),
    });
  }
  const snap: Snapshot = { tick: v.getUint32(1, true), ackSeq: v.getUint32(5, true), self, entities };
  if (win) snap.win = win;
  return snap;
}

// ---------------------------------------------------------------- MsgSnapD (sim/snapd.go)
//   u8 4 | uvarint tick | uvarint ackSeq | u8 hflags | [self: uvarint mask, fields] | u16 n | n × record
//   record: uvarint id gap | u8 mask | pos (abs u16 x,z,y or i8 dx,dz,dy) | yaw | hp | state|flags<<4 | u24 status | team|kind<<2
// A field is present when it differs from its base: zero (key mode, a full record) or the previous value
// (delta mode, on the WebSocket). One SnapDecoder per page holds the bases; it also takes MsgSnap / MsgSnapW.

export const MSG_SNAPD = 4;
export const SNAPD_HAS_SELF = 1, SNAPD_SELF_DELTA = 2;
const ENT_FULL = 0x01, ENT_POS = 0x02, ENT_POS_ABS = 0x04, ENT_YAW = 0x08, ENT_HP = 0x10, ENT_SF = 0x20, ENT_STATUS = 0x40, ENT_KT = 0x80;
/** sim.SnapDBaseTicks: a base older than this is never used by the server; the decoder keeps twice that */
const SNAPD_BASE_TICKS = 60;
/** sim selfWidth: bytes of self field i (order in sim/snapd.go) */
const SELF_W = [4, 4, 4, 4, 4, 1, 2, 2, 1, 4, 4, 4, 1, 2, 1, 4, 4, 4, 4, 1, 4, 2, 2, 2, 2, 1, 2, 4, 4, 4, 1];
const SELF_FIELDS = SELF_W.length;
const F32_ONE = 0x3f800000;

interface EntQ { x: number; z: number; y: number; yaw: number; hp: number; sf: number; kt: number; status: number }
const ZERO_Q: EntQ = { x: 0, z: 0, y: 0, yaw: 0, hp: 0, sf: 0, kt: 0, status: 0 };

const scratch = new DataView(new ArrayBuffer(4));
const f32 = (bits: number): number => {
  scratch.setUint32(0, bits >>> 0, true);
  return scratch.getFloat32(0, true);
};

function selfFromRaw(r: Uint32Array): SnapSelf {
  const body = new Float32Array(BODY_STATE_LEN);
  body[0] = f32(r[0]); body[1] = f32(r[1]); body[2] = f32(r[2]); body[3] = f32(r[3]); body[4] = f32(r[4]);
  body[5] = r[5]; body[6] = f32(r[9]); body[7] = f32(r[10]); body[8] = f32(r[11]); body[9] = r[12];
  body[10] = r[13]; body[11] = r[14]; body[12] = f32(r[15]); body[13] = f32(r[16]); body[14] = f32(r[17]);
  body[15] = f32(r[28]); body[16] = f32(r[29]); body[17] = r[30];
  return {
    id: r[27], body, hp: r[7], maxHp: r[21], pw: r[6], maxPw: r[22], state: r[8], statusBits: r[18], modFlags: r[19], speedMul: f32(r[20]),
    horseHp: r[23], horseMaxHp: r[24], horseFlags: r[25], horseWait: r[26] / 10,
  };
}

/** Decodes one session's snapshots in arrival order (MsgSnapD in key or delta mode, MsgSnap, MsgSnapW). */
export class SnapDecoder {
  private self: Uint32Array | null = null;
  private readonly base = new Map<number, { q: EntQ; tick: number }>();
  /** delta records / self blocks whose base was unknown (skipped): a broken session */
  missing = 0;
  private n = 0;

  decode(buf: ArrayBuffer, mapSize: number): Snapshot | null {
    const b = new Uint8Array(buf);
    if (b.length === 0 || b[0] !== MSG_SNAPD) return decodeSnapshot(buf, mapSize);
    let o = 1, bad = false;
    const u8 = (): number => {
      if (o >= b.length) { bad = true; return 0; }
      return b[o++];
    };
    const u16 = (): number => u8() | (u8() << 8);
    const uvarint = (): number => {
      let v = 0, mul = 1;
      for (let k = 0; k < 5; k++) {
        const c = u8();
        v += (c & 0x7f) * mul;
        if (c < 0x80) {
          if (v > 0xffffffff) bad = true;
          return v;
        }
        mul *= 128;
      }
      bad = true;
      return 0;
    };
    const tick = uvarint(), ackSeq = uvarint(), fl = u8();
    let self: SnapSelf | null = null, noSelf = false;
    if (fl & SNAPD_HAS_SELF) {
      let raw: Uint32Array;
      if ((fl & SNAPD_SELF_DELTA) && this.self) raw = this.self.slice();
      else {
        if (fl & SNAPD_SELF_DELTA) this.missing++;
        raw = new Uint32Array(SELF_FIELDS);
        raw[20] = F32_ONE;
      }
      const mask = uvarint();
      if (mask >= 2 ** SELF_FIELDS) return null;
      for (let i = 0; i < SELF_FIELDS; i++) {
        if (!(mask & (1 << i))) continue;
        let v = 0;
        for (let k = 0; k < SELF_W[i]; k++) v += u8() * 2 ** (8 * k);
        raw[i] = v;
      }
      if (bad) return null;
      this.self = raw;
      self = selfFromRaw(raw);
    } else {
      noSelf = true;
      if (this.self) self = selfFromRaw(this.self);
    }
    const n = u16();
    if (bad || n > b.length) return null;
    const xz = mapSize / 65535;
    const entities: SnapEntity[] = [];
    const fresh: [number, EntQ][] = [];
    let id = 0;
    for (let i = 0; i < n; i++) {
      id += uvarint();
      const m = u8();
      let base = ZERO_Q, missing = false;
      if (!(m & ENT_FULL)) {
        const x = this.base.get(id);
        if (x) base = x.q;
        else missing = true;
      }
      const q: EntQ = { ...base };
      if (m & ENT_POS) {
        if (m & ENT_POS_ABS) {
          q.x = u16(); q.z = u16(); q.y = u16();
        } else {
          q.x = (base.x + ((u8() << 24) >> 24)) & 0xffff;
          q.z = (base.z + ((u8() << 24) >> 24)) & 0xffff;
          q.y = (base.y + ((u8() << 24) >> 24)) & 0xffff;
        }
      }
      if (m & ENT_YAW) q.yaw = u8();
      if (m & ENT_HP) q.hp = u8();
      if (m & ENT_SF) q.sf = u8();
      if (m & ENT_STATUS) q.status = u8() | (u8() << 8) | (u8() << 16);
      if (m & ENT_KT) q.kt = u8();
      if (bad) return null;
      if (missing) {
        this.missing++;
        continue;
      }
      fresh.push([id, q]);
      entities.push({
        id, team: q.kt & 3, kind: (q.kt >> 2) & 3,
        x: q.x * xz, z: q.z * xz, y: SNAP_Y_MIN + q.y / SNAP_Y_PER_M,
        yaw: (q.yaw / 256) * Math.PI * 2, hp: q.hp, maxHp: SNAP_HP_FULL,
        state: q.sf & 15, flags: q.sf >> 4, statusBits: q.status,
      });
    }
    if (o !== b.length || !self) return null;
    for (const [k, q] of fresh) this.base.set(k, { q, tick });
    if (++this.n % 256 === 0) {
      for (const [k, x] of this.base) if (tick > x.tick && tick - x.tick > 2 * SNAPD_BASE_TICKS) this.base.delete(k);
    }
    const snap: Snapshot = { tick, ackSeq, self, entities };
    if (noSelf) snap.noSelf = true;
    return snap;
  }
}

const q16 = (v: number): number => Math.max(0, Math.min(65535, Math.round(v)));

/** hp as the entity record's share of maxHp (sim.HPShare) */
export function hpShare(hp: number, maxHp: number): number {
  if (hp <= 0) return 0;
  if (maxHp <= 0 || hp >= maxHp) return SNAP_HP_FULL;
  return Math.max(1, Math.min(254, Math.floor((hp * 255 + Math.floor(maxHp / 2)) / maxHp)));
}

/**
 * A MsgSnap datagram as sim.EncodeSnapshotHead + AppendSnapEntity write it (the dev mock and tests).
 * Entity hp is the share (hpShare); maxHp is ignored; yaw in radians.
 */
export function encodeSnapshot(tick: number, ackSeq: number, me: SnapSelf, ents: readonly Omit<SnapEntity, 'maxHp'>[], mapSize: number): ArrayBuffer {
  return encodeSnap(tick, ackSeq, me, ents, mapSize, undefined);
}

/** A MsgSnapW datagram as sim.EncodeSnapshotHeadW + AppendSnapEntityW write it; win from windowOrigin. */
export function encodeSnapshotW(tick: number, ackSeq: number, me: SnapSelf, ents: readonly Omit<SnapEntity, 'maxHp'>[], win: { x: number; z: number }): ArrayBuffer {
  return encodeSnap(tick, ackSeq, me, ents, 0, win);
}

function encodeSnap(tick: number, ackSeq: number, me: SnapSelf, ents: readonly Omit<SnapEntity, 'maxHp'>[], mapSize: number, win: { x: number; z: number } | undefined): ArrayBuffer {
  const head = win ? HEAD_W : HEAD;
  const buf = new ArrayBuffer(head + SELF_SIZE + 1 + ents.length * SNAP_ENT_SIZE);
  const v = new DataView(buf);
  v.setUint8(0, win ? MSG_SNAPW : MSG_SNAP);
  v.setUint32(1, tick, true);
  v.setUint32(5, ackSeq, true);
  if (win) {
    v.setUint16(9, win.x, true);
    v.setUint16(11, win.z, true);
  }
  let o = head;
  v.setUint32(o, me.id, true);
  for (let i = 0; i < BODY_STATE_LEN; i++) v.setFloat32(o + 4 + 4 * i, me.body[i], true);
  o += 4 + 4 * BODY_STATE_LEN;
  v.setUint16(o, me.hp, true);
  v.setUint16(o + 2, me.maxHp, true);
  v.setUint16(o + 4, me.pw, true);
  v.setUint16(o + 6, me.maxPw, true);
  v.setUint8(o + 8, me.state);
  v.setUint32(o + 9, me.statusBits, true);
  v.setUint8(o + 13, me.modFlags);
  v.setFloat32(o + 14, me.speedMul, true);
  v.setUint16(o + 18, me.horseHp ?? 0, true);
  v.setUint16(o + 20, me.horseMaxHp ?? 0, true);
  v.setUint8(o + 22, me.horseFlags ?? 0);
  v.setUint16(o + 23, Math.round((me.horseWait ?? 0) * 10), true);
  o += 25;
  v.setUint8(o++, ents.length);
  const xz = win ? SNAPW_XZ_PER_M : mapSize > 0 ? 65535 / mapSize : 0;
  const x0 = win ? win.x * SNAPW_WIN_M : 0, z0 = win ? win.z * SNAPW_WIN_M : 0;
  const y0 = win ? SNAPW_Y_MIN : SNAP_Y_MIN, yPerM = win ? SNAPW_Y_PER_M : SNAP_Y_PER_M;
  for (const e of ents) {
    v.setUint32(o, e.id, true);
    v.setUint16(o + 4, q16((e.x - x0) * xz), true);
    v.setUint16(o + 6, q16((e.z - z0) * xz), true);
    v.setUint16(o + 8, q16((e.y - y0) * yPerM), true);
    const turn = (((e.yaw / (Math.PI * 2)) % 1) + 1) % 1;
    v.setUint8(o + 10, Math.round(turn * 256) & 255);
    v.setUint8(o + 11, e.hp);
    const w = (e.statusBits & ((1 << SNAP_STATUS_BITS) - 1)) | ((e.state & 15) << 20) | ((e.flags & 15) << 24) | ((e.team & 3) << 28) | ((e.kind & 3) << 30);
    v.setUint32(o + 12, w >>> 0, true);
    o += SNAP_ENT_SIZE;
  }
  return buf;
}

/** The sim.Mods the server used for this client (prediction replays with them). */
export function modsFromSnapshot(me: Pick<SnapSelf, 'modFlags' | 'speedMul'>, ride?: RideMods): Mods {
  return { speedMul: me.speedMul, rooted: (me.modFlags & ModRooted) !== 0, noStep: (me.modFlags & ModNoStep) !== 0, ride };
}

// ---------------------------------------------------------------- war layer JSON (Task 12; full list in sim/protocol.go)

/** S->C econ: crystals carried, item budget left this war, own team's warehouse stock. */
export interface EconMsg { t: 'econ'; held: number; budget: number; warehouse: number }
/** S->C nodes: every crystal node's remaining reserve by node ID; to a joiner and on every change. */
export interface NodesMsg { t: 'nodes'; left: Record<string, number> }
/** One sim.Box; coordinates are exact float32 values sent as doubles. */
export interface BoxJSON { min: [number, number, number]; max: [number, number, number]; id: number }
/** S->C boxes: the server's World.Boxes in order (props, then completed buildings). */
/** keep (M11): keep the first `keep` boxes already held (the map's props) and replace the rest with boxes */
export interface BoxesMsg { t: 'boxes'; keep?: number; boxes: BoxJSON[] }
export interface BuildingJSON {
  id: number; type: string; team: number; hp: number; maxHp: number;
  x: number; y: number; z: number; rot: number; done: boolean; doneAtMs: number; owner: number;
  /**
   * last time the team observed this enemy building (ms since war start). Sent while it is observed too
   * (refreshed every tick on the server, resent at most every 5 s, so its age stays under ~5 s then);
   * absent only for own buildings and enemy buildings never observed.
   */
  seenAtMs?: number;
}
/** S->C radar contacts: `s` summoned, `f` far (building/base radar only). `full` replaces the whole list. */
export interface RadarMsg { t: 'radar'; full: boolean; list: { id: number; x: number; z: number; s?: boolean; f?: boolean }[] }
export interface BuildingsMsg { t: 'buildings'; list: BuildingJSON[] }
export interface ReqResultMsg { t: 'reqResult'; op: 'build' | 'trade' | 'tradeAccept' | 'tradeDecline' | 'warehouse' | 'summon' | 'unsummon'; req: string; ok: boolean; code?: string; id?: number }
/** S->C channel: actor id started (on) or ended its channel skill. */
export interface ChannelMsg { t: 'channel'; id: number; skill: string; on: boolean }
/** S->C player: who an actor is. `summon` is set while summoned; `style` is then still the infantry style. */
export interface PlayerMeta {
  name: string; team: number; kind: number; style?: string; summon?: string; offline?: boolean; bot?: boolean;
  /** the nation (-1 none: a ticketless join, a battle room) */
  nation?: number;
}
/** Reads a `player` message. While summoned the style is the infantry one and must not pick the rig: it is dropped. */
export function readPlayerMeta(m: { [k: string]: unknown }): PlayerMeta {
  const summon = (m.summon as string) || undefined;
  return {
    name: m.name as string, team: m.team as number, kind: m.kind as number,
    style: summon ? undefined : (m.style as string) || undefined,
    summon, offline: !!m.offline,
    bot: !!m.bot,
    nation: Number.isInteger(m.nation) ? (m.nation as number) : -1,
  };
}

export interface TradeOfferMsg { t: 'tradeOffer'; req: string; from: number; n: number }
export interface TradeAnswerMsg { t: 'tradeAnswer'; req: string; to: number; ok: boolean; code?: string }
export interface ItemResultMsg { t: 'itemResult'; seq: number; id: string; ok: boolean; code?: string; lockUntilMs?: number }
export interface TowerShotMsg { t: 'towerShot'; id: number; dst: number; amount: number; hit: boolean }

/** C->S commands after join. */
export type ClientCommand =
  | { t: 'loadout'; style: string; skills: string[] }
  | { t: 'build'; req: string; type: string; x: number; z: number; rot: number }
  | { t: 'trade'; req: string; to: number; n: number }
  | { t: 'tradeAccept' | 'tradeDecline'; req: string; from?: number }
  | { t: 'warehouse'; req: string; n: number; deposit: boolean }
  | { t: 'item'; seq: number; id: string }
  | { t: 'summon'; req: string; id: string }
  | { t: 'unsummon'; req: string }
  | { t: 'tut'; op: 'skip' | 'goto' | 'quit'; ch?: number }
  | { t: 'range'; op: 'pw' | 'reset' | 'meter' | 'quit'; on?: boolean }
  /** team radio (radio/radio.ts): relayed to our team only */
  | { t: 'radio'; line: string; voice: string };

/** request ids unique across reconnects (the server keeps a player's request window over a rejoin) */
let reqCounter = 0;
export const newReq = (p: string): string => `${p}${Date.now().toString(36)}${(++reqCounter).toString(36)}`;
/** A summon request; every call makes a new req (a resend with the same req would get the old result back). */
export const summonCmd = (id: string): { t: 'summon'; req: string; id: string } => ({ t: 'summon', req: newReq('s'), id });
export const unsummonCmd = (): { t: 'unsummon'; req: string } => ({ t: 'unsummon', req: newReq('u') });

/** A boxes message as the 7-float boxes simSetBoxes takes (same order as the server's World.Boxes). */
export function boxesForSim(m: BoxesMsg): Float32Array {
  const out = new Float32Array(m.boxes.length * 7);
  m.boxes.forEach((b, i) => out.set([...b.min, ...b.max, b.id], i * 7));
  return out;
}
