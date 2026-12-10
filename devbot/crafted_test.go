package devbot

import (
	"encoding/json"
	"slices"
	"testing"

	"ryoiki/combat"
)

// TestCraftedLoadoutValidForEveryStyle: for every offered style the crafted
// loadout validates with every weapon owned, carries both of the style's
// crafted skills and its basic attack, fits the slots, and is the same on
// every call.
func TestCraftedLoadoutValidForEveryStyle(t *testing.T) {
	m, _ := fixture(t)
	for _, style := range m.Tuning.OfferedStyles {
		lo := CraftedLoadout(m, style)
		if err := combat.ValidateLoadout(m, style, lo, combat.AllOwned(m)); err != nil {
			t.Errorf("%s: %v (%v)", style, err, lo)
		}
		if len(lo) > m.Config.SkillSlots {
			t.Errorf("%s: %d skills > %d", style, len(lo), m.Config.SkillSlots)
		}
		crafted := 0
		for _, w := range m.Crafting.Weapons {
			if w.Style != style {
				continue
			}
			for _, id := range w.Skills {
				crafted++
				if !slices.Contains(lo, id) {
					t.Errorf("%s: crafted skill %s missing from %v", style, id, lo)
				}
			}
		}
		if crafted != 2 {
			t.Errorf("%s: %d crafted skills in the data, want 2", style, crafted)
		}
		basic := basicAttack(m, style)
		if basic == "" || !slices.Contains(lo, basic) {
			t.Errorf("%s: basic attack %q missing from %v", style, basic, lo)
		}
		if again := CraftedLoadout(m, style); !slices.Equal(lo, again) {
			t.Errorf("%s: not deterministic: %v vs %v", style, lo, again)
		}
		t.Logf("%-12s %v", style, lo)
	}
}

// TestCraftedJoinFrame: Config.Crafted sends the crafted loadout; without
// it the join's loadout stays empty (the style's default).
func TestCraftedJoinFrame(t *testing.T) {
	m, mp := fixture(t)
	for _, crafted := range []bool{false, true} {
		b := New(Config{Index: 4, Master: m, Map: mp, Crafted: crafted})
		var j struct {
			Style   string   `json:"style"`
			Loadout []string `json:"loadout"`
		}
		if err := json.Unmarshal(b.JoinFrame(), &j); err != nil {
			t.Fatal(err)
		}
		hasCrafted := false
		for _, id := range j.Loadout {
			if sk := m.Skills[id]; sk != nil && sk.RequiresWeapon != "" {
				hasCrafted = true
			}
		}
		if hasCrafted != crafted || (!crafted && len(j.Loadout) != 0) {
			t.Errorf("Crafted %v: join loadout %v (style %s)", crafted, j.Loadout, j.Style)
		}
		if crafted && !slices.Equal(j.Loadout, CraftedLoadout(m, j.Style)) {
			t.Errorf("join loadout %v, want CraftedLoadout %v", j.Loadout, CraftedLoadout(m, j.Style))
		}
	}
}
