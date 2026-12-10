package combat

import (
	"errors"
	"strings"
	"testing"

	"ryoiki/data"
)

func TestLoadoutBudget(t *testing.T) {
	m := loadMaster(t)
	for _, st := range []string{"guardian", "vanguard", "frostbinder", "ranger"} {
		if err := ValidateLoadout(m, st, m.Loadouts[st], nil); err != nil {
			t.Errorf("master loadout %s: %v", st, err)
		}
	}
	bad := []struct {
		name, style string
		skills      []string
	}{
		// 3+3+2+2+2+2+2+1 = 17 build points in 8 slots.
		{"budget 17", "vanguard", []string{"heavy_cleave", "triple_cleave", "leap_strike", "shock_line", "repel", "war_fury", "whirlwind", "axe_strike"}},
		{"9 slots", "vanguard", []string{"basic_melee", "resolve", "wind_cut", "axe_strike", "shock_line", "repel", "leap_strike", "whirlwind", "war_fury"}},
		{"wrong style", "ranger", []string{"basic_bow", "axe_strike"}},
		{"unknown skill", "ranger", []string{"basic_bow", "nope"}},
		{"duplicate", "ranger", []string{"basic_bow", "basic_bow"}},
		{"style not offered (disabled)", "greatblade", []string{"basic_melee"}},
		{"unknown style", "nobody", []string{"basic_magic"}},
	}
	for _, c := range bad {
		if err := ValidateLoadout(m, c.style, c.skills, nil); !errors.Is(err, ErrLoadout) {
			t.Errorf("%s: err %v, want ErrLoadout", c.name, err)
		}
	}
	// Exactly 16 points in 8 slots is fine.
	ok := []string{"heavy_cleave", "triple_cleave", "leap_strike", "shock_line", "repel", "war_fury", "axe_strike", "resolve"}
	if err := ValidateLoadout(m, "vanguard", ok, nil); err != nil {
		t.Fatalf("16 points: %v", err)
	}
	// Only geometry "self" effects of another equipped skill count as producers.
	m.Skills["t_needs_snare"] = &data.Skill{ID: "t_needs_snare", StyleIDs: []string{"frostbinder"}, Enabled: true,
		Geometry: "cone", RequiredEffect: "snare"}
	if err := ValidateLoadout(m, "frostbinder", []string{"ice_field", "t_needs_snare"}, nil); !errors.Is(err, ErrLoadout) {
		t.Fatalf("ice_field (ground) must not count as a snare producer: %v", err)
	}
	m.Skills["t_self_ready"] = &data.Skill{ID: "t_self_ready", StyleIDs: []string{"frostbinder"}, Enabled: true,
		Geometry: "self", RequiredEffect: "rally", Effects: []data.Effect{{StatusID: "rally"}}}
	if err := ValidateLoadout(m, "frostbinder", []string{"t_self_ready"}, nil); !errors.Is(err, ErrLoadout) {
		t.Fatalf("a skill cannot satisfy its own requirement: %v", err)
	}
	m.Skills["t_rally"] = &data.Skill{ID: "t_rally", StyleIDs: []string{"frostbinder"}, Enabled: true,
		Geometry: "self", Effects: []data.Effect{{StatusID: "rally"}}}
	if err := ValidateLoadout(m, "frostbinder", []string{"t_rally", "t_self_ready"}, nil); err != nil {
		t.Fatalf("with a rally producer: %v", err)
	}
	if err := ValidateLoadout(m, "frostbinder", []string{"basic_magic", "ice_spear"}, nil); err != nil {
		t.Fatalf("ice_spear without focus (the cast_ready gate is gone): %v", err)
	}
}

func TestAllStylesOffered(t *testing.T) {
	m := loadMaster(t)
	if len(m.Loadouts) != 8 { // the 7 mass-war kits and the healer (2026-12-09)
		t.Fatalf("%d master loadouts, want 8", len(m.Loadouts))
	}
	for st, ids := range m.Loadouts {
		if err := ValidateLoadout(m, st, ids, nil); err != nil {
			t.Errorf("master loadout %s: %v", st, err)
		}
	}
}

// TestUpperSpellNeedsNothingInLoadout: the cast_ready gate is gone
// (2026-12-08 status rework); the upper spells need no focus.
func TestUpperSpellNeedsNothingInLoadout(t *testing.T) {
	m := loadMaster(t)
	for _, c := range []struct {
		style string
		skill string
		ok    []string
	}{
		{"pyromancer", "fire_lance", []string{"basic_magic", "fire_lance", "focus"}},
		{"stormcaller", "storm", []string{"basic_magic", "storm", "focus"}},
	} {
		if err := ValidateLoadout(m, c.style, c.ok, nil); err != nil {
			t.Errorf("%s with focus: %v", c.style, err)
		}
		if err := ValidateLoadout(m, c.style, []string{"basic_magic", c.skill}, nil); err != nil {
			t.Errorf("%s %s without focus: %v", c.style, c.skill, err)
		}
	}
}

func TestCraftedSkillNeedsWeapon(t *testing.T) {
	m := loadMaster(t)
	lo := []string{"basic_magic", "frostfire_bolt"}
	err := ValidateLoadout(m, "pyromancer", lo, nil)
	if !errors.Is(err, ErrLoadout) || !strings.Contains(err.Error(), "frostfire_staff") {
		t.Fatalf("without the staff: err %v, want ErrLoadout naming frostfire_staff", err)
	}
	if err := ValidateLoadout(m, "pyromancer", lo, OwnedOf([]string{"frostfire_staff"})); err != nil {
		t.Fatalf("with the staff: %v", err)
	}
	if err := ValidateLoadout(m, "pyromancer", lo, OwnedOf([]string{"flame_axe"})); !errors.Is(err, ErrLoadout) {
		t.Fatalf("owning only flame_axe: err %v, want ErrLoadout", err)
	}
	all := AllOwned(m)
	if len(all) != len(m.WeaponIDs()) || !all["frostfire_staff"] {
		t.Fatalf("AllOwned = %v", all)
	}
	if err := ValidateLoadout(m, "pyromancer", lo, all); err != nil {
		t.Fatalf("all owned: %v", err)
	}
}
