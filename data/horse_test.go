package data

import (
	"strings"
	"testing"
)

// TestHorseGearLoaded: one starter per slot; HorseSet falls back to the
// starter for unknown, missing or wrong-slot ids; HorseFor scales the base.
func TestHorseGearLoaded(t *testing.T) {
	m := load(t)
	for _, slot := range HorseSlots {
		if m.HorseStarter(slot) == "" {
			t.Errorf("slot %s has no starter", slot)
		}
	}
	set := m.HorseSet(map[string]string{"saddle": "saddle_light", "shoes": "reins_quick", "barding": "nope"})
	want := map[string]string{"saddle": "saddle_light", "shoes": "shoes_plain", "barding": "barding_cloth", "reins": "reins_plain"}
	for k, v := range want {
		if set[k] != v {
			t.Errorf("HorseSet[%s]=%q, want %q", k, set[k], v)
		}
	}
	h := m.HorseFor(set)
	if h.MaxHP != 450 || h.MountCastMs != 1005 || h.SpeedMul != 1 {
		t.Errorf("light saddle: %+v", h)
	}
	base := m.HorseFor(m.HorseSet(nil))
	if base.MaxHP != m.Tuning.Horse.MaxHP || base.MountCastMs != m.Tuning.Horse.MountCastMs || base.SpeedMul != 1 || base.AccelMul != 1 || base.TurnMul != 1 {
		t.Errorf("starter set: %+v", base)
	}
}

// TestHorseGearBounds: every full set stays inside the bounds, every
// crafted piece is a sidegrade, and no set beats the starter set on every
// stat by much: the speed of any set is within 8 % of the starter's.
func TestHorseGearBounds(t *testing.T) {
	m := load(t)
	b := m.Crafting.HorseGearBounds
	bySlot := map[string][]HorseGear{}
	for _, g := range m.Crafting.HorseGear {
		bySlot[g.Slot] = append(bySlot[g.Slot], g)
	}
	n := 0
	for _, a := range bySlot[HorseSaddle] {
		for _, s := range bySlot[HorseShoes] {
			for _, br := range bySlot[HorseBarding] {
				for _, r := range bySlot[HorseReins] {
					n++
					st := m.HorseSetStats(map[string]string{HorseSaddle: a.ID, HorseShoes: s.ID, HorseBarding: br.ID, HorseReins: r.ID})
					f, bf := st.fields(), b.fields()
					for i := range f {
						if f[i] < bf[i][0]-1e-9 || f[i] > bf[i][1]+1e-9 {
							t.Errorf("%s %s %s %s: %s %.3f outside %v", a.ID, s.ID, br.ID, r.ID, HorseStatNames[i], f[i], bf[i])
						}
					}
					if st.Speed > 1.08 || st.Speed < 0.9 {
						t.Errorf("speed %.3f", st.Speed)
					}
				}
			}
		}
	}
	if n != 81 {
		t.Errorf("%d sets, want 81 (3 per slot)", n)
	}
	// a broken copy is refused: a pure upgrade, and a set past the bounds
	for _, c := range []struct{ old, new, want string }{
		{`"stats": {"cast": 0.67, "hp": 0.9}`, `"stats": {"cast": 0.67}`, "sidegrade"},
		{`"stats": {"speed": 1.06, "hp": 0.9}`, `"stats": {"speed": 1.2, "hp": 0.9}`, "outside"},
		{`"id": "reins_plain", "name": "並の手綱", "slot": "reins", "desc": "ふつうの手綱", "starter": true, "stats": {}`, `"id": "reins_plain", "name": "並の手綱", "slot": "reins", "desc": "ふつうの手綱", "starter": true, "stats": {"turn": 1.1}`, "starter changes no stat"},
	} {
		craft := strings.Replace(string(craftingJSON), c.old, c.new, 1)
		if craft == string(craftingJSON) {
			t.Fatalf("crafting.json has no %s", c.old)
		}
		if _, err := LoadWith("master.json", "tuning.json", []byte(craft)); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: err %v, want %q", c.new, err, c.want)
		}
	}
}
