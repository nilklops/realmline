package sim

import (
	"bytes"
	"encoding/json"
	"math"
	"math/rand"
	"os"
	"reflect"
	"sort"
	"testing"
)

const snapdSize = 520

func edgeSelf() SnapSelf {
	b := Body{X: 519.99, Y: -63.5, Z: 0, VY: float32(math.Copysign(0, -1)), Yaw: -3.14159, OnGround: true, StepMs: 1e-30, StepDirX: -1, StepDirZ: 1,
		Crouch: true, PrevButtons: 0xffff, Mounted: true, RideV: 12.5, RideYaw: 6.2831, HopWaitMs: 1e30}
	return SnapSelf{ID: 0xffffffff, Body: BodyState(&b), HP: 0xffff, MaxHP: 0xffff, Pw: 1, MaxPw: 0xffff, State: 255, StatusBits: 0xffffffff,
		ModFlags: 255, SpeedMul: 0, HorseHP: 0xffff, HorseMaxHP: 1, HorseFlags: 255, HorseWait: 0xffff}
}

func edgeEnts() []SnapEntity {
	return []SnapEntity{
		{ID: 0, KindTeam: 0, X: 0, Y: SnapYMin, Z: 0},
		{ID: 1, KindTeam: 15, X: snapdSize, Y: 191.99, Z: snapdSize, Yaw: 255, HP: 255, State: 15, Flags: 15, StatusBits: 1<<SnapStatusBits - 1},
		{ID: 2, KindTeam: 1 | 3<<2, X: 123.456, Y: 7.89, Z: 449.99, Yaw: QuantYaw8(1.2), HP: HPShare(640, 2730), State: 10, Flags: EntOnGround | EntStepping, StatusBits: 1<<19 | 1<<3},
		{ID: 1<<30 + 2, KindTeam: 2 << 2, X: 0.01, Y: -1.25, Z: 0.01, Yaw: 1, HP: 1, State: 9, Flags: EntCrouch},
		{ID: math.MaxUint32, KindTeam: 2, X: 260, Y: 0, Z: 260, Yaw: 128, HP: 0},
	}
}

// quantized is what a decoder must give back for e.
func quantized(e SnapEntity) SnapEntity {
	q := QuantEntity(&e, snapdSize)
	return q.Entity(e.ID, snapdSize)
}

func encodeTick(enc *SnapEncoder, tick, ack uint32, self *SnapSelf, ents []SnapEntity, perDgm int) [][]byte {
	var out [][]byte
	for start := 0; start == 0 || start < len(ents); start += perDgm {
		part := ents[start:min(len(ents), start+perDgm)]
		var s *SnapSelf
		if start == 0 || enc.SelfEvery() {
			s = self
		}
		b, at := enc.AppendHead(nil, tick, ack, s)
		var prev uint32
		for i := range part {
			b = enc.AppendEntity(b, prev, part[i].ID, QuantEntity(&part[i], snapdSize), tick)
			prev = part[i].ID
		}
		SetCount(b, at, len(part))
		out = append(out, b)
	}
	return out
}

func TestSnapDKeyRoundTrip(t *testing.T) {
	self := edgeSelf()
	ents := edgeEnts()
	enc := NewSnapEncoder(false)
	for _, b := range encodeTick(enc, 0xffffffff, 0x7fffffff, &self, ents, 64) {
		s, err := DecodeSnapshot(b, snapdSize) // key mode: stateless
		if err != nil {
			t.Fatal(err)
		}
		if s.Tick != 0xffffffff || s.AckSeq != 0x7fffffff || s.NoSelf {
			t.Fatalf("header %+v", s)
		}
		if s.Self != self {
			// -0 VY: compare bits
			for i := range s.Self.Body {
				if math.Float32bits(s.Self.Body[i]) != math.Float32bits(self.Body[i]) {
					t.Fatalf("body[%d] %v want %v", i, s.Self.Body[i], self.Body[i])
				}
			}
			a, w := s.Self, self
			a.Body, w.Body = [BodyStateLen]float32{}, [BodyStateLen]float32{}
			if a != w {
				t.Fatalf("self %+v want %+v", s.Self, self)
			}
		}
		if math.Float32bits(s.Self.Body[3]) != 1<<31 {
			t.Fatal("-0 lost")
		}
		if len(s.Entities) != len(ents) {
			t.Fatalf("%d entities", len(s.Entities))
		}
		for i := range ents {
			if s.Entities[i] != quantized(ents[i]) {
				t.Fatalf("entity %d: %+v want %+v", i, s.Entities[i], quantized(ents[i]))
			}
		}
	}
	// a zero self (key base) and speedMul 1 encode in a few bytes
	z := SnapSelf{SpeedMul: 1}
	b, _ := enc.AppendHead(nil, 1, 1, &z)
	if len(b) != 1+1+1+1+1+2 {
		t.Fatalf("zero self head %d bytes", len(b))
	}
}

// TestSnapDDeltaSequence: a long random session in delta mode decodes to
// the quantized truth on every tick, with entities coming and going,
// jumps beyond the small delta, kind changes, several datagrams per tick
// and restarts after a drop.
func TestSnapDDeltaSequence(t *testing.T) {
	rng := rand.New(rand.NewSource(7))
	enc := NewSnapEncoder(true)
	var dec SnapDecoder
	type st struct {
		e  SnapEntity
		in bool
	}
	world := make([]st, 80)
	for i := range world {
		world[i].e = SnapEntity{ID: uint32(3 + i*7), KindTeam: uint8(i % 2), X: rng.Float32() * snapdSize, Z: rng.Float32() * snapdSize, Y: 10, HP: 255}
		world[i].in = rng.Intn(3) > 0
	}
	self := SnapSelf{ID: 99, HP: 900, MaxHP: 1000, Pw: 50, MaxPw: 100, SpeedMul: 1}
	var bytesN, recs int
	for tick := uint32(1); tick < 600; tick++ {
		for i := range world {
			e := &world[i].e
			switch r := rng.Intn(100); {
			case r < 40: // walk
				e.X = min(snapdSize, max(0, e.X+rng.Float32()*0.6-0.3))
				e.Z = min(snapdSize, max(0, e.Z+rng.Float32()*0.6-0.3))
			case r < 42: // teleport / far jump
				e.X, e.Z, e.Y = rng.Float32()*snapdSize, rng.Float32()*snapdSize, rng.Float32()*50
			case r < 44:
				e.Yaw = uint8(rng.Intn(256))
			case r < 45:
				e.HP = uint8(rng.Intn(256))
			case r < 46:
				e.State, e.Flags = uint8(rng.Intn(16)), uint8(rng.Intn(16))
			case r < 47:
				e.StatusBits = uint32(rng.Intn(1 << SnapStatusBits))
			case r < 48:
				e.KindTeam = uint8(rng.Intn(16))
			case r < 50:
				world[i].in = !world[i].in
			}
		}
		self.Body[0] += 0.1
		self.Pw = uint16(rng.Intn(100))
		var due []SnapEntity
		for i := range world {
			if world[i].in && rng.Intn(4) > 0 { // not every one every tick (rates)
				due = append(due, world[i].e)
			}
		}
		sort.Slice(due, func(a, b int) bool { return due[a].ID < due[b].ID })
		if tick%97 == 0 {
			enc.Reset() // a dropped datagram: everything full again
		}
		if tick%50 == 0 {
			enc.Prune(tick)
		}
		for k, b := range encodeTick(enc, tick, tick-1, &self, due, 1+rng.Intn(60)) {
			bytesN += len(b)
			s, err := dec.Decode(b, snapdSize)
			if err != nil {
				t.Fatalf("tick %d: %v", tick, err)
			}
			if s.NoSelf != (k > 0) || s.Self != self || s.Tick != tick {
				t.Fatalf("tick %d dgram %d: self %+v noSelf %v", tick, k, s.Self, s.NoSelf)
			}
			for _, e := range s.Entities {
				var want SnapEntity
				for _, w := range due {
					if w.ID == e.ID {
						want = quantized(w)
					}
				}
				if e != want {
					t.Fatalf("tick %d: %+v want %+v", tick, e, want)
				}
				recs++
			}
		}
	}
	if dec.Missing != 0 {
		t.Fatalf("%d missing bases", dec.Missing)
	}
	t.Logf("%d records, %d bytes (%.1f B per record incl. headers)", recs, bytesN, float64(bytesN)/float64(recs))
}

func TestSnapDRecordSizes(t *testing.T) {
	enc := NewSnapEncoder(true)
	e := SnapEntity{ID: 40, KindTeam: 1, X: 100, Y: 10, Z: 100, Yaw: 3, HP: 255, Flags: EntOnGround}
	b0 := enc.AppendEntity(nil, 0, e.ID, QuantEntity(&e, snapdSize), 1)
	if n := len(b0); n != 1+1+6+1+1+1+1 {
		t.Fatalf("full record %d bytes", n)
	}
	b1 := enc.AppendEntity(nil, 0, e.ID, QuantEntity(&e, snapdSize), 2)
	if len(b1) != 2 || b1[1] != 0 {
		t.Fatalf("unchanged record %v", b1)
	}
	e.X += 0.3
	e.Z -= 0.2
	b2 := enc.AppendEntity(nil, 0, e.ID, QuantEntity(&e, snapdSize), 3)
	if len(b2) != 5 || b2[1] != EntRPos {
		t.Fatalf("moved record %v", b2)
	}
	if got := enc.RecordLen(e.ID, QuantEntity(&e, snapdSize), 4); got != 2 {
		t.Fatalf("RecordLen of an unchanged %d", got)
	}
	// refresh: full again after SnapDRefreshTicks
	if got := enc.RecordLen(e.ID, QuantEntity(&e, snapdSize), 1+SnapDRefreshTicks); got != 12 {
		t.Fatalf("refresh RecordLen %d", got)
	}
	// a base older than SnapDBaseTicks is not used
	if got := enc.RecordLen(e.ID, QuantEntity(&e, snapdSize), 3+SnapDBaseTicks+1); got != 12 {
		t.Fatalf("stale base RecordLen %d", got)
	}
}

func TestSnapDRejects(t *testing.T) {
	self := edgeSelf()
	enc := NewSnapEncoder(true)
	bs := encodeTick(enc, 5, 4, &self, edgeEnts(), 64)
	b := bs[0]
	for n := 0; n < len(b); n++ {
		var d SnapDecoder
		if _, err := d.Decode(b[:n], snapdSize); err == nil {
			t.Fatalf("truncated to %d accepted", n)
		}
	}
	var d SnapDecoder
	if _, err := d.Decode(append(append([]byte{}, b...), 0), snapdSize); err == nil {
		t.Fatal("trailing byte accepted")
	}
	// a delta datagram needs its bases: stateless decoding refuses it
	b2 := encodeTick(enc, 6, 5, &self, edgeEnts(), 64)[0]
	if _, err := DecodeSnapshot(b2, snapdSize); err != ErrSnapBase {
		t.Fatalf("stateless delta: %v", err)
	}
	var lone SnapDecoder
	if s, err := lone.Decode(b2, snapdSize); err != nil || lone.Missing == 0 || len(s.Entities) != 0 {
		t.Fatalf("lenient decoder: %v missing %d", err, lone.Missing)
	}
	// random bytes never panic
	rng := rand.New(rand.NewSource(1))
	for i := 0; i < 20000; i++ {
		x := make([]byte, rng.Intn(80))
		rng.Read(x)
		if len(x) > 0 {
			x[0] = MsgSnapD
		}
		var d SnapDecoder
		_, _ = d.Decode(x, snapdSize)
	}
}

// TestWriteSnapDFixture writes the Go-encoded delta session the client
// decoder must reproduce (client/src/protocol.test.ts).
func TestWriteSnapDFixture(t *testing.T) {
	enc := NewSnapEncoder(true)
	self := edgeSelf()
	ents := edgeEnts()
	type ent struct {
		ID                    uint32
		Team, Kind            uint8
		X, Y, Z               float32
		Yaw, HP, State, Flags uint8
		StatusBits            uint32
	}
	type dg struct {
		Bytes    []int
		Tick     uint32
		AckSeq   uint32
		NoSelf   bool
		Self     SnapSelf
		Entities []ent
	}
	var out []dg
	var dec SnapDecoder
	add := func(bs [][]byte) {
		for _, b := range bs {
			s, err := dec.Decode(b, snapdSize)
			if err != nil {
				t.Fatal(err)
			}
			d := dg{Tick: s.Tick, AckSeq: s.AckSeq, NoSelf: s.NoSelf, Self: s.Self, Entities: []ent{}}
			for _, c := range b {
				d.Bytes = append(d.Bytes, int(c))
			}
			for _, e := range s.Entities {
				d.Entities = append(d.Entities, ent{e.ID, e.KindTeam & 3, e.KindTeam >> 2, e.X, e.Y, e.Z, e.Yaw, e.HP, e.State, e.Flags, e.StatusBits})
			}
			out = append(out, d)
		}
	}
	add(encodeTick(enc, 100, 50, &self, ents, 3)) // full, two datagrams
	ents[2].X += 0.5
	ents[2].Yaw++
	ents[3].X += 30 // beyond the small delta
	ents[3].KindTeam = 3<<2 | 1
	ents[4].HP = 200
	self.Body[0] -= 1
	self.HP = 7
	add(encodeTick(enc, 101, 51, &self, ents[1:], 64))
	add(encodeTick(enc, 102, 52, &self, ents, 64)) // unchanged
	sz := snapdSize
	js, err := json.Marshal(map[string]any{"comment": "generated by go test ./sim (TestWriteSnapDFixture); do not edit", "size": sz, "datagrams": out})
	if err != nil {
		t.Fatal(err)
	}
	js = append(js, '\n')
	const path = "../client/src/testdata/snapd-fixture.json"
	if old, _ := os.ReadFile(path); bytes.Equal(old, js) {
		return
	}
	if !*update {
		t.Fatalf("%s is stale; run go test ./sim -run WriteSnapDFixture -update", path)
	}
	if err := os.WriteFile(path, js, 0o644); err != nil {
		t.Fatal(err)
	}
	t.Logf("wrote %s", path)
}

func TestTrimInputs(t *testing.T) {
	recs := []InputRec{{Seq: 7, Buttons: 1}, {Seq: 8, Yaw: 1}, {Seq: 9, Slot: 2}, {Seq: 10, GX: -1}}
	b := EncodeInputs(nil, recs)
	for after, want := range map[uint32][]InputRec{0: recs, 6: recs, 7: recs[1:], 9: recs[3:], 10: nil, 100: nil} {
		got := TrimInputs(b, after)
		if want == nil {
			if got != nil {
				t.Fatalf("after %d: %x", after, got)
			}
			continue
		}
		dec, err := DecodeInputs(got, nil)
		if err != nil || !reflect.DeepEqual(dec, want) {
			t.Fatalf("after %d: %v %v", after, dec, err)
		}
	}
	// wrap: seq 2^32-1 then 0, 1
	w := EncodeInputs(nil, []InputRec{{Seq: math.MaxUint32}, {Seq: 0}, {Seq: 1}})
	if dec, _ := DecodeInputs(TrimInputs(w, math.MaxUint32-1), nil); len(dec) != 3 {
		t.Fatalf("wrap: %v", dec)
	}
	if dec, _ := DecodeInputs(TrimInputs(w, 0), nil); len(dec) != 1 || dec[0].Seq != 1 {
		t.Fatalf("wrap: %v", dec)
	}
	for _, bad := range [][]byte{nil, {MsgInput}, {MsgInput, 0}, {MsgInput, 1, 0}, {MsgSnapD, 1}, b[:len(b)-1]} {
		if TrimInputs(bad, 0) != nil {
			t.Fatalf("%x trimmed", bad)
		}
	}
}
