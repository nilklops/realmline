package data

import (
	"math"
	"os"
	"regexp"
	"strings"
	"testing"
)

// TestWarPaceValidation (M16): war_pace's two values must be > 0.
func TestWarPaceValidation(t *testing.T) {
	tb, err := os.ReadFile("tuning.json")
	if err != nil {
		t.Fatal(err)
	}
	if load(t).Tuning.WarPace == nil {
		t.Fatal("tuning.json has no war_pace")
	}
	for key, re := range map[string]string{
		"war_pace.infantry_taken_mul": `"infantry_taken_mul": [0-9.]+`,
		"war_pace.pw_regen_amount":    `"pw_regen_amount": [0-9]+`,
		"war_pace.death_cost_mul":     `"death_cost_mul": [0-9.]+`,
	} {
		s := regexp.MustCompile(re).ReplaceAllString(string(tb), `"`+strings.TrimPrefix(key, "war_pace.")+`": 0`)
		if s == string(tb) {
			t.Fatalf("tuning.json has no %s", key)
		}
		mp, tp := writeVariant(t, func(s string) string { return s }, s)
		if _, err := Load(mp, tp); err == nil || !strings.Contains(err.Error(), key) {
			t.Errorf("%s 0: err=%v", key, err)
		}
	}
}

// TestWarPaceDeathCost (M16): war modes' death cost is death_damage x
// death_cost_mul.
func TestWarPaceDeathCost(t *testing.T) {
	m := load(t)
	wp := m.Tuning.WarPace
	for id, mode := range m.Modes {
		r, err := m.Rules(id)
		if err != nil {
			continue // a mode without overrides
		}
		mul := wp.DeathCostMul
		if want := int64(math.Round(mode.DeathDamage * mul * 1000)); r.DeathDmgMilli != want {
			t.Errorf("%s: DeathDmgMilli %d, want %d", id, r.DeathDmgMilli, want)
		}
	}
}
