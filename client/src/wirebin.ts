// Binary frames (FR_BINARY) of a session that joined with bin:1 (server/wirebin.go has the layout): the radar
// and the building list. The worker turns each into the JSON message it stands for ({t:'radar',...},
// {t:'buildings',list}), so the scene's handlers are the same for both.

export const BIN_RADAR = 1, BIN_BLD_FULL = 2, BIN_BLD_PATCH = 3;

export interface RadarEntryJ { id: number; x: number; z: number; s?: true; f?: true }
export interface BuildingJ {
  id: number; type: string; team: number; hp: number; maxHp: number; x: number; y: number; z: number;
  rot: number; done: boolean; doneAtMs: number; owner: number; seenAtMs?: number;
}

class Reader {
  o = 0;
  constructor(readonly b: Uint8Array) {}
  left(): number { return this.b.length - this.o; }
  /** an unsigned varint (exact up to 2^53) */
  uv(): number {
    let n = 0, mul = 1;
    for (let k = 0; k < 8; k++) {
      if (this.o >= this.b.length) throw new Error('wirebin: truncated');
      const c = this.b[this.o++];
      n += (c & 0x7f) * mul;
      if (c < 0x80) return n;
      mul *= 128;
    }
    throw new Error('wirebin: varint too long');
  }
  zz(): number {
    const u = this.uv();
    return u % 2 === 0 ? u / 2 : -(u + 1) / 2;
  }
  u8(): number {
    if (this.o >= this.b.length) throw new Error('wirebin: truncated');
    return this.b[this.o++];
  }
  float(): number {
    const w = this.uv();
    if (w % 2 === 0) {
      const z = w / 2;
      const k = z % 2 === 0 ? z / 2 : -(z + 1) / 2;
      return k / 64;
    }
    if (w !== 1 || this.left() < 8) throw new Error('wirebin: bad float');
    const v = new DataView(this.b.buffer, this.b.byteOffset + this.o, 8).getFloat64(0, true);
    this.o += 8;
    return v;
  }
  /** a count no larger than what min bytes per item allow */
  count(min: number): number {
    const n = this.uv();
    if (n > Math.floor(this.left() / min)) throw new Error('wirebin: bad count');
    return n;
  }
}

const utf8 = new TextDecoder('utf-8', { fatal: true });

/** a BIN_RADAR payload as the radar message; throws when it is malformed */
export function decodeRadarBin(p: Uint8Array): { t: 'radar'; full: boolean; list: RadarEntryJ[] } {
  if (p.length < 2 || p[0] !== BIN_RADAR || p[1] > 1) throw new Error('wirebin: bad radar');
  const r = new Reader(p);
  r.o = 2;
  const n = r.count(3);
  const list: RadarEntryJ[] = [];
  let id = 0;
  for (let i = 0; i < n; i++) {
    const h = r.uv();
    id += Math.floor(h / 4);
    if (id > 0xffffffff) throw new Error('wirebin: bad id');
    const e: RadarEntryJ = { id, x: r.zz() / 10, z: r.zz() / 10 };
    const fl = h % 4; // h may pass 2^32: no bit operators
    if (fl & 2) e.s = true;
    if (fl & 1) e.f = true;
    list.push(e);
  }
  if (r.left() !== 0) throw new Error('wirebin: trailing bytes');
  return { t: 'radar', full: p[1] === 1, list };
}

const emptyBld = (): BuildingJ => ({ id: 0, type: '', team: 0, hp: 0, maxHp: 0, x: 0, y: 0, z: 0, rot: 0, done: false, doneAtMs: 0, owner: 0 });

function readRecord(r: Reader, prev: number, base: BuildingJ): BuildingJ {
  const gap = r.uv();
  const m = r.uv();
  if (m >= 1 << 12) throw new Error('wirebin: bad mask');
  const x: BuildingJ = { ...base, id: prev + gap };
  if (x.id > 0xffffffff) throw new Error('wirebin: bad id');
  if (m & 1) {
    const n = r.count(1);
    x.type = utf8.decode(r.b.subarray(r.o, r.o + n));
    r.o += n;
  }
  if (m & 2) x.team = r.zz();
  if (m & 4) x.hp = r.zz();
  if (m & 8) x.maxHp = r.zz();
  if (m & 16) x.x = r.float();
  if (m & 32) x.y = r.float();
  if (m & 64) x.z = r.float();
  if (m & 128) x.rot = r.zz();
  if (m & 256) {
    const v = r.u8();
    if (v > 1) throw new Error('wirebin: bad bool');
    x.done = v === 1;
  }
  if (m & 512) x.doneAtMs = r.zz();
  if (m & 1024) {
    x.owner = r.uv();
    if (x.owner > 0xffffffff) throw new Error('wirebin: bad owner');
  }
  if (m & 2048) x.seenAtMs = r.zz();
  if (x.seenAtMs === 0) delete x.seenAtMs; // as the JSON (omitempty)
  return x;
}

/** a session's building list, kept from BIN_BLD_FULL / BIN_BLD_PATCH payloads */
export class BldState {
  private list: BuildingJ[] | null = null;

  /** applies one payload and returns the buildings message it stands for; throws when it is malformed */
  apply(p: Uint8Array): { t: 'buildings'; list: BuildingJ[] } {
    if (p.length < 1) throw new Error('wirebin: empty');
    const r = new Reader(p);
    r.o = 1;
    let out: BuildingJ[];
    if (p[0] === BIN_BLD_FULL) {
      const n = r.count(2);
      out = [];
      let id = 0;
      for (let i = 0; i < n; i++) {
        const x = readRecord(r, id, emptyBld());
        if (i > 0 && x.id <= id) throw new Error('wirebin: ids not rising');
        id = x.id;
        out.push(x);
      }
    } else if (p[0] === BIN_BLD_PATCH) {
      if (!this.list) throw new Error('wirebin: patch before a full list');
      const total = r.uv();
      const g = r.count(1);
      const gone = new Set<number>();
      let id = 0;
      for (let i = 0; i < g; i++) gone.add(id += r.uv());
      const byId = new Map<number, BuildingJ>();
      for (const x of this.list) if (!gone.has(x.id)) byId.set(x.id, x);
      const c = r.count(2);
      id = 0;
      for (let i = 0; i < c; i++) {
        const save = r.o;
        const nid = id + r.uv();
        r.o = save;
        const x = readRecord(r, id, byId.get(nid) ?? emptyBld());
        if (i > 0 && x.id <= id) throw new Error('wirebin: ids not rising');
        id = x.id;
        byId.set(x.id, x);
      }
      out = [...byId.values()].sort((a, b) => a.id - b.id);
      if (out.length !== total) throw new Error('wirebin: bad total');
    } else throw new Error('wirebin: not a building frame');
    if (r.left() !== 0) throw new Error('wirebin: trailing bytes');
    this.list = out;
    return { t: 'buildings', list: out.map((x) => ({ ...x })) };
  }

  /** a new session: the next list is a full one */
  reset(): void { this.list = null; }
}

/**
 * The JSON message a binary frame stands for (bld: the session's building list); throws when the payload is
 * malformed or of an unknown kind.
 */
export function decodeBinFrame(p: Uint8Array, bld: BldState): Record<string, unknown> {
  if (p.length > 0 && p[0] === BIN_RADAR) return decodeRadarBin(p);
  return bld.apply(p);
}

/**
 * The territory as the worker passes it on: a binary session (bin:1) gets patches
 * {t:'territory',grid,area,rowIdx,rowData} with only the changed run-length rows (server/wirebin.go
 * broadcastTerritory); this keeps the rows and returns the whole message {t,grid,area,rows}. A whole message is
 * kept and returned as it is; a patch without rows of that grid to apply to returns null (dropped).
 */
export class TerrRows {
  private rows: number[][] | null = null;

  take(m: Record<string, unknown>): Record<string, unknown> | null {
    if (Array.isArray(m.rows)) {
      this.rows = (m.rows as number[][]).slice();
      return m;
    }
    const idx = m.rowIdx, data = m.rowData, grid = m.grid;
    if (!this.rows || !Array.isArray(idx) || !Array.isArray(data) || idx.length !== data.length || grid !== this.rows.length) return null;
    const rows = this.rows.slice();
    for (let k = 0; k < idx.length; k++) {
      const j = idx[k];
      if (!Number.isInteger(j) || j < 0 || j >= rows.length || !Array.isArray(data[k])) return null;
      rows[j] = data[k] as number[];
    }
    this.rows = rows;
    const { rowIdx: _i, rowData: _d, ...rest } = m;
    return { ...rest, rows: rows.slice() };
  }

  reset(): void { this.rows = null; }
}
