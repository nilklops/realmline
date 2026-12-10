package sim

import (
	"math"
	"testing"
)

// bigFlat is a 400 m square at height 0 (room to gallop).
func bigFlat() *World {
	const n = 101
	return &World{Size: 400, Cell: 4, N: n, H: make([]float32, n*n)}
}

func mounted(w *World, x, z, yaw float32) *Body {
	b := spawn(w, x, z)
	b.Mount(yaw)
	return b
}

func rideN(b *Body, w *World, p *Params, m Mods, ticks int, btn uint16, yaw float32) {
	for i := 0; i < ticks; i++ {
		Step(b, Input{Buttons: btn, Yaw: yaw}, w, m, p)
	}
}

// TestRideSpeedAndMomentum: the horse speeds up to speed_mul × walk over a
// couple of seconds, coasts to a stop when the keys are let go, and gear
// and slows scale the top speed.
func TestRideSpeedAndMomentum(t *testing.T) {
	p, w := testParams(t), bigFlat()
	top := p.Speed * p.RideSpeedMul
	if math.Abs(float64(top)-6.5*1.8) > 1e-4 {
		t.Fatalf("top %v", top)
	}
	b := mounted(w, 200, 380, 0)
	rideN(b, w, p, NormalMods, 15, BtnFwd, 0) // 0.5 s
	if b.RideV <= 0 || b.RideV >= top*0.5 {
		t.Fatalf("after 0.5 s RideV %v: want speeding up, under half of %v", b.RideV, top)
	}
	rideN(b, w, p, NormalMods, 75, BtnFwd, 0) // 3 s in all
	if b.RideV != top {
		t.Fatalf("after 3 s RideV %v, want top %v", b.RideV, top)
	}
	z0 := b.Z
	rideN(b, w, p, NormalMods, 30, BtnFwd, 0)
	if d := z0 - b.Z; math.Abs(float64(d)-float64(top)) > 0.05 {
		t.Fatalf("1 s at top covered %v m, want %v", d, top)
	}
	// let go: it coasts some metres, then stops
	z0 = b.Z
	rideN(b, w, p, NormalMods, 60, 0, 0)
	if b.RideV != 0 || z0-b.Z < 3 {
		t.Fatalf("coast: RideV %v, coasted %v m", b.RideV, z0-b.Z)
	}
	// gear and a slow
	for _, c := range []struct {
		m    Mods
		want float32
	}{
		{Mods{SpeedMul: 1, Ride: RideMods{Speed: 1.06}}, top * 1.06},
		{Mods{SpeedMul: 0.8}, top * 0.8},
	} {
		b := mounted(w, 200, 380, 0)
		rideN(b, w, p, c.m, 150, BtnFwd, 0)
		if math.Abs(float64(b.RideV-c.want)) > 1e-3 {
			t.Errorf("%+v: top %v, want %v", c.m, b.RideV, c.want)
		}
	}
}

// TestRideTurnsWideAtSpeed: a 90° turn asked at a gallop takes longer and
// sweeps a wider arc than the same turn from a walk; the heading follows the
// wanted direction, not the camera, and a U-turn slows the horse.
func TestRideTurnsWideAtSpeed(t *testing.T) {
	p, w := testParams(t), bigFlat()
	turn := func(warm int) (ticks int, sideways float32) {
		b := mounted(w, 50, 350, 0)
		rideN(b, w, p, NormalMods, warm, BtnFwd, 0)
		x0 := b.X
		for ticks = 1; ticks < 300; ticks++ {
			Step(b, Input{Buttons: BtnRight, Yaw: 0}, w, NormalMods, p) // wanted: +X (yaw −π/2)
			if math.Abs(float64(b.RideYaw+math.Pi/2)) < 1e-3 {
				break
			}
		}
		return ticks, b.X - x0
	}
	slowT, _ := turn(3)
	fastT, fastSide := turn(150)
	if !(fastT > slowT*3/2) {
		t.Fatalf("turn ticks: from a walk %d, from a gallop %d (want the gallop much slower)", slowT, fastT)
	}
	if fastSide < 2 {
		t.Fatalf("gallop turn swept %v m sideways, want a wide arc", fastSide)
	}
	// a U-turn: the speed drops toward 0.3 of top while the heading swings
	b := mounted(w, 200, 300, 0)
	rideN(b, w, p, NormalMods, 150, BtnFwd, 0)
	rideN(b, w, p, NormalMods, 20, BtnBack, 0)
	if b.RideV > p.Speed*p.RideSpeedMul*0.75 {
		t.Fatalf("U-turn kept speed %v", b.RideV)
	}
}

// TestRideGetOff: Mount, Cast and Crouch presses get off (the horse stops);
// steps do nothing while riding; a held Mount after the press does not get
// back on (the server mounts, never the sim).
func TestRideGetOff(t *testing.T) {
	p, w := testParams(t), bigFlat()
	for _, btn := range []uint16{BtnMount, BtnCast, BtnCrouch} {
		b := mounted(w, 200, 300, 0)
		rideN(b, w, p, NormalMods, 60, BtnFwd, 0)
		Step(b, Input{Buttons: BtnFwd | btn}, w, NormalMods, p)
		if b.Mounted || b.RideV != 0 || b.RideYaw != 0 {
			t.Errorf("button %#x: still mounted %+v", btn, b)
		}
		rideN(b, w, p, NormalMods, 10, btn, 0)
		if b.Mounted {
			t.Errorf("button %#x held: mounted again", btn)
		}
	}
	// a press that was already held when mounting does not count
	b := mounted(w, 200, 300, 0)
	b.PrevButtons = BtnCast
	Step(b, Input{Buttons: BtnCast | BtnFwd}, w, NormalMods, p)
	if !b.Mounted {
		t.Fatal("a held cast got off")
	}
	// steps: no step while mounted
	x0 := b.X
	for i := 0; i < 20; i++ {
		btn := uint16(0)
		if i%2 == 0 {
			btn = BtnStepL
		}
		Step(b, Input{Buttons: btn}, w, NormalMods, p)
	}
	if b.Stepping() || math.Abs(float64(b.X-x0)) > 0.5 || !b.Mounted {
		t.Fatalf("stepped while mounted: %+v", b)
	}
}

// TestRideHopAndRoot: a mounted jump peaks above a jump on foot (it clears a
// bridge railing, TestRideJumpOverRailing); rooted stops the horse dead and it
// starts again from 0.
func TestRideHopAndRoot(t *testing.T) {
	p, w := testParams(t), bigFlat()
	peak := func(b *Body, m Mods) float32 {
		y0, top := b.Y, b.Y
		Step(b, Input{Buttons: BtnJump}, w, m, p)
		for i := 0; i < 60; i++ {
			Step(b, Input{}, w, m, p)
			top = max(top, b.Y)
		}
		return top - y0
	}
	foot := peak(spawn(w, 100, 100), NormalMods)
	hop := peak(mounted(w, 200, 200, 0), NormalMods)
	if !(hop > foot && hop > 1.1 && hop < 1.3) {
		t.Fatalf("hop %v m, jump %v m", hop, foot)
	}
	b := mounted(w, 200, 380, 0)
	rideN(b, w, p, NormalMods, 90, BtnFwd, 0)
	z0 := b.Z
	rideN(b, w, p, Mods{SpeedMul: 1, Rooted: true}, 5, BtnFwd, 0)
	if b.RideV != 0 || b.Z != z0 || !b.Mounted {
		t.Fatalf("rooted rider moved: %+v", b)
	}
	rideN(b, w, p, NormalMods, 1, BtnFwd, 0)
	if b.RideV > p.RideAccel/float32(p.Hz)+1e-4 {
		t.Fatalf("after a root the horse starts from 0, RideV %v", b.RideV)
	}
}

// TestRideWallBleedsSpeed: galloping into a wall leaves no speed stored up;
// sliding along it keeps the part along the wall.
func TestRideWallBleedsSpeed(t *testing.T) {
	p, w := testParams(t), bigFlat()
	w.SetBoxes([]Box{{Min: [3]float32{0, -1, 290}, Max: [3]float32{400, 5, 292}, ID: 1}})
	b := mounted(w, 200, 340, 0)
	rideN(b, w, p, NormalMods, 240, BtnFwd, 0)
	if b.RideV > 0.01 || b.Z < 292 {
		t.Fatalf("against the wall: RideV %v z %v", b.RideV, b.Z)
	}
	// slopes too steep stop it the same way; walkable slopes are climbed (the
	// usual rules): a ramp of 20° is ridden up
	r := slopeWorld(func(x float64) float64 { return math.Max(0, (x-20)*0.36) })
	c := mounted(r, 5, 32, -math.Pi/2)
	rideN(c, r, p, NormalMods, 150, BtnFwd, -math.Pi/2)
	if c.X < 40 || c.Y < 5 {
		t.Fatalf("ramp: %+v", c)
	}
}

// TestRideYawWrap: the heading stays in (-π, π] through many turns, and a
// garbage RideYaw from a state array is mapped back into range.
func TestRideYawWrap(t *testing.T) {
	p, w := testParams(t), bigFlat()
	b := mounted(w, 200, 200, 3)
	for i := 0; i < 600; i++ {
		Step(b, Input{Buttons: BtnFwd | BtnRight, Yaw: float32(i) * 0.05}, w, NormalMods, p)
		if b.RideYaw > math.Pi || b.RideYaw <= -math.Pi {
			t.Fatalf("tick %d RideYaw %v", i, b.RideYaw)
		}
	}
	for _, v := range []float32{1e9, -1e9, 7, -7, float32(math.Inf(1)), float32(math.NaN())} {
		if a := wrapPi(v); !(a > -math.Pi && a <= math.Pi) {
			t.Errorf("wrapPi(%v) = %v", v, a)
		}
	}
}

// rideAt gallops a horse at top speed toward -Z from z=130 (x=100) and presses
// Jump once at z <= jumpZ; it reports whether the body ended past z=95.
func rideAt(w *World, p *Params, jumpZ float32) bool {
	b := mounted(w, 100, 130, 0)
	b.Y = w.HeightAt(100, 130)
	b.RideV = p.Speed * p.RideSpeedMul
	jumped := false
	for i := 0; i < 150; i++ {
		btn := uint16(BtnFwd)
		if !jumped && b.Z <= jumpZ {
			btn |= BtnJump
			jumped = true
		}
		Step(b, Input{Buttons: btn}, w, NormalMods, p)
	}
	return b.Z < 95
}

// rideOver counts the takeoffs (0.5..12 m before the face at z=100, every
// 0.25 m) that get the horse over.
func rideOver(w *World, p *Params) (over, tried int) {
	for jz := float32(100.5); jz < 112; jz += 0.25 {
		tried++
		if rideAt(w, p, jz) {
			over++
		}
	}
	return over, tried
}

// faceWorld is a 200 m square of cell-m cells at rise for z < 100 (a steep
// face down to 0 at z = 100), with the boxes.
func faceWorld(cell, rise float32, boxes ...Box) *World {
	n := int(200/cell) + 1
	w := &World{Size: 200, Cell: cell, N: n, H: make([]float32, n*n)}
	for j := 0; j < n; j++ {
		if float32(j)*cell <= 100-cell {
			for i := 0; i < n; i++ {
				w.H[j*n+i] = rise
			}
		}
	}
	w.SetBoxes(boxes)
	return w
}

// TestRideJumpOverRailing: galloping at a bridge railing (1.1–1.2 m above the
// deck, 0.3 m deep; up to 1.4 m above lower ground beside a bridge), a
// well-timed mounted jump clears it (the apex plus the step-up in the air onto
// its top); the first ×0.6 hop did not.
func TestRideJumpOverRailing(t *testing.T) {
	p := testParams(t)
	old := *p
	old.RideHopMul = 0.6
	for _, h := range []float32{1.1, 1.2, 1.4} {
		w := faceWorld(2, 0, Box{Min: [3]float32{80, 0, 100}, Max: [3]float32{120, h, 100.3}})
		over, tried := rideOver(w, p)
		oldOver, _ := rideOver(w, &old)
		t.Logf("%.1f m railing: over from %d/%d takeoffs (×0.6 hop %d)", h, over, tried, oldOver)
		if over < 8 || oldOver != 0 {
			t.Fatalf("%.1f m railing: over from %d/%d takeoffs (×0.6 hop %d)", h, over, tried, oldOver)
		}
	}
}

// TestRideJumpNotOverWalls: the mounted jump still leaves plateau edges and
// ravine walls (2 m+ steep faces, on 1 m heightmap cells), a wall 1.8 m above
// the ground (澄峰's city wall) and tenkai_ruins' 1.7 m railings impassable,
// from any takeoff.
func TestRideJumpNotOverWalls(t *testing.T) {
	p := testParams(t)
	for _, c := range []struct {
		name string
		w    *World
	}{
		{"2 m face", faceWorld(1, 2)},
		{"3 m face", faceWorld(1, 3)},
		{"1.8 m wall", faceWorld(2, 0, Box{Min: [3]float32{80, 0, 98}, Max: [3]float32{120, 1.8, 100.3}})},
		{"1.7 m railing", faceWorld(2, 0, Box{Min: [3]float32{80, 0, 100}, Max: [3]float32{120, 1.7, 100.3}})},
	} {
		if over, tried := rideOver(c.w, p); over != 0 {
			t.Fatalf("%s: over from %d/%d takeoffs", c.name, over, tried)
		}
	}
}
