package devbot

import (
	"testing"

	"ryoiki/sim"
)

// A long walk with no enemy near sprints from a rested bar down to the
// reserve, then walks until the bar is back to sprintStartShare: no flicker,
// and the stamina is the sim's own.
func TestSprintLongWalk(t *testing.T) {
	d := newDriver(t, 0, 0, 40, 125)
	br := &d.b.br
	full := br.staminaMax()
	if full <= 0 {
		t.Fatal("no stamina in the map's params")
	}
	br.goal = [2]float64{40 + 400, 125}
	br.nav.mv = mvWalk
	in := sim.InputRec{Buttons: sim.BtnFwd}
	var on, flips int
	last := false
	minLeft := full
	for k := 0; k < 30*20; k++ {
		d.b.stamUsed, d.b.winded = d.body.StaminaUsed, d.body.Winded
		s := br.sprint(in)
		if s != last {
			flips++
		}
		last = s
		btn := in.Buttons
		if s {
			btn |= sim.BtnSprint
			on++
		}
		sim.Step(&d.body, sim.Input{Buttons: btn, Yaw: yawTo(1, 0)}, d.b.mp.World, sim.NormalMods, d.p)
		d.body.X, d.body.Z = 40, 125 // keep to the open ground: only the bar matters here
		d.sync()
		minLeft = min(minLeft, full-d.body.StaminaUsed)
	}
	if on == 0 {
		t.Fatal("never sprinted on a long walk")
	}
	if minLeft < sprintKeepShare*full-1 || d.body.Winded {
		t.Fatalf("ran the bar down to %.1f (winded %v): want the reserve kept", minLeft, d.body.Winded)
	}
	if flips > 8 {
		t.Fatalf("%d sprint on/off flips in 20 s", flips)
	}
	// near the goal: no sprint
	br.sprinting, d.body.StaminaUsed = false, 0
	d.b.stamUsed = 0
	br.goal = [2]float64{50, 125}
	if br.sprint(in) {
		t.Fatal("sprinted 10 m from the goal")
	}
}
