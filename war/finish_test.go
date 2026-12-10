package war

import "testing"

// TestFinishEndsActive: Finish ends an Active war with the given result
// (a PvE trial's own end) and is ignored in any other phase; SetPrepMs
// sets the next Preparation's length.
func TestFinishEndsActive(t *testing.T) {
	w := NewWar(testRules(t), synthMap(250, fullMask(), symBases))
	w.Finish(0, Result{Winner: 0, Reason: "cleared"})
	if w.Phase != Queue {
		t.Fatalf("Finish in Queue changed the phase to %v", w.Phase)
	}
	w.SetPrepMs(20000)
	w.SetPrepMs(0) // ignored
	w.SetPlayers(5, 5)
	c := &clock{}
	c.step(w)
	if w.Phase != Preparation || w.PhaseUntilMs != c.now()+20000 {
		t.Fatalf("phase %v until %d (now %d), want a 20 s Preparation", w.Phase, w.PhaseUntilMs, c.now())
	}
	c.until(t, w, 30*30, func() bool { return w.Phase == Active })
	now := c.step(w)
	w.Finish(now, Result{Winner: 1, Reason: "wiped"})
	if w.Phase != Resolution || w.Result.Winner != 1 || w.Result.Reason != "wiped" {
		t.Fatalf("after Finish: %v %+v", w.Phase, w.Result)
	}
}
