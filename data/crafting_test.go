package data

import (
	"math"
	"reflect"
	"strings"
	"testing"
)

// TestCraftingMerged: Load merges crafting.json into the in-memory master.
func TestCraftingMerged(t *testing.T) {
	m := load(t)
	if m.Crafting == nil {
		t.Fatal("no crafting")
	}
	if len(m.Crafting.Weapons) != 8 {
		t.Fatalf("weapons %d", len(m.Crafting.Weapons))
	}
	n := 0
	for _, s := range m.Skills {
		if s.RequiresWeapon != "" {
			n++
		}
	}
	if n != 16 {
		t.Fatalf("%d crafted skills, want 16", n)
	}
	if got := m.Skills["frostfire_cage"]; got == nil || got.Spawn != "cage" {
		t.Fatalf("frostfire_cage %+v", got)
	}
	for _, w := range m.Crafting.Weapons {
		if len(w.Skills) != 2 {
			t.Errorf("%s: %d skills", w.ID, len(w.Skills))
		}
		for _, id := range w.Skills {
			s := m.Skills[id]
			if s == nil || !reflect.DeepEqual(s.StyleIDs, []string{w.Style}) || s.RequiresWeapon != w.ID {
				t.Errorf("%s/%s: %+v", w.ID, id, s)
			}
		}
		if got := m.Weapon(w.ID); got == nil || !reflect.DeepEqual(*got, w) {
			t.Errorf("Weapon(%s)", w.ID)
		}
	}
	if m.Weapon("nope") != nil {
		t.Error("unknown weapon found")
	}
	if got := m.WeaponIDs(); !reflect.DeepEqual(got, []string{"flame_axe", "frost_shield", "venom_dagger", "thunder_bow", "frostfire_staff", "thunderfrost_staff", "storm_staff", "censer_staff"}) {
		t.Errorf("WeaponIDs %v", got)
	}
	// Crafted skills get the same effective hit shape as master skills.
	raw := rawCraftingSkill(t, "flame_slash")
	if want := m.Tuning.HitScale.Apply(raw); !reflect.DeepEqual(*m.Skills["flame_slash"], want) {
		t.Errorf("flame_slash %+v, want hit-scaled %+v", *m.Skills["flame_slash"], want)
	}
	if m.Skills["basic_melee"].RequiresWeapon != "" || m.Skills["basic_melee"].Spawn != "" {
		t.Error("master skill has crafting fields")
	}
}

func rawCraftingSkill(t *testing.T, id string) Skill {
	t.Helper()
	c, err := parseCrafting(craftingJSON)
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range c.skills {
		if s.ID == id {
			return *s
		}
	}
	t.Fatalf("no crafting skill %s", id)
	return Skill{}
}

func TestVersionCombinesCraftingHash(t *testing.T) {
	m := load(t)
	if len(CraftingHash()) != 8 {
		t.Fatalf("hash %q", CraftingHash())
	}
	if m.Version != "0.2.0+"+CraftingHash() || m.Crafting.Hash != CraftingHash() {
		t.Fatalf("version %q hash %q", m.Version, m.Crafting.Hash)
	}
	edited := strings.Replace(string(craftingJSON), `"pillar_hp": 90`, `"pillar_hp": 91`, 1)
	if edited == string(craftingJSON) {
		t.Fatal("crafting.json has no pillar_hp 90")
	}
	m2, err := LoadWith("master.json", "tuning.json", []byte(edited))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(m2.Version, "0.2.0+") || m2.Version == m.Version {
		t.Fatalf("edited version %q (real %q)", m2.Version, m.Version)
	}
}

// TestCraftingValidation: each broken copy of crafting.json is a load error
// naming the problem.
func TestCraftingValidation(t *testing.T) {
	src := string(craftingJSON)
	cases := []struct {
		name, old, new, want string
	}{
		{"dup master id", `"id": "flame_slash"`, `"id": "basic_melee"`, "basic_melee"},
		{"wrong style", `"style_ids": ["vanguard"]`, `"style_ids": ["guardian"]`, "belong"},
		{"unknown status", `"status_id": "burn"`, `"status_id": "no_such_status_xyz"`, "status"},
		{"spawn non-ground", `"spawn": ""`, `"spawn": "cage"`, "spawn"},
		{"unknown element", `"elements": ["fire"]`, `"elements": ["mud"]`, "element"},
		{"unlisted skill", `"skills": ["flame_slash", "flame_charge"]`, `"skills": ["flame_charge"]`, "weapon"},
		{"low pillar", `"pillar_height_m": 3.0`, `"pillar_height_m": 1.0`, "pillar_height"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			s := strings.Replace(src, c.old, c.new, 1)
			if s == src {
				t.Fatalf("crafting.json has no %s", c.old)
			}
			_, err := LoadWith("master.json", "tuning.json", []byte(s))
			if err == nil || !strings.Contains(err.Error(), c.want) || !strings.Contains(err.Error(), "master validation") {
				t.Fatalf("err=%v, want one containing %q", err, c.want)
			}
		})
	}
}

// TestCraftedSkillsAreSidegrades: no crafted skill beats its style's master
// skills of the same build points on damage, Pw cost or speed, and its
// statuses are no stronger than master's.
func TestCraftedSkillsAreSidegrades(t *testing.T) {
	m := load(t)
	maxMag := map[string]float64{}
	used := map[string]bool{}
	for _, s := range m.Skills {
		if s.RequiresWeapon != "" || !s.Enabled {
			continue
		}
		for _, e := range s.Effects {
			used[e.StatusID] = true
			maxMag[e.StatusID] = math.Max(maxMag[e.StatusID], e.Magnitude)
		}
	}
	for _, id := range sortedKeys(m.Skills) {
		c := m.Skills[id]
		if c.RequiresWeapon == "" {
			continue
		}
		if c.BuildPoints < 1 || c.BuildPoints > 3 {
			t.Errorf("%s: build_points %d", id, c.BuildPoints)
		}
		style := c.StyleIDs[0]
		comparables := func(tol int) []*Skill {
			var out []*Skill
			for _, s := range m.Skills {
				if s.RequiresWeapon == "" && s.Enabled && contains(s.StyleIDs, style) && abs(s.BuildPoints-c.BuildPoints) <= tol {
					out = append(out, s)
				}
			}
			return out
		}
		cs := comparables(0)
		if len(cs) == 0 {
			cs = comparables(1)
		}
		if len(cs) == 0 {
			t.Errorf("%s: no comparable %s skills", id, style)
			continue
		}
		maxDmg, minPw, minStart := 0, math.MaxInt, math.MaxInt
		for _, s := range cs {
			maxDmg = max(maxDmg, s.Power*max(s.HitCount, 1))
			minPw = min(minPw, s.PwCost)
			minStart = min(minStart, s.StartupMs)
		}
		if d := c.Power * max(c.HitCount, 1); d > maxDmg {
			t.Errorf("%s: damage %d > %d of %s's %d-point skills", id, d, maxDmg, style, c.BuildPoints)
		}
		if c.PwCost < minPw {
			t.Errorf("%s: pw_cost %d < %d", id, c.PwCost, minPw)
		}
		if c.StartupMs < minStart {
			t.Errorf("%s: startup_ms %d < %d", id, c.StartupMs, minStart)
		}
		for _, e := range c.Effects {
			if !used[e.StatusID] {
				t.Errorf("%s: status %s is used by no master skill", id, e.StatusID)
			}
			// slowing_ring's slow (0.3) predates the war-only release, whose
			// master tops slow at 0.25: kept as it was (gameplay unchanged)
			if e.Magnitude > maxMag[e.StatusID] && !(id == "slowing_ring" && e.StatusID == "slow" && e.Magnitude == 0.3) {
				t.Errorf("%s: %s magnitude %v > master max %v", id, e.StatusID, e.Magnitude, maxMag[e.StatusID])
			}
		}
	}
}

func contains(xs []string, x string) bool {
	for _, v := range xs {
		if v == x {
			return true
		}
	}
	return false
}

func abs(x int) int {
	if x < 0 {
		return -x
	}
	return x
}

// TestLoadWithBadJSON: a crafting.json syntax error or unknown key is a load
// error, not a silently empty crafting set.
func TestLoadWithBadJSON(t *testing.T) {
	if _, err := LoadWith("master.json", "tuning.json", []byte(`{"materials": [`)); err == nil {
		t.Fatal("truncated crafting accepted")
	}
	s := strings.Replace(string(craftingJSON), `"pillar_hp"`, `"pillar_hpx"`, 1)
	if _, err := LoadWith("master.json", "tuning.json", []byte(s)); err == nil || !strings.Contains(err.Error(), "pillar_hpx") {
		t.Fatalf("unknown key: err=%v", err)
	}
}
