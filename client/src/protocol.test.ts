import { describe, expect, it } from 'vitest';
import { MSG_SNAPW, SnapDecoder, SNAP_ENT_SIZE, SNAP_HP_FULL, SNAP_MAX_ENTITIES, SNAP_STATUS_BITS, boxesForSim, decodeSnapshot, encodeInputs, encodeSnapshot, encodeSnapshotW, hpShare, windowOrigin } from './protocol';
import { readFileSync } from 'node:fs';

interface SnapFx {
  size: number; bytes: number[]; tick: number; ackSeq: number;
  self: { ID: number; Body: number[]; HP: number; MaxHP: number; Pw: number; MaxPw: number; State: number; StatusBits: number; ModFlags: number; SpeedMul: number; HorseHP: number; HorseMaxHP: number; HorseFlags: number; HorseWait: number };
  entities: { ID: number; Team: number; Kind: number; X: number; Y: number; Z: number; Yaw: number; HP: number; State: number; Flags: number; StatusBits: number }[];
}
interface SnapDFx {
  size: number;
  datagrams: { Bytes: number[]; Tick: number; AckSeq: number; NoSelf: boolean; Self: SnapFx['self']; Entities: SnapFx['entities'] }[];
}
/** written by go test ./sim (TestWriteSnapDFixture) */
const snapDFx: SnapDFx = JSON.parse(readFileSync(new URL('./testdata/snapd-fixture.json', import.meta.url), 'utf8'));
/** written by go test ./sim (TestWriteSnapFixture) */
const snapFx: SnapFx = JSON.parse(readFileSync(new URL('./testdata/snap-fixture.json', import.meta.url), 'utf8'));

describe('protocol', () => {
  it('encodes the last 4 input records like sim.EncodeInputs', () => {
    const recs = [1, 2, 3, 4, 5].map((seq) => ({ seq, buttons: 256 | seq, yaw: 0.5, pitch: -0.25, slot: 3, gx: 12.5, gz: -1 }));
    const v = new DataView(encodeInputs(recs));
    expect(v.byteLength).toBe(2 + 4 * 23);
    expect([v.getUint8(0), v.getUint8(1)]).toEqual([1, 4]);
    expect(v.getUint32(2, true)).toBe(2);
    const o = 2 + 3 * 23;
    expect([v.getUint32(o, true), v.getUint16(o + 4, true), v.getFloat32(o + 6, true), v.getFloat32(o + 10, true), v.getUint8(o + 14), v.getFloat32(o + 15, true), v.getFloat32(o + 19, true)])
      .toEqual([5, 261, 0.5, -0.25, 3, 12.5, -1]);
  });

  it('decodes the Go-encoded fixture snapshot (sim TestWriteSnapFixture) and re-encodes it byte for byte', () => {
    const buf = new Uint8Array(snapFx.bytes).buffer;
    const s = decodeSnapshot(buf, snapFx.size)!;
    expect([s.tick, s.ackSeq]).toEqual([snapFx.tick, snapFx.ackSeq]);
    const fs = snapFx.self;
    expect({ ...s.self, body: Array.from(s.self.body) }).toEqual({
      id: fs.ID, body: fs.Body, hp: fs.HP, maxHp: fs.MaxHP, pw: fs.Pw, maxPw: fs.MaxPw, state: fs.State, statusBits: fs.StatusBits, modFlags: fs.ModFlags, speedMul: fs.SpeedMul,
      horseHp: fs.HorseHP, horseMaxHp: fs.HorseMaxHP, horseFlags: fs.HorseFlags, horseWait: fs.HorseWait / 10,
    });
    expect(s.entities.length).toBe(snapFx.entities.length);
    s.entities.forEach((e, i) => {
      const g = snapFx.entities[i];
      expect(e).toMatchObject({ id: g.ID, team: g.Team, kind: g.Kind, hp: g.HP, maxHp: SNAP_HP_FULL, state: g.State, flags: g.Flags, statusBits: g.StatusBits });
      expect(e.x).toBeCloseTo(g.X, 4);
      expect(e.y).toBeCloseTo(g.Y, 5);
      expect(e.z).toBeCloseTo(g.Z, 4);
      expect(e.yaw).toBeCloseTo((g.Yaw / 256) * Math.PI * 2, 9);
    });
    const again = new Uint8Array(encodeSnapshot(s.tick, s.ackSeq, s.self, s.entities, snapFx.size));
    expect(Array.from(again)).toEqual(snapFx.bytes);
    expect(decodeSnapshot(buf.slice(0, buf.byteLength - 1), snapFx.size)).toBeNull();
  });

  it('round-trips a full datagram of 61 entities within the grid steps', () => {
    const size = 800;
    const self = { id: 3, body: new Float32Array(15), hp: 1, maxHp: 2, pw: 3, maxPw: 4, state: 5, statusBits: 6, modFlags: 7, speedMul: 1, horseHp: 9, horseMaxHp: 10, horseFlags: 3, horseWait: 2.5 };
    const ents = Array.from({ length: SNAP_MAX_ENTITIES }, (_, i) => ({
      id: 100 + i, team: i & 3, kind: (i >> 2) & 3, x: i * 12.3, y: 1.37 + i, z: size - i * 7.1, yaw: i * 0.1,
      hp: hpShare(i * 10, 640), state: i % 11, flags: i & 15, statusBits: (i * 0x7fff) & ((1 << SNAP_STATUS_BITS) - 1),
    }));
    const buf = encodeSnapshot(9, 8, self, ents, size);
    expect(SNAP_MAX_ENTITIES).toBe(61);
    expect(decodeSnapshot(buf, size)!.self).toMatchObject({ horseHp: 9, horseMaxHp: 10, horseFlags: 3, horseWait: 2.5 });
    expect(buf.byteLength).toBeLessThanOrEqual(1100);
    expect(1100 - buf.byteLength).toBeLessThan(SNAP_ENT_SIZE);
    const s = decodeSnapshot(buf, size)!;
    s.entities.forEach((e, i) => {
      const w = ents[i];
      expect(e).toMatchObject({ id: w.id, team: w.team, kind: w.kind, hp: w.hp, state: w.state, flags: w.flags, statusBits: w.statusBits });
      expect(Math.abs(e.x - w.x)).toBeLessThanOrEqual(size / 65535 / 2 + 1e-9);
      expect(Math.abs(e.z - w.z)).toBeLessThanOrEqual(size / 65535 / 2 + 1e-9);
      expect(Math.abs(e.y - w.y)).toBeLessThanOrEqual(1 / 512 + 1e-9);
      const dy = Math.abs(e.yaw - w.yaw) % (Math.PI * 2);
      expect(Math.min(dy, Math.PI * 2 - dy)).toBeLessThanOrEqual(Math.PI / 256 + 1e-9);
    });
  });

  it('hpShare: 0 only at 0 HP, full at max', () => {
    expect([hpShare(0, 1000), hpShare(-5, 1000), hpShare(1, 1000), hpShare(1000, 1000), hpShare(999, 1000), hpShare(500, 1000), hpShare(5, 0)]).toEqual([0, 0, 1, 255, 254, 128, 255]);
  });
});

import { modsFromSnapshot } from './protocol';
describe('snapshot mods', () => {
  it('maps modFlags/speedMul to the prediction Mods', () => {
    expect(modsFromSnapshot({ modFlags: 0, speedMul: 1 })).toEqual({ speedMul: 1, rooted: false, noStep: false });
    expect(modsFromSnapshot({ modFlags: 1, speedMul: 0.75 })).toEqual({ speedMul: 0.75, rooted: true, noStep: false });
    expect(modsFromSnapshot({ modFlags: 2 | 4, speedMul: 1 })).toEqual({ speedMul: 1, rooted: false, noStep: true });
  });
});

describe('boxes message', () => {
  it('keeps the float32 coordinates exactly', () => {
    const f = Math.fround(0.1), g = Math.fround(123.456);
    const m = JSON.parse(JSON.stringify({ t: 'boxes', boxes: [{ min: [f, 0, -g], max: [g, 3.5, f], id: 7 }] }));
    const a = boxesForSim(m);
    expect(Array.from(a.subarray(0, 6))).toEqual([f, 0, -g, g, 3.5, f]);
    expect(a[6]).toBe(7);
  });
});

import { Kind, St, isPlayerKind, readPlayerMeta, summonCmd, unsummonCmd } from './protocol';
describe('summon on the wire', () => {
  it('reads kind 3 team 1 from the entity word', () => {
    const self = { id: 1, body: new Float32Array(15), hp: 0, maxHp: 0, pw: 0, maxPw: 0, state: 0, statusBits: 0, modFlags: 0, speedMul: 1, horseHp: 0, horseMaxHp: 0, horseFlags: 0, horseWait: 0 };
    const buf = encodeSnapshot(1, 0, self, [{ id: 5, team: 1, kind: 3, x: 0, y: 0, z: 0, yaw: 0, hp: 1, state: 0, flags: 0, statusBits: 0 }], 250);
    const e = decodeSnapshot(buf, 250)!.entities[0];
    expect([e.kind, e.team]).toEqual([Kind.Summon, 1]);
    expect(isPlayerKind(e.kind)).toBe(true);
  });
  it('isPlayerKind: infantry and summon only', () => {
    expect([0, 1, 2, 3].map(isPlayerKind)).toEqual([true, false, false, true]);
    expect(St.Unsummon).toBe(10);
  });
  it('player message: style is ignored while summoned', () => {
    const base = { t: 'player', id: 3, name: 'a', team: 1, style: 'blade' };
    expect(readPlayerMeta({ ...base, kind: 0 })).toMatchObject({ kind: 0, style: 'blade', summon: undefined });
    expect(readPlayerMeta({ ...base, kind: 3, summon: 'cavalier' })).toMatchObject({ kind: 3, style: undefined, summon: 'cavalier' });
  });
  it('reads the bot flag of a player message', () => {
    const m = readPlayerMeta({ t: 'player', id: 4, name: 'x', team: 0, kind: 0, style: 'ranger', bot: true });
    expect(m.bot).toBe(true);
    const n = readPlayerMeta({ t: 'player', id: 4, name: 'x', team: 0, kind: 0, style: 'ranger' });
    expect(n.bot).toBe(false);
  });
  it('every summon request gets a new req', () => {
    const a = summonCmd('cavalier'), b = summonCmd('cavalier');
    expect(a).toMatchObject({ t: 'summon', id: 'cavalier' });
    expect(a.req).not.toBe(b.req);
    expect(unsummonCmd().req).not.toBe(unsummonCmd().req);
  });
});

interface SnapWFx extends Omit<SnapFx, 'size' | 'entities'> {
  winX: number; winZ: number;
  entities: (SnapFx['entities'][number] & { InX: number; InY: number; InZ: number })[];
}
/** written by go test ./sim (TestWriteSnapWFixture) */
const snapWFx: SnapWFx = JSON.parse(readFileSync(new URL('./testdata/snapw-fixture.json', import.meta.url), 'utf8'));

describe('windowed snapshot (MsgSnapW, world channels)', () => {
  it('decodes the Go-encoded fixture to world metres exactly as Go does, and re-encodes it byte for byte', () => {
    const buf = new Uint8Array(snapWFx.bytes).buffer;
    expect(snapWFx.bytes[0]).toBe(MSG_SNAPW);
    const s = decodeSnapshot(buf, 0)!;
    expect(s).not.toBeNull();
    expect([s.tick, s.ackSeq, s.win]).toEqual([snapWFx.tick, snapWFx.ackSeq, { x: snapWFx.winX, z: snapWFx.winZ }]);
    expect(Array.from(s.self.body)).toEqual(snapWFx.self.Body);
    expect(s.self.speedMul).toBe(snapWFx.self.SpeedMul);
    expect(s.entities.length).toBe(snapWFx.entities.length);
    s.entities.forEach((e, i) => {
      const g = snapWFx.entities[i];
      expect(e).toMatchObject({ id: g.ID, team: g.Team, kind: g.Kind, hp: g.HP, state: g.State, flags: g.Flags, statusBits: g.StatusBits });
      expect([Math.fround(e.x), Math.fround(e.y), Math.fround(e.z)]).toEqual([g.X, g.Y, g.Z].map(Math.fround)); // Go's float32 values (JSON: the shortest float32 text)
      expect(e.x).toBeGreaterThan(9900); // x ≈ 10 000 m
      expect(Math.abs(e.x - Math.fround(g.InX))).toBeLessThanOrEqual(1 / 256 + 1e-4);
      expect(Math.abs(e.z - Math.fround(g.InZ))).toBeLessThanOrEqual(1 / 256 + 1e-4);
      expect(Math.abs(e.y - Math.fround(g.InY))).toBeLessThanOrEqual(1 / 128);
    });
    const again = new Uint8Array(encodeSnapshotW(s.tick, s.ackSeq, s.self, s.entities, s.win!));
    expect(Array.from(again)).toEqual(snapWFx.bytes);
    expect(decodeSnapshot(buf.slice(0, buf.byteLength - 1), 0)).toBeNull();
  });

  it('round-trips x ≈ 10 000 m within 3.9 mm and y -16..352 within 7.8 mm', () => {
    const vx = 10000, vz = 6100;
    const win = { x: windowOrigin(vx), z: windowOrigin(vz) };
    expect(win).toEqual({ x: 152, z: 91 });
    const self = { id: 3, body: new Float32Array(15), hp: 1, maxHp: 2, pw: 3, maxPw: 4, state: 5, statusBits: 6, modFlags: 7, speedMul: 1, horseHp: 9, horseMaxHp: 10, horseFlags: 3, horseWait: 2.5 };
    const ents = Array.from({ length: SNAP_MAX_ENTITIES }, (_, i) => ({
      id: i + 1, team: i & 3, kind: (i >> 2) & 3,
      x: vx - 90 + (i * 2.9137) % 180, z: vz - 90 + (i * 7.31) % 180, y: -16 + (i * 6.0173) % 368,
      yaw: 0, hp: 255, state: 0, flags: 0, statusBits: 0,
    }));
    const s = decodeSnapshot(encodeSnapshotW(1, 2, self, ents, win), 0)!;
    s.entities.forEach((e, i) => {
      expect(Math.abs(e.x - ents[i].x)).toBeLessThanOrEqual(1 / 256 + 1e-9);
      expect(Math.abs(e.z - ents[i].z)).toBeLessThanOrEqual(1 / 256 + 1e-9);
      expect(Math.abs(e.y - ents[i].y)).toBeLessThanOrEqual(1 / 128);
    });
    expect([windowOrigin(0), windowOrigin(255), windowOrigin(320), windowOrigin(-5)]).toEqual([0, 0, 1, 0]);
    // a war snapshot carries no window
    expect(decodeSnapshot(encodeSnapshot(1, 2, self, ents.slice(0, 2), 400), 400)!.win).toBeUndefined();
  });

  it('decodes the Go-encoded delta session (sim TestWriteSnapDFixture) in order, exactly as Go does', () => {
    const dec = new SnapDecoder();
    expect(snapDFx.datagrams.length).toBe(4);
    for (const d of snapDFx.datagrams) {
      const s = dec.decode(new Uint8Array(d.Bytes).buffer, snapDFx.size)!;
      expect(s).not.toBeNull();
      expect([s.tick, s.ackSeq, !!s.noSelf]).toEqual([d.Tick, d.AckSeq, d.NoSelf]);
      const fs = d.Self;
      expect({ ...s.self, body: Array.from(s.self.body) }).toEqual({
        id: fs.ID, body: fs.Body.map(Math.fround), hp: fs.HP, maxHp: fs.MaxHP, pw: fs.Pw, maxPw: fs.MaxPw, state: fs.State, statusBits: fs.StatusBits, modFlags: fs.ModFlags, speedMul: Math.fround(fs.SpeedMul),
        horseHp: fs.HorseHP, horseMaxHp: fs.HorseMaxHP, horseFlags: fs.HorseFlags, horseWait: fs.HorseWait / 10,
      });
      expect(s.entities.map((e) => e.id)).toEqual(d.Entities.map((g) => g.ID));
      s.entities.forEach((e, i) => {
        const g = d.Entities[i];
        expect(e).toMatchObject({ team: g.Team, kind: g.Kind, hp: g.HP, maxHp: SNAP_HP_FULL, state: g.State, flags: g.Flags, statusBits: g.StatusBits });
        expect(Math.fround(e.x)).toBe(Math.fround(g.X));
        expect(Math.fround(e.y)).toBe(Math.fround(g.Y));
        expect(Math.fround(e.z)).toBe(Math.fround(g.Z));
        expect(e.yaw).toBeCloseTo((g.Yaw / 256) * Math.PI * 2, 9);
      });
    }
    expect(dec.missing).toBe(0);
  });

  it('rejects a truncated or padded MsgSnapD, and counts deltas without a base', () => {
    const first = new Uint8Array(snapDFx.datagrams[0].Bytes);
    for (let n = 0; n < first.length; n++) expect(new SnapDecoder().decode(first.slice(0, n).buffer, snapDFx.size)).toBeNull();
    const pad = new Uint8Array(first.length + 1);
    pad.set(first);
    expect(new SnapDecoder().decode(pad.buffer, snapDFx.size)).toBeNull();
    // the third datagram is a delta: alone, its self and its records have no base
    const lone = new SnapDecoder();
    const s = lone.decode(new Uint8Array(snapDFx.datagrams[2].Bytes).buffer, snapDFx.size)!;
    expect(s.entities.length).toBe(0);
    expect(lone.missing).toBeGreaterThan(0);
    // random bytes never throw
    let seed = 1;
    const rnd = (): number => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    for (let i = 0; i < 5000; i++) {
      const x = new Uint8Array(Math.floor(rnd() * 80));
      for (let k = 0; k < x.length; k++) x[k] = Math.floor(rnd() * 256);
      if (x.length) x[0] = 4;
      expect(() => new SnapDecoder().decode(x.buffer, 520)).not.toThrow();
    }
  });
});

