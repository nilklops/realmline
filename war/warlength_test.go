package war

import "testing"

// TestWarLength: a war made from rules of a chosen length (a battle room's
// 試合時間, data.Rules.WithWarLength) times out after that length, and a
// death costs the scaled death damage.
func TestWarLength(t *testing.T) {
	base := testRules(t)
	r := base.WithWarLength(base.Mode.MaxDurationSec / 2)
	w := NewWar(r, synthMap(250, fullMask(), symBases))
	c := &clock{}
	toActive(t, w, c)
	if got, want := w.PhaseUntilMs-c.now(), int64(base.Mode.MaxDurationSec/2)*1000; got != want {
		t.Fatalf("Active lasts %d ms, want %d", got, want)
	}
	w.AddDeath(0)
	c.step(w)
	if got, want := w.Lost[0].Death, 2*base.DeathDmgMilli; got != want {
		t.Fatalf("a death cost %d, want %d (twice the full-length war's)", got, want)
	}
	end := c.until(t, w, 30*base.Mode.MaxDurationSec, func() bool { return w.Phase == Resolution })
	if d := end - w.StartMs; d > int64(base.Mode.MaxDurationSec/2)*1000+34 {
		t.Fatalf("the war ended %d ms after its start (%s), past its length", d, w.Result.Reason)
	}
}
