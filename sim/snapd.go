package sim

import (
	"encoding/binary"
	"errors"
	"math"
)

// Compact snapshot (MsgSnapD, perf-net): the war server's snapshot. The
// rules of MsgSnap (one tick may take several datagrams, the entities of a
// tick are disjoint, a lost one is superseded) hold; the layout changes.
//
//	MsgSnapD : u8 type(=4) | uvarint tick | uvarint ackSeq | u8 hflags
//	           | [SelfD if hflags&SnapDHasSelf] | u16 n | n x EntRec
//
// Every field of the self block and of an entity record is sent only when
// it differs from a base. There are two modes, chosen by the server per
// session:
//
//   - key mode (unreliable transports: WebTransport datagrams, in-process
//     bots): the base is the zero state, every datagram carries the self
//     block and every entity record is full. Each datagram decodes on its
//     own (DecodeSnapshot).
//   - delta mode (reliable, ordered transports: the WebSocket): the base of
//     the self block is the previous self block (hflags SnapDSelfDelta) and
//     the base of an entity record is the last record of that entity this
//     session got, unless the record is full. Only the first datagram of a
//     tick carries the self block (a later one: hflags without
//     SnapDHasSelf; the self of the decoder stays). The first self block
//     of a session and the first record of an entity in a session are
//     full; a record is full again when its base is more than SnapDBaseTicks
//     old, and at least every SnapDRefreshTicks. When the server had to
//     drop a datagram of the session it starts over (everything full). A
//     decoder keeps a base at least SnapDBaseTicks (SnapDecoder: 2x).
//
// SelfD: uvarint mask, then each field i with bit i set, in index order,
// little-endian, of selfWidth[i] bytes (raw: f32 bits; bools 0/1; ints):
//
//	 0 X  1 Y  2 Z  3 VY  4 Yaw (f32)  5 OnGround (u8)  6 Pw (u16)
//	 7 HP (u16)  8 State (u8)  9 StepMs 10 StepDirX 11 StepDirZ (f32)  12 Crouch (u8)
//	13 PrevButtons (u16)  14 Mounted (u8)  15 RideV 16 RideYaw 17 HopWaitMs (f32)
//	18 StatusBits (u32)  19 ModFlags (u8)  20 SpeedMul (f32, base 1 in key mode)
//	21 MaxHP 22 MaxPw 23 HorseHP 24 HorseMaxHP (u16)  25 HorseFlags (u8)
//	26 HorseWait (u16, 1/10 s)  27 ID (u32)
//	28 StaminaUsed 29 StaminaWaitMs (f32)  30 Winded (u8)
//
// (the Body fields keep their exact f32 values: prediction restarts from
// them). EntRec: uvarint id gap (records sorted by ascending id; the first
// gap is from 0) | u8 mask | fields in mask bit order:
//
//	EntRFull    the base is the zero state (else the entity's last record)
//	EntRPos     position: with EntRPosAbs u16 x | u16 z | u16 y (the MsgSnap
//	            grids), else i8 dx | i8 dz | i8 dy in grid steps from the base
//	EntRYaw     u8 yaw    EntRHP u8 hp share    EntRSF u8 state | flags<<4
//	EntRStatus  u24 status bits (SnapStatusBits)
//	EntRKT      u8 team | kind<<2
//
// A record with mask 0 says "unchanged" (2 bytes): the body is still in
// view and the client gets its sample at this tick.
const (
	MsgSnapD = 4

	SnapDHasSelf   = 1
	SnapDSelfDelta = 2

	EntRFull   = 0x01
	EntRPos    = 0x02
	EntRPosAbs = 0x04
	EntRYaw    = 0x08
	EntRHP     = 0x10
	EntRSF     = 0x20
	EntRStatus = 0x40
	EntRKT     = 0x80

	// SnapDMaxDatagramsKey / Delta: the most datagrams of one tick per client.
	SnapDMaxDatagramsKey   = 2
	SnapDMaxDatagramsDelta = 4
	// SnapDBaseTicks: a delta record's base is at most this many ticks old.
	SnapDBaseTicks = 60
	// SnapDRefreshTicks: delta mode sends an entity full at least this often.
	SnapDRefreshTicks = 90
	// SnapDRecMax is the longest entity record.
	SnapDRecMax = binary.MaxVarintLen32 + 1 + 6 + 1 + 1 + 1 + 3 + 1
	// snapDHeadMax: the longest header with the self block and the count.
	snapDHeadMax = 1 + 2*binary.MaxVarintLen32 + 1 + binary.MaxVarintLen32 + 4*snapSelfFields + 2

	snapSelfFields = 31
)

var selfWidth = [snapSelfFields]uint8{4, 4, 4, 4, 4, 1, 2, 2, 1, 4, 4, 4, 1, 2, 1, 4, 4, 4, 4, 1, 4, 2, 2, 2, 2, 1, 2, 4, 4, 4, 1}

// selfKeyBase is the key mode base of the self block: zero, speedMul 1.
var selfKeyBase = func() (r [snapSelfFields]uint32) {
	r[20] = math.Float32bits(1)
	return
}()

func b2u(v bool) uint32 {
	if v {
		return 1
	}
	return 0
}

func selfRaw(s *SnapSelf) (r [snapSelfFields]uint32) {
	f, b := math.Float32bits, s.Body
	r[0], r[1], r[2], r[3], r[4] = f(b[0]), f(b[1]), f(b[2]), f(b[3]), f(b[4])
	r[5], r[6], r[7], r[8] = b2u(b[5] != 0), uint32(s.Pw), uint32(s.HP), uint32(s.State)
	r[9], r[10], r[11], r[12] = f(b[6]), f(b[7]), f(b[8]), b2u(b[9] != 0)
	r[13], r[14], r[15], r[16], r[17] = uint32(uint16(b[10])), b2u(b[11] != 0), f(b[12]), f(b[13]), f(b[14])
	r[18], r[19], r[20] = s.StatusBits, uint32(s.ModFlags), f(s.SpeedMul)
	r[21], r[22], r[23], r[24] = uint32(s.MaxHP), uint32(s.MaxPw), uint32(s.HorseHP), uint32(s.HorseMaxHP)
	r[25], r[26], r[27] = uint32(s.HorseFlags), uint32(s.HorseWait), s.ID
	r[28], r[29], r[30] = f(b[15]), f(b[16]), b2u(b[17] != 0)
	return r
}

func selfFromRaw(r *[snapSelfFields]uint32) SnapSelf {
	f := math.Float32frombits
	var s SnapSelf
	s.Body = [BodyStateLen]float32{f(r[0]), f(r[1]), f(r[2]), f(r[3]), f(r[4]), float32(r[5]), f(r[9]), f(r[10]), f(r[11]), float32(r[12]),
		float32(r[13]), float32(r[14]), f(r[15]), f(r[16]), f(r[17]), f(r[28]), f(r[29]), float32(r[30])}
	s.Pw, s.HP, s.State = uint16(r[6]), uint16(r[7]), uint8(r[8])
	s.StatusBits, s.ModFlags, s.SpeedMul = r[18], uint8(r[19]), f(r[20])
	s.MaxHP, s.MaxPw, s.HorseHP, s.HorseMaxHP = uint16(r[21]), uint16(r[22]), uint16(r[23]), uint16(r[24])
	s.HorseFlags, s.HorseWait, s.ID = uint8(r[25]), uint16(r[26]), r[27]
	return s
}

// EntQ is an entity as it is on the wire: the MsgSnap grids.
type EntQ struct {
	X, Z, Y uint16
	Yaw, HP uint8
	SF      uint8 // state | flags<<4
	KT      uint8 // team | kind<<2
	Status  uint32
}

// QuantEntity quantizes e for a map of the given size.
func QuantEntity(e *SnapEntity, size float32) EntQ {
	return EntQ{X: QuantPos(e.X, size), Z: QuantPos(e.Z, size), Y: QuantY(e.Y), Yaw: e.Yaw, HP: e.HP,
		SF: e.State&15 | (e.Flags&15)<<4, KT: e.KindTeam & 15, Status: e.StatusBits & (1<<SnapStatusBits - 1)}
}

// Entity is q as a decoded SnapEntity.
func (q EntQ) Entity(id uint32, size float32) SnapEntity {
	return SnapEntity{ID: id, KindTeam: q.KT, X: PosOf(q.X, size), Y: YOf(q.Y), Z: PosOf(q.Z, size), Yaw: q.Yaw, HP: q.HP,
		State: q.SF & 15, Flags: q.SF >> 4, StatusBits: q.Status}
}

func d8(a, b uint16) (int, bool) {
	d := int(a) - int(b)
	return d, d >= -128 && d <= 127
}

// entMask is the record mask of q against base.
func entMask(q, base EntQ, full bool) uint8 {
	var m uint8
	if full {
		m |= EntRFull
	}
	if q.X != base.X || q.Z != base.Z || q.Y != base.Y {
		m |= EntRPos
		_, okx := d8(q.X, base.X)
		_, okz := d8(q.Z, base.Z)
		_, oky := d8(q.Y, base.Y)
		if full || !okx || !okz || !oky {
			m |= EntRPosAbs
		}
	}
	if q.Yaw != base.Yaw {
		m |= EntRYaw
	}
	if q.HP != base.HP {
		m |= EntRHP
	}
	if q.SF != base.SF {
		m |= EntRSF
	}
	if q.Status != base.Status {
		m |= EntRStatus
	}
	if q.KT != base.KT {
		m |= EntRKT
	}
	return m
}

func entFieldsLen(m uint8) int {
	n := 1 // mask
	if m&EntRPos != 0 {
		n += 3
		if m&EntRPosAbs != 0 {
			n += 3
		}
	}
	for _, b := range []uint8{EntRYaw, EntRHP, EntRSF, EntRKT} {
		if m&b != 0 {
			n++
		}
	}
	if m&EntRStatus != 0 {
		n += 3
	}
	return n
}

func uvarintLen(v uint64) int {
	n := 1
	for v >= 0x80 {
		v >>= 7
		n++
	}
	return n
}

type encBase struct {
	q          EntQ
	sent, full uint32
}

// SnapEncoder writes one session's MsgSnapD datagrams and keeps its bases.
type SnapEncoder struct {
	// Delta: delta mode (a reliable, ordered transport); else key mode.
	Delta  bool
	self   [snapSelfFields]uint32
	selfOK bool
	base   map[uint32]encBase
}

// NewSnapEncoder makes an encoder in delta or key mode.
func NewSnapEncoder(delta bool) *SnapEncoder {
	return &SnapEncoder{Delta: delta, base: map[uint32]encBase{}}
}

// MaxDatagrams is the most datagrams of one tick in this mode.
func (e *SnapEncoder) MaxDatagrams() int {
	if e.Delta {
		return SnapDMaxDatagramsDelta
	}
	return SnapDMaxDatagramsKey
}

// SelfEvery reports whether every datagram of a tick carries the self block.
func (e *SnapEncoder) SelfEvery() bool { return !e.Delta }

// Reset forgets every base: the next self block and records are full
// (after a datagram of the session was dropped).
func (e *SnapEncoder) Reset() {
	e.selfOK = false
	clear(e.base)
}

// Prune forgets the bases too old to be used at tick.
func (e *SnapEncoder) Prune(tick uint32) {
	for id, b := range e.base {
		if tick-b.sent > SnapDBaseTicks {
			delete(e.base, id)
		}
	}
}

// AppendHead appends a datagram header, with the self block s when s is
// not nil, and a zero entity count; countAt is where the count goes
// (SetCount).
func (e *SnapEncoder) AppendHead(dst []byte, tick, ackSeq uint32, s *SnapSelf) (out []byte, countAt int) {
	dst = append(dst, MsgSnapD)
	dst = binary.AppendUvarint(dst, uint64(tick))
	dst = binary.AppendUvarint(dst, uint64(ackSeq))
	if s == nil {
		dst = append(dst, 0, 0, 0)
		return dst, len(dst) - 2
	}
	raw := selfRaw(s)
	base, fl := &selfKeyBase, uint8(SnapDHasSelf)
	if e.Delta && e.selfOK {
		base, fl = &e.self, fl|SnapDSelfDelta
	}
	dst = append(dst, fl)
	var mask uint32
	for i := range raw {
		if raw[i] != base[i] {
			mask |= 1 << i
		}
	}
	dst = binary.AppendUvarint(dst, uint64(mask))
	for i := range raw {
		if mask&(1<<i) == 0 {
			continue
		}
		for k := uint8(0); k < selfWidth[i]; k++ {
			dst = append(dst, byte(raw[i]>>(8*k)))
		}
	}
	if e.Delta {
		e.self, e.selfOK = raw, true
	}
	dst = append(dst, 0, 0)
	return dst, len(dst) - 2
}

// SetCount writes the entity count n of the datagram b at countAt.
func SetCount(b []byte, countAt, n int) { le.PutUint16(b[countAt:], uint16(n)) }

// plan is the base and mask of id's record at tick.
func (e *SnapEncoder) plan(id uint32, q EntQ, tick uint32) (base EntQ, mask uint8) {
	b, ok := e.base[id]
	full := !e.Delta || !ok || tick-b.sent > SnapDBaseTicks || tick-b.full >= SnapDRefreshTicks
	if !full {
		base = b.q
	}
	return base, entMask(q, base, full)
}

// RecordLen is an upper bound of the length of id's record at tick (the
// id gap counted as the whole id).
func (e *SnapEncoder) RecordLen(id uint32, q EntQ, tick uint32) int {
	_, m := e.plan(id, q, tick)
	return uvarintLen(uint64(id)) + entFieldsLen(m)
}

// AppendEntity appends id's record (prevID: the previous record's id in
// this datagram, 0 for the first; ids ascend) and makes q its base.
func (e *SnapEncoder) AppendEntity(dst []byte, prevID, id uint32, q EntQ, tick uint32) []byte {
	base, m := e.plan(id, q, tick)
	dst = binary.AppendUvarint(dst, uint64(id-prevID))
	dst = append(dst, m)
	if m&EntRPos != 0 {
		if m&EntRPosAbs != 0 {
			dst = le.AppendUint16(dst, q.X)
			dst = le.AppendUint16(dst, q.Z)
			dst = le.AppendUint16(dst, q.Y)
		} else {
			dx, _ := d8(q.X, base.X)
			dz, _ := d8(q.Z, base.Z)
			dy, _ := d8(q.Y, base.Y)
			dst = append(dst, byte(int8(dx)), byte(int8(dz)), byte(int8(dy)))
		}
	}
	if m&EntRYaw != 0 {
		dst = append(dst, q.Yaw)
	}
	if m&EntRHP != 0 {
		dst = append(dst, q.HP)
	}
	if m&EntRSF != 0 {
		dst = append(dst, q.SF)
	}
	if m&EntRStatus != 0 {
		dst = append(dst, byte(q.Status), byte(q.Status>>8), byte(q.Status>>16))
	}
	if m&EntRKT != 0 {
		dst = append(dst, q.KT)
	}
	if e.Delta {
		b := e.base[id]
		b.q, b.sent = q, tick
		if m&EntRFull != 0 {
			b.full = tick
		}
		e.base[id] = b
	}
	return dst
}

var ErrSnapBase = errors.New("sim: snapshot delta without its base")

type decBase struct {
	q    EntQ
	tick uint32
}

// SnapDecoder decodes one session's snapshots in arrival order (MsgSnapD
// in either mode, and MsgSnap/MsgSnapW).
type SnapDecoder struct {
	self   [snapSelfFields]uint32
	selfOK bool
	base   map[uint32]decBase
	// Missing counts delta records whose base was unknown (skipped) and
	// delta self blocks without a previous one: a broken session.
	Missing int
	strict  bool // DecodeSnapshot: a missing base is an error
	n       int
}

// Decode parses one datagram; size is the map size (welcome mapInfo.size).
func (d *SnapDecoder) Decode(b []byte, size float32) (*Snapshot, error) {
	if len(b) == 0 || b[0] != MsgSnapD {
		return DecodeSnapshot(b, size)
	}
	r := snapReader{b: b, o: 1}
	s := &Snapshot{Tick: uint32(r.uvarint()), AckSeq: uint32(r.uvarint())}
	fl := r.u8()
	if fl&SnapDHasSelf != 0 {
		raw := selfKeyBase
		if fl&SnapDSelfDelta != 0 {
			if !d.selfOK {
				if d.strict {
					return nil, ErrSnapBase
				}
				d.Missing++
			} else {
				raw = d.self
			}
		}
		mask := r.uvarint()
		if mask>>snapSelfFields != 0 {
			return nil, ErrBadSnap
		}
		for i := range raw {
			if mask&(1<<i) == 0 {
				continue
			}
			var v uint32
			for k := uint8(0); k < selfWidth[i]; k++ {
				v |= uint32(r.u8()) << (8 * k)
			}
			raw[i] = v
		}
		if r.bad {
			return nil, ErrBadSnap
		}
		d.self, d.selfOK = raw, true
		s.Self = selfFromRaw(&raw)
	} else {
		s.NoSelf = true
		if d.selfOK {
			s.Self = selfFromRaw(&d.self)
		}
	}
	n := int(r.u16())
	if r.bad || n > len(b) {
		return nil, ErrBadSnap
	}
	if d.base == nil {
		d.base = map[uint32]decBase{}
	}
	s.Entities = make([]SnapEntity, 0, n)
	var id uint32
	for i := 0; i < n; i++ {
		id += uint32(r.uvarint())
		m := r.u8()
		var base EntQ
		missing := false
		if m&EntRFull == 0 {
			if x, ok := d.base[id]; ok {
				base = x.q
			} else {
				missing = true
			}
		}
		q := base
		if m&EntRPos != 0 {
			if m&EntRPosAbs != 0 {
				q.X, q.Z, q.Y = r.u16(), r.u16(), r.u16()
			} else {
				q.X = uint16(int(base.X) + int(int8(r.u8())))
				q.Z = uint16(int(base.Z) + int(int8(r.u8())))
				q.Y = uint16(int(base.Y) + int(int8(r.u8())))
			}
		}
		if m&EntRYaw != 0 {
			q.Yaw = r.u8()
		}
		if m&EntRHP != 0 {
			q.HP = r.u8()
		}
		if m&EntRSF != 0 {
			q.SF = r.u8()
		}
		if m&EntRStatus != 0 {
			q.Status = uint32(r.u8()) | uint32(r.u8())<<8 | uint32(r.u8())<<16
		}
		if m&EntRKT != 0 {
			q.KT = r.u8()
		}
		if r.bad {
			return nil, ErrBadSnap
		}
		if missing {
			if d.strict {
				return nil, ErrSnapBase
			}
			d.Missing++
			continue
		}
		d.base[id] = decBase{q, s.Tick}
		s.Entities = append(s.Entities, q.Entity(id, size))
	}
	if r.o != len(b) {
		return nil, ErrBadSnap
	}
	if d.n++; d.n%256 == 0 {
		for k, x := range d.base {
			if s.Tick-x.tick > 2*SnapDBaseTicks && s.Tick > x.tick {
				delete(d.base, k)
			}
		}
	}
	return s, nil
}

type snapReader struct {
	b   []byte
	o   int
	bad bool
}

func (r *snapReader) u8() uint8 {
	if r.o >= len(r.b) {
		r.bad = true
		return 0
	}
	v := r.b[r.o]
	r.o++
	return v
}

func (r *snapReader) u16() uint16 {
	if r.o+2 > len(r.b) {
		r.bad = true
		r.o = len(r.b)
		return 0
	}
	v := le.Uint16(r.b[r.o:])
	r.o += 2
	return v
}

func (r *snapReader) uvarint() uint64 {
	if r.o >= len(r.b) {
		r.bad = true
		return 0
	}
	v, k := binary.Uvarint(r.b[r.o:])
	if k <= 0 || v > math.MaxUint32 {
		r.bad = true
		r.o = len(r.b)
		return 0
	}
	r.o += k
	return v
}

// SnapCount is the entity count of a MsgSnap, MsgSnapW or MsgSnapD
// datagram (ok false if b is not one), for counters.
func SnapCount(b []byte) (int, bool) {
	if len(b) == 0 {
		return 0, false
	}
	switch b[0] {
	case MsgSnap, MsgSnapW:
		head := SnapHeaderSize
		if b[0] == MsgSnapW {
			head = SnapWHeaderSize
		}
		if len(b) <= head+SnapSelfSize {
			return 0, false
		}
		return int(b[head+SnapSelfSize]), true
	case MsgSnapD:
		r := snapReader{b: b, o: 1}
		r.uvarint()
		r.uvarint()
		if r.u8()&SnapDHasSelf != 0 {
			mask := r.uvarint()
			for i := 0; i < snapSelfFields; i++ {
				if mask&(1<<i) != 0 {
					r.o += int(selfWidth[i])
				}
			}
		}
		n := r.u16()
		return int(n), !r.bad
	}
	return 0, false
}
