package sim

import (
	"bytes"
	"encoding/json"
	"math"
	"math/rand"
	"os"
	"reflect"
	"testing"
)

func TestInputsRoundTrip(t *testing.T) {
	recs := []InputRec{
		{Seq: 1, Buttons: 0xbeef, Yaw: 1.25, Pitch: -0.5, Slot: 3, GX: 100.5, GZ: -20},
		{Seq: 0xffffffff, Buttons: 0, Yaw: 0, Pitch: 0, Slot: 255, GX: 0, GZ: 0},
	}
	b := EncodeInputs(nil, recs)
	if len(b) != 2+2*InputRecSize || b[0] != MsgInput || b[1] != 2 {
		t.Fatalf("bad header/len: %d %v", len(b), b[:2])
	}
	if InputRecSize != 23 {
		t.Fatalf("InputRecSize = %d", InputRecSize)
	}
	got, err := DecodeInputs(b, nil)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, recs) {
		t.Fatalf("got %+v want %+v", got, recs)
	}
}

func TestDecodeInputsRejects(t *testing.T) {
	good := EncodeInputs(nil, []InputRec{{Seq: 1}})
	for name, f := range map[string]float32{
		"nan": float32(math.NaN()), "+inf": float32(math.Inf(1)), "-inf": float32(math.Inf(-1)),
	} {
		for field := 0; field < 4; field++ {
			r := InputRec{Seq: 2}
			switch field {
			case 0:
				r.Yaw = f
			case 1:
				r.Pitch = f
			case 2:
				r.GX = f
			case 3:
				r.GZ = f
			}
			if _, err := DecodeInputs(EncodeInputs(nil, []InputRec{r}), nil); err == nil {
				t.Errorf("%s in field %d accepted", name, field)
			}
		}
	}
	for name, b := range map[string][]byte{
		"empty":     {},
		"wrongtype": append([]byte{2}, good[1:]...),
		"short":     good[:len(good)-1],
		"long":      append(append([]byte{}, good...), 0),
		"zero":      {MsgInput, 0},
		"toomany":   append([]byte{MsgInput, MaxInputsPerDgm + 1}, make([]byte, (MaxInputsPerDgm+1)*InputRecSize)...),
	} {
		if _, err := DecodeInputs(b, nil); err == nil {
			t.Errorf("%s accepted", name)
		}
	}
}

func TestEncodeInputsCaps(t *testing.T) {
	recs := make([]InputRec, MaxInputsPerDgm+3)
	for i := range recs {
		recs[i].Seq = uint32(i)
	}
	got, err := DecodeInputs(EncodeInputs(nil, recs), nil)
	if err != nil || len(got) != MaxInputsPerDgm || got[0].Seq != 3 || got[len(got)-1].Seq != uint32(len(recs)-1) {
		t.Fatalf("got %+v err %v", got, err)
	}
}

func TestSnapshotRoundTrip(t *testing.T) {
	const size = 800
	b := Body{X: 1.5, Y: 2, Z: -3, VY: 0.25, Yaw: 1, OnGround: true, StepMs: 33.333332, StepDirX: 1, Crouch: true, PrevButtons: BtnCast | BtnFwd,
		Mounted: true, RideV: 9.5, RideYaw: -2.75, StaminaUsed: 37.5, StaminaWaitMs: 266.66666, Winded: true}
	if BodyFromState(BodyState(&b)) != b {
		t.Fatal("BodyFromState(BodyState(b)) != b")
	}
	self := SnapSelf{ID: 7, Body: BodyState(&b), HP: 1500, MaxHP: 1800, Pw: 64, MaxPw: 100, State: 3, StatusBits: 1<<16 | 1, ModFlags: ModRooted | ModInvuln, SpeedMul: 0.6,
		HorseHP: 412, HorseMaxHP: 575, HorseFlags: HorseCasting, HorseWait: 13}
	buf := EncodeSnapshotHead(nil, 1234, 99, &self)
	if len(buf) != SnapHeaderSize+SnapSelfSize+1 || SnapSelfSize != 101 || SnapEntitySize != 16 || SnapMaxEntities != 61 {
		t.Fatalf("head %d bytes, entity %d, max %d", len(buf), SnapEntitySize, SnapMaxEntities)
	}
	var ents []SnapEntity
	for i := 0; i < SnapMaxEntities; i++ {
		e := SnapEntity{ID: uint32(100+i) | uint32(i%2)<<30, KindTeam: uint8(i % 16), X: float32(i) * 12.3, Y: 1.37 + float32(i), Z: size - float32(i)*7.1,
			Yaw: QuantYaw8(float32(i)), HP: uint8(i * 4), State: uint8(i % 11), Flags: uint8(i % 16), StatusBits: uint32(i) * 0x7fff & (1<<SnapStatusBits - 1)}
		ents = append(ents, e)
		buf = AppendSnapEntity(buf, &e, size)
	}
	SetSnapCount(buf, len(ents))
	if len(buf) > MaxDatagram || MaxDatagram-len(buf) >= SnapEntitySize {
		t.Fatalf("%d entities make %d bytes (limit %d)", len(ents), len(buf), MaxDatagram)
	}
	s, err := DecodeSnapshot(buf, size)
	if err != nil {
		t.Fatal(err)
	}
	if s.Tick != 1234 || s.AckSeq != 99 || s.Self != self || len(s.Entities) != len(ents) {
		t.Fatalf("decoded %+v", s.Self)
	}
	stepXZ, stepY := float32(size)/65535/2+1e-4, float32(1)/SnapYPerM/2+1e-5
	for i, w := range ents {
		g := s.Entities[i]
		if g.ID != w.ID || g.KindTeam != w.KindTeam || g.Yaw != w.Yaw || g.HP != w.HP || g.State != w.State || g.Flags != w.Flags || g.StatusBits != w.StatusBits {
			t.Fatalf("entity %d: %+v != %+v", i, g, w)
		}
		if abs32(g.X-w.X) > stepXZ || abs32(g.Z-w.Z) > stepXZ || abs32(g.Y-w.Y) > stepY {
			t.Fatalf("entity %d position %v %v %v, want %v %v %v", i, g.X, g.Y, g.Z, w.X, w.Y, w.Z)
		}
	}
	// a decoded entity encodes to the same bytes (the grid is stable)
	again := EncodeSnapshotHead(nil, 1234, 99, &self)
	for i := range s.Entities {
		again = AppendSnapEntity(again, &s.Entities[i], size)
	}
	SetSnapCount(again, len(s.Entities))
	if string(again) != string(buf) {
		t.Fatal("re-encoding a decoded snapshot changed it")
	}
	if s.Self.Body[10] != float32(BtnCast|BtnFwd) || s.Self.Body[5] != 1 || s.Self.Body[9] != 1 {
		t.Fatalf("body flags %v", s.Self.Body)
	}
	if _, err := DecodeSnapshot(buf[:len(buf)-1], size); err == nil {
		t.Fatal("truncated snapshot accepted")
	}
	if QuantYaw8(-math.Pi/2) != 192 || QuantYaw8(0) != 0 || QuantYaw8(2*math.Pi-0.001) != 0 {
		t.Fatal("QuantYaw8")
	}
}

func abs32(v float32) float32 { return float32(math.Abs(float64(v))) }

func TestSnapQuantization(t *testing.T) {
	// clamped to the grid
	if QuantPos(-3, 250) != 0 || QuantPos(260, 250) != 65535 || PosOf(65535, 250) != 250 || QuantY(-100) != 0 || QuantY(1000) != 65535 {
		t.Fatal("clamp")
	}
	if YOf(QuantY(0)) != 0 || YOf(QuantY(12.5)) != 12.5 {
		t.Fatal("y grid")
	}
	// steps: <= 1.3 cm over 800 m
	if step := PosOf(1, 800); step > 0.013 {
		t.Fatalf("xz step %v", step)
	}
	for _, c := range []struct {
		hp, max int
		want    uint8
	}{
		{0, 1000, 0}, {-5, 1000, 0}, {1, 1000, 1}, {1000, 1000, 255}, {1200, 1000, 255}, {999, 1000, 254}, {500, 1000, 128}, {5, 0, 255},
	} {
		if got := HPShare(c.hp, c.max); got != c.want {
			t.Fatalf("HPShare(%d, %d) = %d, want %d", c.hp, c.max, got, c.want)
		}
	}
}

// The master status list must fit the entity word.
func TestSnapStatusBitsCap(t *testing.T) {
	if SnapStatusBits+4+4+2+2 != 32 {
		t.Fatal("entity word layout")
	}
}

// TestWriteSnapFixture writes client/src/testdata/snap-fixture.json: a
// two-entity snapshot as the server encodes it and what Go decodes from
// it; protocol.test.ts decodes the same bytes and re-encodes them
// (go test ./sim -run WriteSnapFixture -update rewrites it).
func TestWriteSnapFixture(t *testing.T) {
	const size = 450
	b := Body{X: 201.25, Y: 13.5, Z: 99, Yaw: -2.5, OnGround: true, Mounted: true, RideV: 7.25, RideYaw: 1.5}
	self := SnapSelf{ID: 41, Body: BodyState(&b), HP: 812, MaxHP: 1000, Pw: 64, MaxPw: 100, State: 2, StatusBits: 1<<16 | 4, ModFlags: ModNoStep | ModPrimed, SpeedMul: 0.75,
		HorseHP: 330, HorseMaxHP: 500, HorseFlags: HorseDown, HorseWait: 215}
	ents := []SnapEntity{
		{ID: 7, KindTeam: 1 | 3<<2, X: 123.456, Y: 7.89, Z: 449.99, Yaw: QuantYaw8(1.2), HP: HPShare(640, 2730), State: 10, Flags: EntOnGround | EntStepping | EntMounted, StatusBits: 1<<19 | 1<<3},
		{ID: 1<<30 + 2, KindTeam: 0 | 2<<2, X: 0, Y: -1.25, Z: 0.01, Yaw: QuantYaw8(-0.3), HP: 0, State: 9, Flags: EntCrouch, StatusBits: 0},
	}
	buf := EncodeSnapshotHead(nil, 9001, 777, &self)
	for i := range ents {
		buf = AppendSnapEntity(buf, &ents[i], size)
	}
	SetSnapCount(buf, len(ents))
	s, err := DecodeSnapshot(buf, size)
	if err != nil {
		t.Fatal(err)
	}
	type ent struct {
		ID                    uint32
		Team, Kind            uint8
		X, Y, Z               float32
		Yaw, HP, State, Flags uint8
		StatusBits            uint32
	}
	var de []ent
	for _, e := range s.Entities {
		de = append(de, ent{e.ID, e.KindTeam & 3, e.KindTeam >> 2, e.X, e.Y, e.Z, e.Yaw, e.HP, e.State, e.Flags, e.StatusBits})
	}
	fx := map[string]any{
		"comment":  "generated by go test ./sim (TestWriteSnapFixture); do not edit",
		"size":     size,
		"bytes":    []int(nil),
		"tick":     s.Tick,
		"ackSeq":   s.AckSeq,
		"self":     s.Self,
		"entities": de,
	}
	bs := make([]int, len(buf))
	for i, c := range buf {
		bs[i] = int(c)
	}
	fx["bytes"] = bs
	out, err := json.Marshal(fx)
	if err != nil {
		t.Fatal(err)
	}
	out = append(out, '\n')
	const path = "../client/src/testdata/snap-fixture.json"
	if old, _ := os.ReadFile(path); bytes.Equal(old, out) {
		return
	}
	if !*update {
		t.Fatalf("%s is stale; run go test ./sim -run WriteSnapFixture -update", path)
	}
	if err := os.WriteFile(path, out, 0o644); err != nil {
		t.Fatal(err)
	}
	t.Logf("wrote %s", path)
}

func TestWindowOrigin(t *testing.T) {
	for _, c := range []struct {
		v    float32
		want uint16
	}{
		{0, 0}, {255.9, 0}, {256, 0}, {320, 1}, {10000, 152}, {10239.9, 155}, {-50, 0}, {float32(math.NaN()), 0}, {1e9, 65535},
	} {
		if x, z := WindowOrigin(c.v, c.v); x != c.want || z != c.want {
			t.Errorf("WindowOrigin(%v) = %d, %d, want %d", c.v, x, z, c.want)
		}
	}
	// every point within 90 m of a viewer in the world (and well beyond: 256 m west, 192 m east) is inside
	// its window with room to spare
	for v := float32(0); v < 10240; v += 7.3 {
		w, _ := WindowOrigin(v, 0)
		lo, hi := float32(w)*SnapWinM, float32(w)*SnapWinM+65535.0/SnapWXZPerM
		if max(0, v-90) < lo || v+190 > hi {
			t.Fatalf("viewer %v: window [%v, %v]", v, lo, hi)
		}
	}
}

// Windowed positions round trip at x ≈ 10 000 m within 3.9 mm and y in -16..352 within 7.8 mm; the
// windowed datagram carries the same self block and entity tail as MsgSnap.
func TestSnapshotWRoundTrip(t *testing.T) {
	rng := rand.New(rand.NewSource(4))
	b := Body{X: 10003.125, Y: 351.5, Z: 6100.25, Yaw: 1, OnGround: true}
	self := SnapSelf{ID: 9, Body: BodyState(&b), HP: 10, MaxHP: 20, SpeedMul: 1, HorseWait: 3}
	wx, wz := WindowOrigin(b.X, b.Z)
	var ents []SnapEntity
	for k := 0; k < SnapMaxEntities; k++ {
		ents = append(ents, SnapEntity{ID: uint32(k + 1), KindTeam: uint8(k % 16),
			X: b.X + (rng.Float32()*2-1)*90, Z: b.Z + (rng.Float32()*2-1)*90, Y: -16 + rng.Float32()*368,
			Yaw: uint8(k * 3), HP: uint8(k), State: uint8(k % 16), Flags: uint8(k % 16), StatusBits: uint32(k) << 7})
	}
	buf := EncodeSnapshotHeadW(nil, 77, 66, wx, wz, &self)
	for i := range ents {
		buf = AppendSnapEntityW(buf, &ents[i], wx, wz)
	}
	SetSnapCount(buf, len(ents))
	if len(buf) > MaxDatagram || len(buf) != SnapWHeaderSize+SnapSelfSize+1+len(ents)*SnapEntitySize {
		t.Fatalf("len %d", len(buf))
	}
	s, err := DecodeSnapshot(buf, 0)
	if err != nil {
		t.Fatal(err)
	}
	if !s.Windowed || s.WinX != wx || s.WinZ != wz || s.Tick != 77 || s.AckSeq != 66 || s.Self != self || len(s.Entities) != len(ents) {
		t.Fatalf("head %+v", s)
	}
	for i, e := range s.Entities {
		w := ents[i]
		if d := abs32(e.X - w.X); d > 1.0/256+1e-4 {
			t.Fatalf("x %v vs %v (%v)", e.X, w.X, d)
		}
		if d := abs32(e.Z - w.Z); d > 1.0/256+1e-4 {
			t.Fatalf("z %v vs %v", e.Z, w.Z)
		}
		if d := abs32(e.Y - w.Y); d > 1.0/128 {
			t.Fatalf("y %v vs %v", e.Y, w.Y)
		}
		e.X, e.Y, e.Z = w.X, w.Y, w.Z
		if e != w {
			t.Fatalf("entity %+v, want %+v", e, w)
		}
	}
	// the grid: exact values come back exactly, out-of-window positions clamp to its edge
	if WinPosOf(QuantWinPos(10003.125, 152), 152) != 10003.125 || WinYOf(QuantWinY(-12.5)) != -12.5 ||
		QuantWinPos(9000, 152) != 0 || QuantWinPos(11000, 152) != 65535 || QuantWinY(-40) != 0 || QuantWinY(600) != 65535 {
		t.Fatal("grid")
	}
	// malformed
	if _, err := DecodeSnapshot(buf[:len(buf)-1], 0); err == nil {
		t.Fatal("short datagram accepted")
	}
	if _, err := DecodeSnapshot([]byte{MsgSnapW}, 0); err == nil {
		t.Fatal("header-only datagram accepted")
	}
	// a war snapshot is not windowed
	war := EncodeSnapshotHead(nil, 1, 1, &self)
	if s, err := DecodeSnapshot(war, 100); err != nil || s.Windowed || s.WinX != 0 {
		t.Fatalf("MsgSnap decoded as %+v, %v", s, err)
	}
	if SnapMaxEntities != (MaxDatagram-SnapWHeaderSize-SnapSelfSize-1)/SnapEntitySize {
		t.Fatal("a windowed datagram holds fewer entities than SnapMaxEntities")
	}
}

// TestWriteSnapWFixture writes client/src/testdata/snapw-fixture.json: a windowed snapshot near the far
// corner of the world as a world channel encodes it, with the exact positions encoded and what Go decodes;
// protocol.test.ts decodes the same bytes (go test ./sim -run WriteSnapWFixture -update rewrites it).
// War and lobby snapshots stay MsgSnap: snap-fixture.json (TestWriteSnapFixture) pins their bytes.
func TestWriteSnapWFixture(t *testing.T) {
	b := Body{X: 10000.5, Y: 351.25, Z: 6000.75, Yaw: 0.5, OnGround: true}
	self := SnapSelf{ID: 5, Body: BodyState(&b), HP: 700, MaxHP: 900, Pw: 3, MaxPw: 100, State: 1, StatusBits: 6, ModFlags: ModRooted, SpeedMul: 1.25,
		HorseHP: 100, HorseMaxHP: 500, HorseFlags: HorseCasting, HorseWait: 12}
	wx, wz := WindowOrigin(b.X, b.Z)
	ents := []SnapEntity{
		{ID: 70, KindTeam: 1, X: 10000.0017, Y: -16, Z: 6000.0021, Yaw: 200, HP: 255, State: 2, Flags: EntOnGround, StatusBits: 1},
		{ID: 71, KindTeam: 2 | 3<<2, X: 9911.73, Y: 351.996, Z: 6089.99, Yaw: 1, HP: 3, State: 9, Flags: EntMounted | EntCrouch, StatusBits: 1 << 19},
		{ID: 72, KindTeam: 0, X: 10089.4, Y: 123.456, Z: 5911.1, Yaw: 0, HP: 0, State: 0, Flags: 0, StatusBits: 0},
	}
	buf := EncodeSnapshotHeadW(nil, 123456, 4242, wx, wz, &self)
	for i := range ents {
		buf = AppendSnapEntityW(buf, &ents[i], wx, wz)
	}
	SetSnapCount(buf, len(ents))
	s, err := DecodeSnapshot(buf, 0)
	if err != nil {
		t.Fatal(err)
	}
	type ent struct {
		ID                    uint32
		Team, Kind            uint8
		X, Y, Z               float32 // decoded
		InX, InY, InZ         float32 // encoded
		Yaw, HP, State, Flags uint8
		StatusBits            uint32
	}
	var de []ent
	for i, e := range s.Entities {
		de = append(de, ent{e.ID, e.KindTeam & 3, e.KindTeam >> 2, e.X, e.Y, e.Z, ents[i].X, ents[i].Y, ents[i].Z, e.Yaw, e.HP, e.State, e.Flags, e.StatusBits})
	}
	bs := make([]int, len(buf))
	for i, c := range buf {
		bs[i] = int(c)
	}
	out, err := json.Marshal(map[string]any{
		"comment":  "generated by go test ./sim (TestWriteSnapWFixture); do not edit",
		"bytes":    bs,
		"tick":     s.Tick,
		"ackSeq":   s.AckSeq,
		"winX":     s.WinX,
		"winZ":     s.WinZ,
		"self":     s.Self,
		"entities": de,
	})
	if err != nil {
		t.Fatal(err)
	}
	out = append(out, '\n')
	const path = "../client/src/testdata/snapw-fixture.json"
	if old, _ := os.ReadFile(path); bytes.Equal(old, out) {
		return
	}
	if !*update {
		t.Fatalf("%s is stale; run go test ./sim -run WriteSnapWFixture -update", path)
	}
	if err := os.WriteFile(path, out, 0o644); err != nil {
		t.Fatal(err)
	}
	t.Logf("wrote %s", path)
}
