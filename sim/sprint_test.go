package sim

import (
	"math"
	"testing"
)

// distance covered in n ticks of the given buttons on flat ground (yaw 0: forward = -Z)
func walkFor(t *testing.T, b *Body, w *World, p *Params, m Mods, btn uint16, n int) float32 {
	t.Helper()
	x0, z0 := b.X, b.Z
	for i := 0; i < n; i++ {
		Step(b, Input{Buttons: btn}, w, m, p)
	}
	return float32(dist2D(b.X, b.Z, x0, z0))
}

func TestSprintParams(t *testing.T) {
	p := testParams(t)
	if p.SprintMul != 1.45 || p.StaminaMax != 100 || p.StaminaDrain != 20 || p.StaminaRegen != 25 ||
		p.StaminaRegenDelayMs != 800 || p.StaminaRestart != 25 {
		t.Fatalf("sprint params %+v", p)
	}
}

func TestSprintSpeedAndDrain(t *testing.T) {
	p, w := testParams(t), flatWorld(0)
	b := spawn(w, 32, 50)
	d := walkFor(t, b, w, p, NormalMods, BtnFwd|BtnSprint, 30)
	if want := p.Speed * p.SprintMul; math.Abs(float64(d-want)) > 0.05 {
		t.Fatalf("1 s sprint covered %v, want %v", d, want)
	}
	if got := p.StaminaMax - b.StaminaUsed; math.Abs(float64(got-80)) > 0.01 {
		t.Fatalf("stamina after 1 s sprint %v, want 80", got)
	}
	if b.Stamina(p) != p.StaminaMax-b.StaminaUsed {
		t.Fatal("Stamina()")
	}
}

func TestSprintRunsOutAfterFiveSeconds(t *testing.T) {
	p, w := testParams(t), flatWorld(0)
	b := spawn(w, 32, 63)
	ticks := 0
	for !b.Winded && ticks < 1000 {
		Step(b, Input{Buttons: BtnFwd | BtnSprint, Yaw: 0}, w, NormalMods, p)
		ticks++
		if b.Z < 2 { // turn round before the map edge
			b.Z = 63
		}
	}
	if ticks < 148 || ticks > 152 {
		t.Fatalf("winded after %d ticks, want ~150 (5 s)", ticks)
	}
	if b.StaminaUsed != p.StaminaMax {
		t.Fatalf("used %v", b.StaminaUsed)
	}
	// winded: plain run speed though Shift is held
	b.Z = 60
	if d := walkFor(t, b, w, p, NormalMods, BtnFwd|BtnSprint, 30); math.Abs(float64(d-p.Speed)) > 0.05 {
		t.Fatalf("winded body ran %v in 1 s, want run speed %v", d, p.Speed)
	}
}

func TestStaminaRegenDelayAndRestart(t *testing.T) {
	p, w := testParams(t), flatWorld(0)
	b := spawn(w, 32, 32)
	b.StaminaUsed, b.Winded = p.StaminaMax, true
	b.StaminaWaitMs = p.StaminaRegenDelayMs
	// 0.8 s of nothing: no regen yet
	for i := 0; i < 24; i++ {
		Step(b, Input{}, w, NormalMods, p)
	}
	if b.StaminaUsed != p.StaminaMax || b.StaminaWaitMs != 0 {
		t.Fatalf("regen during the delay: used %v wait %v", b.StaminaUsed, b.StaminaWaitMs)
	}
	// regen 25/s: after 0.96 s still winded (24 < 25), after 1 s more not
	for i := 0; i < 29; i++ {
		Step(b, Input{}, w, NormalMods, p)
	}
	if !b.Winded {
		t.Fatalf("unwinded at stamina %v (< restart %v)", b.Stamina(p), p.StaminaRestart)
	}
	Step(b, Input{}, w, NormalMods, p)
	Step(b, Input{}, w, NormalMods, p)
	if b.Winded {
		t.Fatalf("still winded at stamina %v", b.Stamina(p))
	}
	// full after 4 s total of regen
	for i := 0; i < 100; i++ {
		Step(b, Input{}, w, NormalMods, p)
	}
	if b.StaminaUsed != 0 {
		t.Fatalf("not full: used %v", b.StaminaUsed)
	}
}

func TestNoSprint(t *testing.T) {
	p, w := testParams(t), flatWorld(0)
	cases := []struct {
		name string
		btn  uint16
		m    Mods
		pre  func(b *Body)
	}{
		{"backward", BtnBack | BtnSprint, NormalMods, nil},
		{"strafe", BtnLeft | BtnSprint, NormalMods, nil},
		{"fwd+back", BtnFwd | BtnBack | BtnSprint, NormalMods, nil},
		{"casting (held)", BtnFwd | BtnSprint | BtnCast, NormalMods, nil},
		{"casting (state: NoStep)", BtnFwd | BtnSprint, Mods{SpeedMul: 1, NoStep: true}, nil},
		{"winded", BtnFwd | BtnSprint, NormalMods, func(b *Body) { b.Winded, b.StaminaUsed = true, 100 }},
	}
	for _, c := range cases {
		b := spawn(w, 32, 32)
		if c.pre != nil {
			c.pre(b)
		}
		used := b.StaminaUsed
		d := walkFor(t, b, w, p, c.m, c.btn, 30)
		if d > p.Speed+0.05 {
			t.Errorf("%s: covered %v in 1 s (sprinted)", c.name, d)
		}
		if b.StaminaUsed > used {
			t.Errorf("%s: stamina drained", c.name)
		}
	}
	// standing with Shift: no drain
	b := spawn(w, 32, 32)
	walkFor(t, b, w, p, NormalMods, BtnSprint, 30)
	if b.StaminaUsed != 0 {
		t.Fatal("standing sprint drained")
	}
	// diagonal forward sprints
	b = spawn(w, 32, 50)
	if d := walkFor(t, b, w, p, NormalMods, BtnFwd|BtnRight|BtnSprint, 30); d < p.Speed*1.4 {
		t.Fatalf("forward diagonal did not sprint: %v", d)
	}
	// crouched: no movement, no drain
	b = spawn(w, 32, 32)
	walkFor(t, b, w, p, NormalMods, BtnFwd|BtnSprint|BtnCrouch, 30)
	if b.StaminaUsed != 0 {
		t.Fatal("crouched sprint drained")
	}
}

func TestSprintMountedUnchanged(t *testing.T) {
	p, w := testParams(t), flatWorld(0)
	a, b := spawn(w, 32, 60), spawn(w, 32, 60)
	a.Mount(0)
	b.Mount(0)
	b.StaminaUsed = 50
	for i := 0; i < 60; i++ {
		Step(a, Input{Buttons: BtnFwd}, w, NormalMods, p)
		Step(b, Input{Buttons: BtnFwd | BtnSprint}, w, NormalMods, p)
	}
	if a.X != b.X || a.Z != b.Z || a.RideV != b.RideV {
		t.Fatalf("Shift changed the horse: %+v vs %+v", a, b)
	}
	if b.StaminaUsed >= 50 {
		t.Fatalf("no regen while riding: used %v", b.StaminaUsed)
	}
}

func TestSprintSlowedStillMultiplies(t *testing.T) {
	p, w := testParams(t), flatWorld(0)
	b := spawn(w, 32, 50)
	d := walkFor(t, b, w, p, Mods{SpeedMul: 0.5}, BtnFwd|BtnSprint, 30)
	if want := p.Speed * 0.5 * p.SprintMul; math.Abs(float64(d-want)) > 0.05 {
		t.Fatalf("slowed sprint %v want %v", d, want)
	}
}

func TestHitPausesRegen(t *testing.T) {
	p, w := testParams(t), flatWorld(0)
	b := spawn(w, 32, 32)
	b.StaminaUsed = 50
	b.HitStamina(p)
	for i := 0; i < 44; i++ {
		Step(b, Input{}, w, NormalMods, p)
	}
	if b.StaminaUsed != 50 {
		t.Fatalf("regen within 1.5 s of a hit: used %v", b.StaminaUsed)
	}
	Step(b, Input{}, w, NormalMods, p)
	Step(b, Input{}, w, NormalMods, p)
	if b.StaminaUsed >= 50 {
		t.Fatal("no regen after the hit pause")
	}
	// a hit never shortens a longer wait
	b.StaminaWaitMs = 5000
	b.HitStamina(p)
	if b.StaminaWaitMs != 5000 {
		t.Fatal("hit shortened the wait")
	}
}

func TestBodyStateRoundTripStamina(t *testing.T) {
	b := Body{X: 1, StaminaUsed: 42.5, StaminaWaitMs: 300, Winded: true}
	if got := BodyFromState(BodyState(&b)); got != b {
		t.Fatalf("%+v", got)
	}
}
