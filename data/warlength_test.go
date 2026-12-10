package data

import "testing"

func TestWithWarLength(t *testing.T) {
	m := load(t)
	r, err := m.Rules("war_50")
	if err != nil {
		t.Fatal(err)
	}
	def := r.Mode.MaxDurationSec
	if same := r.WithWarLength(0); same != r {
		t.Fatal("0 must keep the rules")
	}
	if same := r.WithWarLength(def); same != r {
		t.Fatal("the mode's own length must keep the rules")
	}
	s := r.WithWarLength(900)
	if s.Mode.MaxDurationSec != 900 || r.Mode.MaxDurationSec != def {
		t.Fatalf("length %d (master %d), want 900 and the master untouched", s.Mode.MaxDurationSec, r.Mode.MaxDurationSec)
	}
	f := float64(def) / 900
	for _, c := range []struct {
		name      string
		got, base int64
	}{
		{"territory", s.TerritoryDmgMilli, r.TerritoryDmgMilli},
		{"death", s.DeathDmgMilli, r.DeathDmgMilli},
		{"building", s.BuildingUnitMilli, r.BuildingUnitMilli},
	} {
		want := float64(c.base) * f
		if d := float64(c.got) - want; d > 0.5 || d < -0.5 {
			t.Errorf("%s: %d, want %.1f (%d × %d/900)", c.name, c.got, want, c.base, def)
		}
	}
	if s.ItemBudget != r.ItemBudget {
		t.Errorf("item budget %d, want %d (not scaled)", s.ItemBudget, r.ItemBudget)
	}
	// a full-length war's planned drain fits the short war: territory over the
	// whole war at a fixed share is the same share of the gauge
	ticks := func(x *Rules) int64 { return int64(x.Mode.MaxDurationSec / m.Config.TerritoryTickSec) }
	full, short := ticks(r)*r.TerritoryDmgMilli, ticks(s)*s.TerritoryDmgMilli
	if d := float64(full-short) / float64(full); d > 0.001 || d < -0.001 {
		t.Errorf("territory over the war: %d vs %d", short, full)
	}
}
