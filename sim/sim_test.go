package sim

import (
	"bytes"
	"encoding/json"
	"flag"
	"math"
	"os"
	"testing"
)

// realJSON returns data/tuning.json and master.json's "config" object, the
// same bytes the server sends to the client for simInit.
func realJSON(t testing.TB) (tuning, config []byte) {
	t.Helper()
	tb, err := os.ReadFile("../data/tuning.json")
	if err != nil {
		t.Fatal(err)
	}
	mb, err := os.ReadFile("../data/master.json")
	if err != nil {
		t.Fatal(err)
	}
	var m struct {
		Config json.RawMessage `json:"config"`
	}
	if err := json.Unmarshal(mb, &m); err != nil {
		t.Fatal(err)
	}
	return tb, m.Config
}

func testParams(t testing.TB) *Params {
	t.Helper()
	p, err := ParamsFromJSON(realJSON(t))
	if err != nil {
		t.Fatal(err)
	}
	return p
}

// flatWorld is a 64 m square at height h.
func flatWorld(h float32) *World {
	const n = 33
	w := &World{Size: 64, Cell: 2, N: n, H: make([]float32, n*n)}
	for i := range w.H {
		w.H[i] = h
	}
	return w
}

func dist2D(ax, az, bx, bz float32) float64 {
	return math.Hypot(float64(ax-bx), float64(az-bz))
}

func run(b *Body, w *World, p *Params, ticks int, btn uint16, yaw float32) {
	for i := 0; i < ticks; i++ {
		Step(b, Input{Buttons: btn, Yaw: yaw}, w, NormalMods, p)
	}
}

func spawn(w *World, x, z float32) *Body {
	return &Body{X: x, Z: z, Y: w.HeightAt(x, z), OnGround: true}
}

func TestParamsFromRealData(t *testing.T) {
	p := testParams(t)
	if p.Hz != 30 || p.Speed != 6.5 || p.StepDist != 3.5 || p.StepStartupMs != 60 ||
		p.StepMoveMs != 450 || p.StepRecoveryMs != 200 || p.StepUp != 0.4 {
		t.Fatalf("%+v", p)
	}
	if _, err := ParamsFromJSON([]byte(`{}`), []byte(`{}`)); err == nil {
		t.Fatal("missing values must error")
	}
}

// tuning.movement_speed_mps overrides config.movement_speed_mps; absent, the
// config value is used; present, it must be > 0.
func TestWalkSpeedTuningOverride(t *testing.T) {
	tj, cj := realJSON(t)
	var tm map[string]any
	if err := json.Unmarshal(tj, &tm); err != nil {
		t.Fatal(err)
	}
	var cm map[string]any
	if err := json.Unmarshal(cj, &cm); err != nil {
		t.Fatal(err)
	}
	with := func(v any) []byte {
		m := map[string]any{}
		for k, x := range tm {
			m[k] = x
		}
		if v == nil {
			delete(m, "movement_speed_mps")
		} else {
			m["movement_speed_mps"] = v
		}
		b, _ := json.Marshal(m)
		return b
	}
	p, err := ParamsFromJSON(with(nil), cj)
	if err != nil || p.Speed != float32(cm["movement_speed_mps"].(float64)) {
		t.Fatalf("absent override: speed %v err %v, want config %v", p, err, cm["movement_speed_mps"])
	}
	if p, err = ParamsFromJSON(with(7.25), cj); err != nil || p.Speed != 7.25 {
		t.Fatalf("override 7.25: %+v %v", p, err)
	}
	for _, bad := range []any{0, -1} {
		if _, err := ParamsFromJSON(with(bad), cj); err == nil {
			t.Fatalf("movement_speed_mps %v must error", bad)
		}
	}
}

func TestHeightAtBilinear(t *testing.T) {
	w := &World{Size: 2, Cell: 2, N: 2, H: []float32{0, 2, 4, 6}} // H[z*N+x]
	for _, c := range []struct{ x, z, want float32 }{
		{0, 0, 0}, {2, 0, 2}, {0, 2, 4}, {2, 2, 6}, {1, 1, 3}, {1, 0, 1}, {-5, -5, 0}, {9, 9, 6},
	} {
		if got := w.HeightAt(c.x, c.z); got != c.want {
			t.Errorf("HeightAt(%v,%v)=%v want %v", c.x, c.z, got, c.want)
		}
	}
}

func TestWalkSpeed(t *testing.T) {
	p, w := testParams(t), flatWorld(0)
	b := spawn(w, 32, 32)
	run(b, w, p, 30, BtnFwd, 0)
	if d := dist2D(b.X, b.Z, 32, 32); math.Abs(d-float64(p.Speed)) > 0.01 {
		t.Fatalf("dist %v", d)
	}
	if b.Z >= 32 || math.Abs(float64(b.X-32)) > 1e-4 {
		t.Fatalf("yaw 0 must walk toward -Z: %v %v", b.X, b.Z)
	}
}

func TestDiagonalNormalized(t *testing.T) {
	p, w := testParams(t), flatWorld(0)
	b := spawn(w, 32, 32)
	run(b, w, p, 30, BtnFwd|BtnRight, 0.7)
	if d := dist2D(b.X, b.Z, 32, 32); math.Abs(d-float64(p.Speed)) > 0.01 {
		t.Fatalf("dist %v", d)
	}
}

func TestMods(t *testing.T) {
	p, w := testParams(t), flatWorld(0)
	b := spawn(w, 32, 32)
	for i := 0; i < 30; i++ {
		Step(b, Input{Buttons: BtnFwd}, w, Mods{SpeedMul: 0.5}, p)
	}
	if d := dist2D(b.X, b.Z, 32, 32); math.Abs(d-float64(p.Speed)/2) > 0.01 {
		t.Fatalf("half speed dist %v", d)
	}
	b = spawn(w, 32, 32)
	for i := 0; i < 30; i++ {
		Step(b, Input{Buttons: BtnFwd | BtnStepR | BtnJump}, w, Mods{SpeedMul: 1, Rooted: true}, p)
	}
	if b.X != 32 || b.Z != 32 || b.Y != 0 || b.StepMs != 0 {
		t.Fatalf("rooted moved: %+v", b)
	}
	b = spawn(w, 32, 32)
	Step(b, Input{Buttons: BtnStepR}, w, Mods{SpeedMul: 1, NoStep: true}, p)
	if b.StepMs != 0 {
		t.Fatal("NoStep started a step")
	}
}

func TestCrouchNoMove(t *testing.T) {
	p, w := testParams(t), flatWorld(0)
	b := spawn(w, 32, 32)
	run(b, w, p, 30, BtnFwd|BtnCrouch|BtnJump|BtnStepL, 0)
	if b.X != 32 || b.Z != 32 || b.Y != 0 || !b.Crouch || b.StepMs != 0 {
		t.Fatalf("%+v", b)
	}
	run(b, w, p, 1, 0, 0)
	if b.Crouch {
		t.Fatal("crouch must clear on release")
	}
}

func TestStepTiming(t *testing.T) {
	// tuned (Task 38): startup 60, move 450, recovery 200 -> 710 ms = 22 ticks at 30 Hz
	p, w := testParams(t), flatWorld(0)
	b := spawn(w, 32, 32)
	Step(b, Input{Buttons: BtnStepR}, w, NormalMods, p)
	if b.X != 32 || b.Z != 32 || b.StepInvincible(p) || !b.Stepping() {
		t.Fatalf("press tick (StepMs %v) must not move and not be invincible: %+v", b.StepMs, b)
	}
	for _, c := range []struct {
		ms   float32
		want bool
	}{{59, false}, {60, true}, {509, true}, {510, false}} {
		if got := (&Body{StepMs: c.ms}).StepInvincible(p); got != c.want {
			t.Fatalf("StepInvincible(%v) = %v, want %v", c.ms, got, c.want)
		}
	}
	Step(b, Input{}, w, NormalMods, p)
	if !b.StepInvincible(p) || b.X <= 32 {
		t.Fatalf("tick 2 must move and be invincible: %+v", b)
	}
	for i := 3; i <= 22; i++ {
		Step(b, Input{Buttons: BtnFwd | BtnJump}, w, NormalMods, p) // ignored while stepping
		if i < 22 && !b.Stepping() {
			t.Fatalf("step ended early at tick %d", i)
		}
	}
	if d := dist2D(b.X, b.Z, 32, 32); math.Abs(d-3.5) > 0.05 {
		t.Fatalf("step dist %v", d)
	}
	if b.Z != 32 || b.Stepping() || b.Y != 0 {
		t.Fatalf("yaw 0 StepR must go +X only and end at tick 22: %+v", b)
	}
	// left step goes the other way
	b = spawn(w, 32, 32)
	Step(b, Input{Buttons: BtnStepL}, w, NormalMods, p)
	run(b, w, p, 21, 0, 0)
	if math.Abs(float64(b.X-28.5)) > 0.05 {
		t.Fatalf("left step x %v", b.X)
	}
}

// tuning.step_startup_ms / step_recovery_ms override config's; absent, the
// config values are used.
func TestStepTimingTuningOverride(t *testing.T) {
	tj, cj := realJSON(t)
	var tm map[string]any
	if err := json.Unmarshal(tj, &tm); err != nil {
		t.Fatal(err)
	}
	delete(tm, "step_startup_ms")
	delete(tm, "step_recovery_ms")
	nt, _ := json.Marshal(tm)
	p, err := ParamsFromJSON(nt, cj)
	if err != nil || p.StepStartupMs != 300 || p.StepRecoveryMs != 250 {
		t.Fatalf("absent override: %+v %v", p, err)
	}
	tm["step_startup_ms"], tm["step_recovery_ms"] = 0, 120
	nt, _ = json.Marshal(tm)
	if p, err = ParamsFromJSON(nt, cj); err != nil || p.StepStartupMs != 0 || p.StepRecoveryMs != 120 {
		t.Fatalf("override 0/120: %+v %v", p, err)
	}
	tm["step_startup_ms"] = -1
	nt, _ = json.Marshal(tm)
	if _, err = ParamsFromJSON(nt, cj); err == nil {
		t.Fatal("negative step_startup_ms accepted")
	}
}

func TestSlopeFollow(t *testing.T) {
	p := testParams(t)
	const n = 33
	w := &World{Size: 64, Cell: 2, N: n, H: make([]float32, n*n)}
	for z := 0; z < n; z++ {
		for x := 0; x < n; x++ {
			w.H[z*n+x] = float32(x) * 2 * 0.3 // 0.3 rise per metre along +X
		}
	}
	b := spawn(w, 10, 32)
	const yawEast = -math.Pi / 2 // forward = +X
	for i := 0; i < 60; i++ {
		Step(b, Input{Buttons: BtnFwd, Yaw: yawEast}, w, NormalMods, p)
		if h := w.HeightAt(b.X, b.Z); math.Abs(float64(b.Y-h)) > 1e-4 || !b.OnGround {
			t.Fatalf("uphill tick %d: y=%v ground=%v", i, b.Y, h)
		}
	}
	if b.X < 19.9 {
		t.Fatalf("uphill x %v", b.X)
	}
	for i := 0; i < 60; i++ {
		Step(b, Input{Buttons: BtnBack, Yaw: yawEast}, w, NormalMods, p)
		if h := w.HeightAt(b.X, b.Z); math.Abs(float64(b.Y-h)) > 1e-4 || !b.OnGround {
			t.Fatalf("downhill tick %d: y=%v ground=%v", i, b.Y, h)
		}
	}
}

func TestBoxStandAndBlock(t *testing.T) {
	p, w := testParams(t), flatWorld(0)
	// 1.3 m: above hop_max_m (no auto hop), within a full jump + step_up_m
	w.SetBoxes([]Box{{Min: [3]float32{30, 0, 20}, Max: [3]float32{34, 1.3, 24}, ID: 7}})
	b := spawn(w, 32, 30)
	run(b, w, p, 60, BtnFwd, 0) // walk toward -Z into the box face at z=24
	if want := float32(24) + p.Radius; math.Abs(float64(b.Z-want)) > 0.01 || b.Y != 0 {
		t.Fatalf("not stopped at the face: z=%v y=%v", b.Z, b.Y)
	}
	for i := 0; i < 45 && !(b.OnGround && b.Y > 0); i++ {
		Step(b, Input{Buttons: BtnFwd | BtnJump, Yaw: 0}, w, NormalMods, p)
	}
	run(b, w, p, 3, BtnFwd, 0)
	if !b.OnGround || b.Y != 1.3 || b.Z > 24 {
		t.Fatalf("not standing on the box: %+v", b)
	}
	// walking off the far side drops back to the ground
	run(b, w, p, 60, BtnFwd, 0)
	if !b.OnGround || b.Y != 0 || b.Z > 20 {
		t.Fatalf("did not drop off: %+v", b)
	}
}

func TestLowBoxStepUp(t *testing.T) {
	p, w := testParams(t), flatWorld(0)
	w.SetBoxes([]Box{{Min: [3]float32{30, 0, 20}, Max: [3]float32{34, 0.4, 24}}})
	b := spawn(w, 32, 30)
	walk := func(b *Body) (air bool) {
		for i := 0; i < 45; i++ {
			Step(b, Input{Buttons: BtnFwd}, w, NormalMods, p)
			air = air || !b.OnGround
		}
		return air
	}
	if air := walk(b); b.Y != 0.4 || !b.OnGround || b.Z > 24 || air {
		t.Fatalf("0.4 m must be walked onto (no hop): air %v %+v", air, b)
	}
	// 0.45 m blocks walking: the body gets up only by an auto hop
	w.SetBoxes([]Box{{Min: [3]float32{30, 0, 20}, Max: [3]float32{34, 0.45, 24}}})
	b = spawn(w, 32, 30)
	if air := walk(b); b.Y != 0.45 || !b.OnGround || b.Z > 24 || !air {
		t.Fatalf("0.45 m must block walking and be hopped onto: air %v %+v", air, b)
	}
}

func TestBridgeUnderpass(t *testing.T) {
	p, w := testParams(t), flatWorld(0)
	w.SetBoxes([]Box{{Min: [3]float32{20, 3, 28}, Max: [3]float32{44, 3.5, 36}}})
	b := spawn(w, 32, 40)
	run(b, w, p, 90, BtnFwd, 0) // 15 m: from z=40 through z=36..28 to z=25
	if b.Z > 25.01 || b.Y != 0 || !b.OnGround {
		t.Fatalf("blocked under the bridge: %+v", b)
	}
	// jumping under a low ceiling bumps the head on its underside
	w.SetBoxes([]Box{{Min: [3]float32{20, 2.2, 28}, Max: [3]float32{44, 2.7, 36}}})
	b = spawn(w, 32, 32)
	maxY := float32(0)
	for i := 0; i < 30; i++ {
		btn := uint16(0)
		if i == 0 {
			btn = BtnJump
		}
		Step(b, Input{Buttons: btn}, w, NormalMods, p)
		maxY = max(maxY, b.Y)
	}
	if maxY <= 0 || maxY+p.Height >= 2.2 || !b.OnGround {
		t.Fatalf("head went through the ceiling: max %v", maxY)
	}
}

func TestWorldBounds(t *testing.T) {
	p, w := testParams(t), flatWorld(0)
	b := spawn(w, 32, 2)
	run(b, w, p, 60, BtnFwd, 0)
	if b.Z < 0 {
		t.Fatalf("left the world: %v", b.Z)
	}
}

// script is a deterministic pseudo-random input sequence exercising walk,
// diagonal, jump, step and crouch.
func script(n int) []Input {
	out := make([]Input, n)
	s := uint32(12345)
	var btn uint16
	yaw := float32(0)
	for i := range out {
		if i%20 == 0 {
			s = s*1664525 + 1013904223
			btn = uint16(s>>16) & (BtnFwd | BtnBack | BtnLeft | BtnRight | BtnJump | BtnCrouch | BtnSprint)
			if btn&BtnCrouch != 0 && s&1 == 0 {
				btn &^= BtnCrouch
			}
			yaw = float32(s>>8&0xffff) / 65536 * 6.2831855
		}
		in := Input{Seq: uint32(i + 1), Buttons: btn, Yaw: yaw, Pitch: -0.3}
		if i < 45 {
			in.Buttons, in.Yaw = BtnFwd, math.Pi/2 // walk west onto the crate
		}
		if i%97 == 50 {
			in.Buttons |= BtnStepL
		}
		if i%131 == 70 {
			in.Buttons |= BtnStepR
		}
		out[i] = in
	}
	return out
}

// fixtureWorld is a rolling heightmap with a cliff, a tall box, a low crate, a ledge and a bridge.
// fixtureRideMods: a slow on the rider and a gear set (fleet shoes, quick reins).
var fixtureRideMods = Mods{SpeedMul: 0.9, Ride: RideMods{Speed: 1.06, Accel: 1.2, Turn: 0.9}}

// rideScript rides: held walk keys and yaws for 25 ticks each, hops now and
// then, and the last ticks press Mount (get off) then walk.
func rideScript(n int) []Input {
	out := make([]Input, n)
	s := uint32(777)
	var btn uint16
	yaw := float32(0.7)
	for i := range out {
		if i%25 == 0 {
			s = s*1664525 + 1013904223
			btn = uint16(s>>16) & (BtnFwd | BtnBack | BtnLeft | BtnRight | BtnStepL)
			if s&3 != 0 {
				btn |= BtnFwd
				btn &^= BtnBack
			}
			yaw += float32(s>>8&0xff)/256*1.6 - 0.8
		}
		in := Input{Seq: uint32(i + 1), Buttons: btn, Yaw: yaw, Pitch: -0.2}
		if i%113 == 60 {
			in.Buttons |= BtnJump
		}
		if i >= n-20 {
			in.Buttons = BtnFwd
			if i == n-20 {
				in.Buttons |= BtnMount
			}
		}
		out[i] = in
	}
	return out
}

func fixtureWorld() *World {
	const n = 33
	w := &World{Size: 64, Cell: 2, N: n, H: make([]float32, n*n)}
	for z := 0; z < n; z++ {
		for x := 0; x < n; x++ {
			h := 1.5*math.Sin(float64(x)*0.37) + 1.2*math.Cos(float64(z)*0.29)
			if z >= 21 { // a 4 m cliff from z=40 m to 42 m (too steep: climbs fail, bodies slide)
				h += 4
			}
			w.H[z*n+x] = float32(h)
		}
	}
	w.SetBoxes([]Box{
		{Min: [3]float32{28, -2, 22}, Max: [3]float32{32, 3, 26}, ID: 1},
		{Min: [3]float32{24, -3, 30}, Max: [3]float32{27, -1.3, 34}, ID: 2}, // crate, ~0.2 m above the ground east of it
		{Min: [3]float32{20, 4.5, 34}, Max: [3]float32{44, 5, 38}, ID: 3},
		{Min: [3]float32{18, -3, 30}, Max: [3]float32{22, -0.6, 34}, ID: 4}, // a ledge ~0.7 m above the crate: auto hop
	})
	return w
}

func runScript(w *World, p *Params, ins []Input) Body {
	b := *spawn(w, 32, 32)
	for _, in := range ins {
		Step(&b, in, w, NormalMods, p)
	}
	return b
}

func bodyBits(b Body) []uint32 {
	bl := func(v bool) float32 {
		if v {
			return 1
		}
		return 0
	}
	f := []float32{b.X, b.Y, b.Z, b.VY, b.Yaw, bl(b.OnGround), b.StepMs, b.StepDirX, b.StepDirZ, bl(b.Crouch), float32(b.PrevButtons),
		bl(b.Mounted), b.RideV, b.RideYaw, b.HopWaitMs, b.StaminaUsed, b.StaminaWaitMs, bl(b.Winded)}
	if len(f) != BodyStateLen {
		panic("bodyBits: update for the BodyState layout")
	}
	out := make([]uint32, len(f))
	for i, v := range f {
		out[i] = math.Float32bits(v)
	}
	return out
}

func TestDeterminism(t *testing.T) {
	p, w := testParams(t), fixtureWorld()
	ins := script(1000)
	a, b := runScript(w, p, ins), runScript(w, p, ins)
	if a != b {
		t.Fatalf("runs differ:\n%+v\n%+v", a, b)
	}
	if dist2D(a.X, a.Z, 32, 32) < 1 {
		t.Fatalf("script barely moved: %+v", a)
	}
}

var update = flag.Bool("update", false, "rewrite client/src/testdata/sim-fixture.json")

// TestWriteFixture checks client/src/testdata/sim-fixture.json (rewritten
// with `go test ./sim -run WriteFixture -update`): the same world, params and
// inputs as TestDeterminism plus the expected body as float32 bits.
// predict.test.ts replays it through the Wasm build.
func TestWriteFixture(t *testing.T) {
	tb, cb := realJSON(t)
	p, w := testParams(t), fixtureWorld()
	ins := script(1000)
	hb := make([]uint32, len(w.H))
	for i, h := range w.H {
		hb[i] = math.Float32bits(h)
	}
	type box struct {
		Min, Max [3]uint32
		ID       uint32
	}
	var boxes []box
	for _, bx := range w.Boxes {
		var b box
		for k := 0; k < 3; k++ {
			b.Min[k], b.Max[k] = math.Float32bits(bx.Min[k]), math.Float32bits(bx.Max[k])
		}
		b.ID = bx.ID
		boxes = append(boxes, b)
	}
	inputs := make([][3]uint32, len(ins))
	for i, in := range ins {
		inputs[i] = [3]uint32{uint32(in.Buttons), math.Float32bits(in.Yaw), math.Float32bits(in.Pitch)}
	}
	var checkpoints [][]uint32
	b := *spawn(w, 32, 32)
	start := bodyBits(b)
	var stepping, airborne, onBox, crouching, sliding, autoHops, sprints int
	for i, in := range ins {
		wait, used := b.HopWaitMs, b.StaminaUsed
		Step(&b, in, w, NormalMods, p)
		if b.StaminaUsed > used {
			sprints++
		}
		if b.HopWaitMs > wait {
			autoHops++
		}
		if (i+1)%100 == 0 {
			checkpoints = append(checkpoints, bodyBits(b))
		}
		if b.Stepping() {
			stepping++
		}
		if !b.OnGround {
			airborne++
		}
		if b.Crouch {
			crouching++
		}
		if !b.OnGround && tooSteep(w, p, b.X, b.Z) && b.Y-w.HeightAt(b.X, b.Z) < 0.01 {
			sliding++
		}
		if b.OnGround && b.Y > w.HeightAt(b.X, b.Z)+0.01 {
			onBox++
		}
	}
	t.Logf("ticks stepping=%d airborne=%d onBox=%d crouching=%d sliding=%d autoHops=%d sprints=%d", stepping, airborne, onBox, crouching, sliding, autoHops, sprints)
	if stepping == 0 || airborne == 0 || onBox == 0 || crouching == 0 || sliding == 0 || autoHops == 0 || sprints == 0 {
		t.Fatal("fixture script does not exercise step/jump/box/crouch/slide/auto hop/sprint")
	}
	// M14: then the same body rides (gear multipliers set) through rideScript
	footFinal := bodyBits(b)
	b.Mount(0.7)
	b.PrevButtons = 0
	rideStart := bodyBits(b)
	rIns := rideScript(900)
	var rideChecks [][]uint32
	var hops, turnsFast int
	for i, in := range rIns {
		was := b.OnGround
		Step(&b, in, w, fixtureRideMods, p)
		if (i+1)%100 == 0 {
			rideChecks = append(rideChecks, bodyBits(b))
		}
		if was && !b.OnGround && b.VY > 0 {
			hops++
		}
		if b.Mounted && b.RideV > p.Speed*1.5 {
			turnsFast++
		}
	}
	t.Logf("ride hops=%d fast=%d mounted=%v", hops, turnsFast, b.Mounted)
	if hops == 0 || turnsFast == 0 || b.Mounted {
		t.Fatal("ride script does not hop, reach speed and get off")
	}
	rIn := make([][3]uint32, len(rIns))
	for i, in := range rIns {
		rIn[i] = [3]uint32{uint32(in.Buttons), math.Float32bits(in.Yaw), math.Float32bits(in.Pitch)}
	}
	fx := map[string]any{
		"comment": "generated by go test ./sim (TestWriteFixture); do not edit",
		"ride": map[string]any{
			"start": rideStart, "inputs": rIn, "every": 100, "checkpoints": rideChecks, "final": bodyBits(b),
			"mods": []uint32{math.Float32bits(fixtureRideMods.SpeedMul), 0, 0,
				math.Float32bits(fixtureRideMods.Ride.Speed), math.Float32bits(fixtureRideMods.Ride.Accel), math.Float32bits(fixtureRideMods.Ride.Turn)},
		},
		"buttons":     ButtonNames(),
		"tuningJSON":  string(tb),
		"configJSON":  string(cb),
		"n":           w.N,
		"size":        w.Size,
		"cell":        w.Cell,
		"heightBits":  hb,
		"boxes":       boxes,
		"start":       start,
		"inputs":      inputs,
		"every":       100,
		"checkpoints": checkpoints,
		"final":       footFinal,
	}
	out, err := json.Marshal(fx)
	if err != nil {
		t.Fatal(err)
	}
	out = append(out, '\n')
	const path = "../client/src/testdata/sim-fixture.json"
	if old, _ := os.ReadFile(path); bytes.Equal(old, out) {
		return
	}
	if !*update {
		t.Fatalf("%s is stale; run go test ./sim -run WriteFixture -update", path)
	}
	if err := os.MkdirAll("../client/src/testdata", 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, out, 0o644); err != nil {
		t.Fatal(err)
	}
	t.Logf("wrote %s", path)
}

// slopeWorld has terrain h(x) along X, flat along Z.
func slopeWorld(h func(x float64) float64) *World {
	const n = 33
	w := &World{Size: 64, Cell: 2, N: n, H: make([]float32, n*n)}
	for z := 0; z < n; z++ {
		for x := 0; x < n; x++ {
			w.H[z*n+x] = float32(h(float64(x) * 2))
		}
	}
	return w
}

type gait struct {
	name string
	mul  float32
	btn  uint16
}

var gaits = []gait{
	{"full", 1, BtnFwd}, {"0.6", 0.6, BtnFwd}, {"0.3", 0.3, BtnFwd}, {"diagonal", 1, BtnFwd | BtnRight},
}

const yawEast = -math.Pi / 2 // forward = +X, right = +Z

func TestCliffBlocksAtAnySpeed(t *testing.T) {
	p := testParams(t)
	w := slopeWorld(func(x float64) float64 { return 3 * min(max(x-20, 0), 2) }) // 6 m cliff, slope 3 (~72°)
	for _, g := range gaits {
		b := spawn(w, 10, 20)
		for i := 0; i < 300; i++ { // 0.3 needs ~200 ticks to reach the cliff
			Step(b, Input{Buttons: g.btn, Yaw: yawEast}, w, Mods{SpeedMul: g.mul}, p)
		}
		if b.Y > 0.5 || b.X > 20.5 || b.X < 19 {
			t.Errorf("%s: climbed the cliff: x=%v y=%v", g.name, b.X, b.Y)
		}
	}
}

func TestWalkableSlopeAtAnySpeed(t *testing.T) {
	p := testParams(t)
	k := math.Tan(40 * math.Pi / 180)
	w := slopeWorld(func(x float64) float64 { return k * x })
	for _, g := range gaits {
		b := spawn(w, 5, 20)
		for i := 0; i < 60; i++ {
			Step(b, Input{Buttons: g.btn, Yaw: yawEast}, w, Mods{SpeedMul: g.mul}, p)
			if h := w.HeightAt(b.X, b.Z); math.Abs(float64(b.Y-h)) > 1e-4 {
				t.Fatalf("%s tick %d: y=%v ground=%v", g.name, i, b.Y, h)
			}
		}
		want := 2 * float64(p.Speed) * float64(g.mul) // 2 s of walking
		if g.btn&BtnRight != 0 {
			want /= math.Sqrt2
		}
		if got := float64(b.X - 5); math.Abs(got-want) > 0.02 {
			t.Errorf("%s: x advanced %v want %v", g.name, got, want)
		}
	}
}

func TestRampUnderBridge(t *testing.T) {
	p := testParams(t)
	w := slopeWorld(func(x float64) float64 { return 0.1 * x })
	w.SetBoxes([]Box{{Min: [3]float32{10, 3, 0}, Max: [3]float32{40, 3.5, 64}}})
	b := spawn(w, 5, 32)
	for i := 0; i < 150; i++ {
		Step(b, Input{Buttons: BtnFwd, Yaw: yawEast}, w, NormalMods, p)
		if b.Y+p.Height > 3 {
			t.Fatalf("tick %d: head entered the deck: y=%v x=%v", i, b.Y, b.X)
		}
	}
	if b.X < 10 {
		t.Fatalf("never went under the bridge: x=%v", b.X)
	}
}

func TestJumpHeadInsideDeck(t *testing.T) {
	p, w := testParams(t), flatWorld(0)
	w.SetBoxes([]Box{{Min: [3]float32{28, 1.5, 28}, Max: [3]float32{36, 2, 36}}}) // placed over the head
	b := spawn(w, 32, 32)
	maxY := float32(0)
	for i := 0; i < 40; i++ {
		btn := BtnFwd
		if i == 0 {
			btn |= BtnJump
		}
		Step(b, Input{Buttons: btn}, w, NormalMods, p)
		maxY = max(maxY, b.Y)
	}
	if maxY > 1e-4 || b.Y != 0 || !b.OnGround {
		t.Fatalf("rose into/onto the deck: max %v final %+v", maxY, b)
	}
	if b.Z > 28-p.Radius {
		t.Fatalf("could not walk out from under it: z=%v", b.Z)
	}
}

func TestStepEdgeTriggered(t *testing.T) {
	p, w := testParams(t), flatWorld(0)
	b := spawn(w, 32, 32)
	run(b, w, p, 60, BtnStepR, 0) // held for two step lengths
	if d := float64(b.X - 32); math.Abs(d-3.5) > 0.05 || b.Stepping() {
		t.Fatalf("holding chained steps: dx=%v stepping=%v", d, b.Stepping())
	}
	run(b, w, p, 1, 0, 0)
	run(b, w, p, 30, BtnStepR, 0) // release and press again
	if d := float64(b.X - 32); math.Abs(d-7) > 0.1 {
		t.Fatalf("re-press did not step: dx=%v", d)
	}
}

func TestNonFiniteYaw(t *testing.T) {
	p, w := testParams(t), flatWorld(0)
	b := spawn(w, 32, 32)
	run(b, w, p, 1, BtnFwd, 0)
	for _, y := range []float32{float32(math.NaN()), float32(math.Inf(1)), float32(math.Inf(-1))} {
		run(b, w, p, 3, BtnFwd, y)
	}
	if b.Yaw != 0 || b.X != 32 || b.Z >= 32 || !finite(b.Z) || !finite(b.StepDirX) {
		t.Fatalf("non-finite yaw: %+v", b)
	}
}

func TestParamsRequireAll(t *testing.T) {
	tb, cb := realJSON(t)
	for _, k := range []string{"step_startup_ms", "step_recovery_ms"} {
		var c, tu map[string]any
		json.Unmarshal(cb, &c)
		json.Unmarshal(tb, &tu)
		delete(c, k)
		delete(tu, k) // the tuning override counts as present
		cj, _ := json.Marshal(c)
		tj, _ := json.Marshal(tu)
		if _, err := ParamsFromJSON(tj, cj); err == nil {
			t.Errorf("missing %s accepted", k)
		}
	}
	var tm map[string]any
	json.Unmarshal(tb, &tm)
	for _, v := range []any{nil, 0, 90} {
		if v == nil {
			delete(tm, "max_walk_slope_deg")
		} else {
			tm["max_walk_slope_deg"] = v
		}
		tj, _ := json.Marshal(tm)
		if _, err := ParamsFromJSON(tj, cb); err == nil {
			t.Errorf("max_walk_slope_deg=%v accepted", v)
		}
	}
}

// diagWorld rises at angle deg along the (+X,+Z) diagonal, starting where
// (x+z)/√2 = start.
func diagWorld(deg, start float64) *World {
	const n = 33
	k := math.Tan(deg * math.Pi / 180)
	w := &World{Size: 64, Cell: 2, N: n, H: make([]float32, n*n)}
	for z := 0; z < n; z++ {
		for x := 0; x < n; x++ {
			s := float64(x+z) * 2 / math.Sqrt2
			w.H[z*n+x] = float32(k * max(s-start, 0))
		}
	}
	return w
}

const yawNE = -3 * math.Pi / 4 // forward = (+X,+Z)/√2

func TestDiagonalSlopeLimit(t *testing.T) {
	p := testParams(t)
	w := diagWorld(50, 20)
	for _, g := range gaits[:3] {
		b := spawn(w, 8, 8)
		for i := 0; i < 400; i++ {
			Step(b, Input{Buttons: g.btn, Yaw: yawNE}, w, Mods{SpeedMul: g.mul}, p)
		}
		if b.Y > 1 { // bilinear smoothing makes the foot of the kink gentler than 45° for ~0.5 m
			t.Errorf("%s: climbed a diagonal 50° slope: %+v", g.name, b)
		}
	}
	w = diagWorld(40, 0)
	for _, g := range gaits[:3] {
		b := spawn(w, 5, 5)
		for i := 0; i < 60; i++ {
			Step(b, Input{Buttons: g.btn, Yaw: yawNE}, w, Mods{SpeedMul: g.mul}, p)
			if h := w.HeightAt(b.X, b.Z); math.Abs(float64(b.Y-h)) > 1e-3 || !b.OnGround {
				t.Fatalf("%s tick %d: y=%v ground=%v", g.name, i, b.Y, h)
			}
		}
		if d := dist2D(b.X, b.Z, 5, 5); math.Abs(d-2*float64(p.Speed)*float64(g.mul)) > 0.02 {
			t.Errorf("%s: diagonal 40° moved %v", g.name, d)
		}
	}
}

func cliffWorld() *World {
	return slopeWorld(func(x float64) float64 { return 3 * min(max(x-20, 0), 2) })
}

func TestCliffJumpClimbFails(t *testing.T) {
	p, w := testParams(t), cliffWorld()
	b := spawn(w, 15, 20)
	maxY := float32(0)
	for i := 0; i < 600; i++ {
		Step(b, Input{Buttons: BtnFwd | BtnJump, Yaw: yawEast}, w, NormalMods, p)
		maxY = max(maxY, b.Y)
	}
	if maxY > 2 || b.X > 21 {
		t.Fatalf("jump-climbed the cliff: max y %v, final %+v", maxY, b)
	}
}

func TestSlideOffCliffFace(t *testing.T) {
	p, w := testParams(t), cliffWorld()
	b := spawn(w, 21, 20) // on the face, 3 m up
	Step(b, Input{Buttons: BtnJump}, w, NormalMods, p)
	if b.VY > 0 {
		t.Fatal("jumped off a too-steep face")
	}
	run(b, w, p, 60, 0, 0)
	if b.X > 20.05 || b.Y > 0.01 || !b.OnGround || b.Z != 20 {
		t.Fatalf("did not slide to the foot: %+v", b)
	}
}

func insideAny(w *World, b *Body, p *Params) *Box {
	for i := range w.Boxes {
		if inside3D(&w.Boxes[i], b, p) {
			return &w.Boxes[i]
		}
	}
	return nil
}

func TestSlideIntoBox(t *testing.T) {
	p := testParams(t)
	for _, top := range []float32{2, 1} {
		w := cliffWorld()
		w.SetBoxes([]Box{{Min: [3]float32{17, -1, 18}, Max: [3]float32{20.2, top, 22}}})
		b := spawn(w, 21.9, 20)
		for i := 0; i < 120; i++ {
			Step(b, Input{}, w, NormalMods, p)
			if bx := insideAny(w, b, p); bx != nil {
				t.Fatalf("top %v tick %d: slid into the box: %+v", top, i, b)
			}
		}
		if !b.OnGround || (b.Y != top && b.X < 20.2+p.Radius) {
			t.Fatalf("top %v: neither on the box nor stopped at its side: %+v", top, b)
		}
		run(b, w, p, 60, BtnFwd, math.Pi/2) // walk west: must not pass through the box
		if insideAny(w, b, p) != nil {
			t.Fatalf("top %v: walked into the box: %+v", top, b)
		}
	}
}

func TestSteepAtMapEdge(t *testing.T) {
	p := testParams(t)
	w := slopeWorld(func(x float64) float64 { return 3 * min(x, 2) }) // face runs down into the x=0 edge
	b := spawn(w, 1, 20)
	run(b, w, p, 60, 0, 0)
	if b.X != 0 || !b.OnGround || b.Y != 0 {
		t.Fatalf("not grounded at the map edge: %+v", b)
	}
	Step(b, Input{Buttons: BtnJump}, w, NormalMods, p)
	if b.VY <= 0 {
		t.Fatalf("cannot jump at the map edge: %+v", b)
	}
}

// invariantWorld has three too-steep faces, each carrying boxes (bottom
// -10) whose tops are set from the terrain at the box's uphill edge: 0.6 and
// 0.2 m below it (buried uphill, sticking out downhill, so a body sliding
// down the face reaches the top), 0.1 and 0.3 m above it (within StepUp: the
// top catches the slide), 0.8 and 2.5 m above it (the uphill side wedges a
// sliding body). A deck 1.2 m above face A's middle is half buried in the
// face (bodies slide under and over it), a wall stands on the high plateau,
// and four low decks over flat ground bump jumping heads.
//
//	face A: rises 6 m toward +X over x 20–22 (slides go -X)
//	face B: rises 5 m toward -Z over z 46–44 (slides go +Z)
//	face C: rises 6 m toward +X+Z over x+z 96–100 (slides go diagonally)
func invariantWorld() *World {
	const n = 33
	w := &World{Size: 64, Cell: 2, N: n, H: make([]float32, n*n)}
	for z := 0; z < n; z++ {
		for x := 0; x < n; x++ {
			fx, fz := float64(x*2), float64(z*2)
			h := 3*min(max(fx-20, 0), 2) + 2.5*min(max(46-fz, 0), 2) + 1.5*min(max(fx+fz-96, 0), 4)
			w.H[z*n+x] = float32(h)
		}
	}
	offs := []float32{-0.6, -0.2, 0.1, 0.3, 0.8, 2.5} // top minus the surface at the uphill edge
	var boxes []Box
	add := func(minX, minZ, maxX, maxZ, ux, uz, off float32) {
		top := w.HeightAt(ux, uz) + off
		boxes = append(boxes, Box{Min: [3]float32{minX, -10, minZ}, Max: [3]float32{maxX, top, maxZ}})
	}
	for i, off := range offs {
		z0 := 48 + 2.5*float32(i) // face A, low ground side (x < 20 is flat at 0)
		add(18, z0, 21, z0+2, 21, z0+1, off)
		x0 := 2 + 3*float32(i) // face B, foot at z 46
		add(x0, 45, x0+2, 48, x0+1, 45, off)
		c := 40 + 3*float32(i) // face C, box spanning x+z 96–100
		add(c, 96-c, c+2, 98-c, c+2, 98-c, off)
	}
	deckY := w.HeightAt(21, 62) + 1.2 // over face A, ~1.2 m above its middle
	boxes = append(boxes,
		Box{Min: [3]float32{17, deckY, 61}, Max: [3]float32{24, deckY + 0.5, 64}},
		Box{Min: [3]float32{30, -10, 20}, Max: [3]float32{31, 20, 30}}, // wall on the high plateau
		// low decks (the last four): jumping heads bump into their undersides.
		// At 7.6042 and 7.3317, float32 (Min-Height)+Height > Min.
		Box{Min: [3]float32{4, 2.3, 52}, Max: [3]float32{12, 2.8, 58}},    // ground 0
		Box{Min: [3]float32{4, 7.6042, 20}, Max: [3]float32{12, 8.1, 28}}, // ground 5
		Box{Min: [3]float32{2, 7.3317, 30}, Max: [3]float32{10, 7.8, 38}}, // ground 5
		Box{Min: [3]float32{40, 13.3, 4}, Max: [3]float32{50, 14, 12}},    // ground 11
	)
	for i := range boxes {
		boxes[i].ID = uint32(i + 1)
	}
	w.SetBoxes(boxes)
	return w
}

// TestNeverInsideBox runs seeded random walks (many starting on the steep
// faces) over invariantWorld: no tick may end with the body inside a box.
// It also counts slides caught by a box top, slides wedged against a box
// side and ticks ending with the head right under a box (jump into a deck),
// and requires all three, so those paths are really exercised.
func TestNeverInsideBox(t *testing.T) {
	p, w := testParams(t), invariantWorld()
	var caught, wedged, slides, bumps int
	slideObserver = func(b *Body, c, wg bool) {
		slides++
		if c {
			caught++
		}
		if wg {
			for i := range w.Boxes {
				bx := &w.Boxes[i]
				if bx.overlapXZ(b.X, b.Z, p.Radius+0.01) && bx.Min[1] < b.Y+p.Height && bx.Max[1] > b.Y {
					wedged++
					break
				}
			}
		}
	}
	defer func() { slideObserver = nil }()
	for seed := uint32(1); seed <= 80; seed++ {
		s := seed * 2654435761
		rnd := func() uint32 { s = s*1664525 + 1013904223; return s >> 8 }
		u := func(lo, hi float32) float32 { return lo + (hi-lo)*float32(rnd()%10000)/10000 }
		var x, z float32
		switch seed % 5 {
		case 0:
			x, z = u(0, 64), u(0, 64)
		case 1: // face A
			x, z = u(20, 22), u(46, 64)
		case 2: // face B
			x, z = u(0, 20), u(44, 46)
		case 3: // face C
			x = u(36, 60)
			z = 96 + u(0, 4) - x
		case 4: // under a low deck
			d := w.Boxes[len(w.Boxes)-4+int(seed/5%4)]
			x, z = u(d.Min[0], d.Max[0]), u(d.Min[2], d.Max[2])
		}
		b := spawn(w, x, z)
		if insideAny(w, b, p) != nil {
			continue
		}
		var in Input
		hold := 0
		for i := 0; i < 2000; i++ {
			if hold--; hold <= 0 {
				hold = int(rnd()%30) + 1
				in = Input{Buttons: uint16(rnd()) & 0x1ff, Yaw: float32(rnd()%6283) / 1000}
				if rnd()%3 != 0 {
					in.Buttons &^= BtnCrouch
				}
				if rnd()%3 == 0 {
					in.Buttons = 0
				}
			}
			Step(b, in, w, Mods{SpeedMul: []float32{1, 0.6, 0.3}[seed%3]}, p)
			if bx := insideAny(w, b, p); bx != nil {
				t.Fatalf("seed %d tick %d: inside box %d %+v: %+v", seed, i, bx.ID, *bx, b)
			}
			for j := range w.Boxes { // head stopped right under a box
				if bx := &w.Boxes[j]; bx.overlapXZ(b.X, b.Z, p.Radius) && b.Y < bx.Min[1] && bx.Min[1]-(b.Y+p.Height) < 1e-3 {
					bumps++
				}
			}
		}
	}
	t.Logf("slides %d, caught by a box top %d, wedged against a box %d, head under a box %d", slides, caught, wedged, bumps)
	if caught == 0 || wedged == 0 || bumps == 0 {
		t.Fatal("random walks never had a slide caught by / wedged against a box, or never bumped a ceiling")
	}
}
