package war

import "testing"

// The tutorial's solo war: ForceActive starts it without Queue or
// Preparation; Hold stops the clock, NoTerritory the territory drain, and
// deaths still count.
func TestForceActiveHold(t *testing.T) {
	r := testRules(t)
	w := NewWar(r, synthMap(250, fullMask(), symBases))
	var c clock
	c.step(w)
	if w.Phase != Queue {
		t.Fatalf("phase %v", w.Phase)
	}
	w.ForceActive(c.now())
	w.Hold, w.NoTerritory = true, true
	if w.Phase != Active || w.Gauge != [2]int64{w.Full(), w.Full()} {
		t.Fatalf("after ForceActive: %v %v", w.Phase, w.Gauge)
	}
	// far past the war's length and many territory ticks: nothing drains, no time-up
	for i := 0; i < 30*int(r.Mode.MaxDurationSec+60); i++ {
		c.step(w)
	}
	if w.Phase != Active || w.Gauge != [2]int64{w.Full(), w.Full()} {
		t.Fatalf("held war: %v %v", w.Phase, w.Gauge)
	}
	w.AddDeath(1)
	c.step(w)
	if want := w.Full() - w.DeathMilli(); w.Gauge[1] != want || w.Gauge[0] != w.Full() {
		t.Fatalf("a death in a held war: %v, want B %d", w.Gauge, want)
	}
	// the final fight: B a death and a half from 0, the clock runs again
	w.SetGauge(1, w.DeathMilli()*3/2)
	w.Hold = false
	w.PhaseUntilMs = c.now() + 60_000
	w.AddDeath(1)
	c.step(w)
	if w.Phase != Active {
		t.Fatalf("one death of 1.5: %v %v", w.Phase, w.Gauge)
	}
	w.AddDeath(1)
	c.step(w)
	if w.Phase != Resolution || w.Result.Winner != 0 || w.Result.Reason != ReasonGauge {
		t.Fatalf("end: %v %+v", w.Phase, w.Result)
	}
	// without NoTerritory the territory drains again (a fresh held war)
	w.ForceActive(c.now())
	w.Hold = true
	w.NoTerritory = false
	w.Terr.SetCircle(0, 7, 125, 125, 200) // team A owns the map
	for i := 0; i < 30*10; i++ {
		c.step(w)
	}
	if w.Gauge[1] >= w.Full() {
		t.Fatalf("territory with NoTerritory off: %v", w.Gauge)
	}
	w.SetGauge(0, -5)
	if w.Gauge[0] != 0 {
		t.Fatalf("SetGauge clamps: %v", w.Gauge)
	}
}
