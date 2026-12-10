package sim

import (
	"math"
	"testing"
)

// hopWalk walks b with btn toward yaw for ticks and reports the auto hops
// (ticks where HopWaitMs was set) and whether it was ever airborne.
func hopWalk(b *Body, w *World, m Mods, p *Params, ticks int, btn uint16, yaw float32) (hops int, air bool) {
	for i := 0; i < ticks; i++ {
		wait := b.HopWaitMs
		Step(b, Input{Buttons: btn, Yaw: yaw}, w, m, p)
		if b.HopWaitMs > wait {
			hops++
		}
		air = air || !b.OnGround
	}
	return hops, air
}

// ledgeWorld is flat ground with a box ledge of height h whose face is at z=24
// (top spans z 16..24); bodies spawn at z=30 and walk toward -Z (yaw 0).
func ledgeWorld(h float32) *World {
	w := flatWorld(0)
	w.SetBoxes([]Box{{Min: [3]float32{28, 0, 16}, Max: [3]float32{36, h, 24}}})
	return w
}

func TestAutoHopOntoLedge(t *testing.T) {
	p := testParams(t)
	w := ledgeWorld(0.8)
	b := spawn(w, 32, 30)
	hops, _ := hopWalk(b, w, NormalMods, p, 45, BtnFwd, 0)
	if hops != 1 || !b.OnGround || b.Y != 0.8 || b.Z > 23 {
		t.Fatalf("0.8 m face: hops %d, %+v", hops, b)
	}
	// a small hop: it clears the ledge, and peaks lower than one onto a HopMax ledge
	// (the air step-up onto a box top keeps the upward speed, so it rises past the top)
	b = spawn(w, 32, 30)
	apex := float32(0)
	for i := 0; i < 45; i++ {
		Step(b, Input{Buttons: BtnFwd}, w, NormalMods, p)
		apex = max(apex, b.Y)
	}
	if apex <= 0.8 || apex > 1.25 {
		t.Fatalf("apex %v", apex)
	}
	// at the limit: a 1.0 m face is still hopped onto
	w = ledgeWorld(p.HopMax)
	b = spawn(w, 32, 30)
	if hops, _ := hopWalk(b, w, NormalMods, p, 45, BtnFwd, 0); hops != 1 || b.Y != p.HopMax || !b.OnGround {
		t.Fatalf("%v m face: hops %d, %+v", p.HopMax, hops, b)
	}
}

func TestAutoHopNotTooHigh(t *testing.T) {
	p := testParams(t)
	if p.HopMax != 1.25 {
		t.Fatalf("hop_max_m %v: the tests and the map survey (mapdata/hopfaces_test.go) assume 1.25", p.HopMax)
	}
	w := ledgeWorld(p.HopMax + 0.05)
	b := spawn(w, 32, 30)
	hops, air := hopWalk(b, w, NormalMods, p, 90, BtnFwd, 0)
	if hops != 0 || air || b.Y != 0 || math.Abs(float64(b.Z-24-p.Radius)) > 0.01 {
		t.Fatalf("%v m face: hops %d air %v, %+v", p.HopMax+0.05, hops, air, b)
	}
}

// A bridge's railing (a box narrower than the body) is no landing, though it is within HopMax: walking into it
// along a high deck does not hop the body onto it (and over the side). A wide box of the same height is hopped onto.
func TestAutoHopNotOntoRailing(t *testing.T) {
	p := testParams(t)
	for _, c := range []struct {
		depth float32
		hops  int
	}{{0.3, 0}, {2 * p.Radius, 1}} {
		w := flatWorld(0)
		w.SetBoxes([]Box{{Min: [3]float32{28, 0, 24 - c.depth}, Max: [3]float32{36, 1.2, 24}}})
		b := spawn(w, 32, 30)
		hops, air := hopWalk(b, w, NormalMods, p, 40, BtnFwd, 0)
		if hops != c.hops || (c.hops == 0 && (air || b.Y != 0)) {
			t.Fatalf("1.2 m box %v m deep: hops %d air %v %+v", c.depth, hops, air, b)
		}
	}
}

// climbable is the highest ledge (in 0.01 m steps from 0.5 m) that a body walking from z=30 toward it ends up on, the
// world made by mk(h) with its top over z 0..24 (4 s of walking: a missed jump is tried again); jump holds Space and
// turns the auto hop off.
func climbable(p *Params, mk func(h float32) *World, jump bool) float32 {
	m, btn := NormalMods, uint16(BtnFwd)
	if jump {
		m.NoHop = true
		btn |= BtnJump
	}
	best := float32(0)
	for h := float32(0.5); h <= 2.5; h += 0.01 {
		w := mk(h)
		b := spawn(w, 32, 30)
		for i := 0; i < 120; i++ {
			Step(b, Input{Buttons: btn}, w, m, p)
		}
		if b.Z < 23 && b.Y > h-0.05 {
			best = h
		}
	}
	return best
}

// The auto hop climbs no higher than a player does with Space (the jump's apex JumpVel²/2|g| ≈ 1.06 m plus the
// step-up in the air): on box ledges and on a 1 m heightmap's banks (the war maps' finest; their steep banks are
// cut in whole cells). Plateaus and ravines (2 m and up) stay barriers to both.
func TestAutoHopWithinSpaceReach(t *testing.T) {
	p := testParams(t)
	ledge := func(h float32) *World { // a deep ledge: its top over z 0..24
		w := flatWorld(0)
		w.SetBoxes([]Box{{Min: [3]float32{28, 0, 0}, Max: [3]float32{36, h, 24}}})
		return w
	}
	bank := func(h float32) *World { // 1 m cells: flat at 0 for z > 25, h for z ≤ 24, one steep cell between
		const n = 65
		w := &World{Size: 64, Cell: 1, N: n, H: make([]float32, n*n)}
		for j := 0; j <= 24; j++ {
			for i := 0; i < n; i++ {
				w.H[j*n+i] = h
			}
		}
		return w
	}
	for _, c := range []struct {
		name string
		mk   func(float32) *World
	}{{"box ledge", ledge}, {"1 m bank", bank}} {
		hop, jump := climbable(p, c.mk, false), climbable(p, c.mk, true)
		t.Logf("%s: auto hop climbs %.2f m, Space %.2f m", c.name, hop, jump)
		if hop > jump || hop < p.HopMax-0.015 || jump >= 2 {
			t.Fatalf("%s: auto hop climbs %.2f m, Space %.2f m (hop_max_m %v)", c.name, hop, jump, p.HopMax)
		}
	}
}

func TestAutoHopNotForStepUp(t *testing.T) {
	p := testParams(t)
	w := ledgeWorld(0.3)
	b := spawn(w, 32, 30)
	hops, air := hopWalk(b, w, NormalMods, p, 45, BtnFwd, 0)
	if hops != 0 || air || b.Y != 0.3 || b.Z > 23 {
		t.Fatalf("0.3 m face: hops %d air %v, %+v", hops, air, b)
	}
}

func TestAutoHopNotWhenCrouchingOrRooted(t *testing.T) {
	p := testParams(t)
	w := ledgeWorld(0.8)
	b := spawn(w, 32, 24+p.Radius+0.01) // flush against the face
	if hops, air := hopWalk(b, w, NormalMods, p, 30, BtnFwd|BtnCrouch, 0); hops != 0 || air || b.Y != 0 {
		t.Fatalf("crouching: hops %d air %v %+v", hops, air, b)
	}
	b = spawn(w, 32, 24+p.Radius+0.01)
	if hops, air := hopWalk(b, w, Mods{SpeedMul: 1, Rooted: true}, p, 30, BtnFwd, 0); hops != 0 || air || b.Y != 0 {
		t.Fatalf("rooted: hops %d air %v %+v", hops, air, b)
	}
	// Mods.NoHop (server-side dashes and pushes)
	b = spawn(w, 32, 30)
	if hops, air := hopWalk(b, w, Mods{SpeedMul: 1, NoHop: true}, p, 45, BtnFwd, 0); hops != 0 || air || b.Y != 0 {
		t.Fatalf("NoHop: hops %d air %v %+v", hops, air, b)
	}
	// mounted: the horse hops on Jump only
	b = spawn(w, 32, 30)
	b.Mount(0)
	if hops, air := hopWalk(b, w, NormalMods, p, 90, BtnFwd, 0); hops != 0 || air || b.Y != 0 {
		t.Fatalf("mounted: hops %d air %v %+v", hops, air, b)
	}
	// standing still against it: no hop
	b = spawn(w, 32, 24+p.Radius+0.01)
	if hops, air := hopWalk(b, w, NormalMods, p, 30, 0, 0); hops != 0 || air {
		t.Fatalf("idle: hops %d air %v", hops, air)
	}
}

func TestAutoHopCooldown(t *testing.T) {
	p := testParams(t)
	w := ledgeWorld(0.8)
	b := spawn(w, 32, 24+p.Radius+0.01)
	b.HopWaitMs = p.tickMs(6) // as if it had hopped a while ago: 6 ticks left
	full := p.tickMs(p.hopCooldownTicks())
	if full < p.HopCooldownMs {
		t.Fatalf("cooldown %v < %v", full, p.HopCooldownMs)
	}
	for i := 1; i <= 10; i++ {
		Step(b, Input{Buttons: BtnFwd}, w, NormalMods, p)
		if b.HopWaitMs == full {
			if want := 6; i != want {
				t.Fatalf("hopped on tick %d, want %d (cooldown left)", i, want)
			}
			return
		}
		if !b.OnGround {
			t.Fatalf("tick %d: off the ground during the cooldown %+v", i, b)
		}
	}
	t.Fatal("never hopped after the cooldown")
}

// A body that hops into a ledge it cannot reach in one go (a box over it caps
// the rise) does not hop again every tick: one hop per cooldown at most.
func TestAutoHopNotEveryTick(t *testing.T) {
	p := testParams(t)
	w := ledgeWorld(0.8)
	b := spawn(w, 32, 30)
	ticks := int(p.HopCooldownMs/p.tickMs(1)) * 3
	n := 0
	for i := 0; i < ticks; i++ {
		wait := b.HopWaitMs
		Step(b, Input{Buttons: BtnFwd}, w, NormalMods, p)
		if b.HopWaitMs > wait {
			n++
			if wait > 0 {
				t.Fatalf("tick %d: hopped with cooldown %v left", i, wait)
			}
		}
	}
	if n > 1 {
		t.Fatalf("%d hops onto one ledge", n)
	}
}

// bankWorld is a fine heightmap (Cell 0.25 m): flat at 0 west of x=20, a
// bank rising rise m over one cell, flat on top. Steep (rise/0.25 ≫ 1).
func bankWorld(rise float32) *World {
	const n = 161 // 40 m
	w := &World{Size: 40, Cell: 0.25, N: n, H: make([]float32, n*n)}
	for z := 0; z < n; z++ {
		for x := 0; x < n; x++ {
			if float32(x)*0.25 > 20 {
				w.H[z*n+x] = rise
			}
		}
	}
	return w
}

func TestAutoHopSteepBank(t *testing.T) {
	p := testParams(t)
	// 0.7 m over one cell is 45° across the ±Radius window (not too steep) and
	// each substep rises < StepUp: it is walked up
	w := bankWorld(0.7)
	b := spawn(w, 15, 20)
	hopWalk(b, w, NormalMods, p, 60, BtnFwd, yawEast)
	if b.Y != 0.7 || !b.OnGround || b.X < 22 {
		t.Fatalf("0.7 m bank: %+v", b)
	}
	// 0.9 m is too steep to walk: climbed by an auto hop
	w = bankWorld(0.9)
	if !tooSteep(w, p, 20.1, 20) {
		t.Fatal("0.9 m bank is not too steep")
	}
	b = spawn(w, 15, 20)
	hops, _ := hopWalk(b, w, NormalMods, p, 60, BtnFwd, yawEast)
	if hops < 1 || b.Y != 0.9 || !b.OnGround || b.X < 22 {
		t.Fatalf("0.9 m bank: hops %d, %+v", hops, b)
	}
	// the same wall of 2 m (beyond HopMax) stays a wall
	w = bankWorld(2)
	b = spawn(w, 15, 20)
	hops, _ = hopWalk(b, w, NormalMods, p, 120, BtnFwd, yawEast)
	if hops != 0 || b.Y > 0.01 || b.X > 20.5 {
		t.Fatalf("2 m cliff: hops %d, %+v", hops, b)
	}
}

// A 2 m cliff on the ordinary 2 m heightmap (ramp of slope 3 at x 20..20.67)
// is not climbed and causes no hops; the 6 m cliff neither.
func TestAutoHopCliff(t *testing.T) {
	p := testParams(t)
	for _, h := range []float64{2, 6} {
		w := slopeWorld(func(x float64) float64 { return min(3*max(x-20, 0), h) })
		b := spawn(w, 15, 20)
		hops, _ := hopWalk(b, w, NormalMods, p, 150, BtnFwd, yawEast)
		if hops != 0 || b.Y > 0.5 || b.X > 20.5 {
			t.Fatalf("%v m cliff: hops %d, %+v", h, hops, b)
		}
	}
}

// A body sliding down a steep face may hop up only when a top within HopMax is ahead.
func TestAutoHopWhileSliding(t *testing.T) {
	p := testParams(t)
	// a bank of 0.9 m over two fine cells (0.5 m, ~61°)
	const n = 161
	w := &World{Size: 40, Cell: 0.25, N: n, H: make([]float32, n*n)}
	for z := 0; z < n; z++ {
		for x := 0; x < n; x++ {
			w.H[z*n+x] = float32(min(max(float64(x)*0.25-20, 0)*1.8, 0.9))
		}
	}
	b := spawn(w, 20.25, 20) // on the face
	b.OnGround = false
	hops, _ := hopWalk(b, w, NormalMods, p, 45, BtnFwd, yawEast)
	if hops < 1 || b.Y != 0.9 || !b.OnGround || b.X < 21 {
		t.Fatalf("sliding on a 0.9 m bank: hops %d, %+v", hops, b)
	}
	// on the 6 m cliff face it slides down, no hop
	w = cliffWorld()
	b = spawn(w, 21, 20)
	hops, _ = hopWalk(b, w, NormalMods, p, 60, BtnFwd, yawEast)
	if hops != 0 || b.Y > 0.01 {
		t.Fatalf("cliff face: hops %d, %+v", hops, b)
	}
}

// A ledge with a box above it that leaves no head room is not hopped onto.
func TestAutoHopNeedsHeadRoom(t *testing.T) {
	p := testParams(t)
	w := flatWorld(0)
	w.SetBoxes([]Box{
		{Min: [3]float32{28, 0, 16}, Max: [3]float32{36, 0.8, 24}},
		{Min: [3]float32{28, 2.0, 10}, Max: [3]float32{36, 3, 24}}, // a deck 1.2 m over the ledge
	})
	b := spawn(w, 32, 30)
	if hops, air := hopWalk(b, w, NormalMods, p, 45, BtnFwd, 0); hops != 0 || air || b.Y != 0 {
		t.Fatalf("no head room: hops %d air %v %+v", hops, air, b)
	}
}
