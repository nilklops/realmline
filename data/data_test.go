package data

import (
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func load(t *testing.T) *Master {
	t.Helper()
	m, err := Load("master.json", "tuning.json")
	if err != nil {
		t.Fatal(err)
	}
	return m
}

func TestLoadRealMaster(t *testing.T) {
	m := load(t)
	if len(m.Skills) != 77 || len(m.Statuses) != 17 { // 61 master (round 4: ice_hail; the healer's 8) + 16 crafting (the healer's censer staff: 2); the 2026-12-08 mass-war set of 15 + the healer's aegis and haste
		t.Fatalf("skills=%d statuses=%d", len(m.Skills), len(m.Statuses))
	}
	for id, name := range map[string]string{"stun": "崩れ", "knockdown": "転倒", "snare": "縛り", "slow": "鈍り", "burn": "焦げ", "poison": "毒",
		"disarm": "封", "poise": "踏ん張り", "stealth": "影", "summon_resist": "召喚耐性", "chill": "冷え", "static": "痺れ",
		"mark": "印", "brace": "盾構え", "rally": "昂り", "aegis": "加護", "haste": "追い風"} {
		if st := m.Statuses[id]; st == nil || st.Name != name {
			t.Errorf("status %s: %+v, want name %s", id, st, name)
		}
	}
	if st := m.Statuses["chill"]; st == nil || st.StackRule != "stack" {
		t.Errorf("chill: %+v", st)
	}
	if m.Config.ServerTickHz != 30 || m.Config.DamageOverlapMS != 180 {
		t.Fatalf("config: %+v", m.Config)
	}
	if m.Skills["basic_melee"].ProjectileSpeedMps != 0 {
		t.Fatal("null numeric should be 0")
	}
	if m.Tuning.StepUpM != 0.4 || m.Tuning.Footprints["wall"] != [2]float64{10, 2} {
		t.Fatalf("tuning: %+v", m.Tuning)
	}
	// The counter triangle: line beats skirmish, caster beats line,
	// skirmish beats caster, each by ±10 %; other pairs (and the duel and
	// siege families) have no entry, so they deal 1.
	for _, c := range [][2]string{{"line", "skirmish"}, {"caster", "line"}, {"skirmish", "caster"}} {
		if m.Affinity[c] != 1.1 || m.Affinity[[2]string{c[1], c[0]}] != 0.9 {
			t.Fatalf("affinity %v: %v / %v", c, m.Affinity[c], m.Affinity[[2]string{c[1], c[0]}])
		}
	}
	if _, ok := m.Affinity[[2]string{"line", "line"}]; ok || len(m.Affinity) != 6 {
		t.Fatalf("affinity table: %v", m.Affinity)
	}
}

// The data files carry no external provenance: no reference or sources
// sections, no source URLs, and the typed master has no field for them.
func TestNoReferenceData(t *testing.T) {
	for _, f := range []string{"Reference", "ReferenceSkillCatalog", "Sources"} {
		if _, ok := reflect.TypeOf(Master{}).FieldByName(f); ok {
			t.Fatalf("Master has field %s", f)
		}
	}
	for _, v := range []any{Skill{}, Building{}, MapDef{}, Summon{}, SummonSkill{}} {
		if _, ok := reflect.TypeOf(v).FieldByName("SourceURL"); ok {
			t.Fatalf("%T has field SourceURL", v)
		}
	}
	for _, f := range []string{"master.json", "crafting.json", "tuning.json"} {
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		for _, bad := range []string{`"reference"`, `"sources"`, `"source_url"`, "http://", "https://"} {
			if strings.Contains(string(b), bad) {
				t.Errorf("%s contains %s", f, bad)
			}
		}
	}
}

func TestRulesWar5(t *testing.T) {
	m := load(t)
	r, err := m.Rules("war_5")
	if err != nil {
		t.Fatal(err)
	}
	tt, ok := r.Building("territory_tower")
	if !ok || tt.Cost != 10 || tt.HP != 6500 || tt.BuildMs != 15000 || tt.Cap != 4 {
		t.Fatalf("tower %+v", tt)
	}
	if b, _ := r.Building("scaffold"); b.Cost != 0 {
		t.Fatal("scaffold cost")
	}
	if b, _ := r.Building("guard_tower"); b.Cost != 12 { // 18*0.65=11.7
		t.Fatalf("guard cost %d", b.Cost)
	}
	// exact product: 20*0.65 is 13.000000000000002 in float64; must stay 13
	if b, _ := r.Building("siege_foundry"); b.Cost != 13 {
		t.Fatalf("siege_foundry cost %d, want 13", b.Cost)
	}
	if _, ok := r.Building("no_such_building"); ok {
		t.Fatal("unknown building reported ok")
	}
	for held, want := range map[int]int{0: 3000, 11: 3000, 12: 6000, 24: 6000, 25: -1, 30: -1} {
		if got := r.MiningMs(held); got != want {
			t.Errorf("MiningMs(%d)=%d want %d", held, got, want)
		}
	}
	if r.ItemBudget != 60 {
		t.Fatal("item budget")
	}
	// death 100 x the M16 war pace's death_cost_mul
	if r.TerritoryDmgMilli != 125000 || r.DeathDmgMilli != int64(math.Round(100000*m.Tuning.WarPace.DeathCostMul)) || r.BuildingUnitMilli != 375000 {
		t.Fatalf("milli %d %d %d", r.TerritoryDmgMilli, r.DeathDmgMilli, r.BuildingUnitMilli)
	}
	if r.Mode.ID != "war_5" {
		t.Fatal("mode")
	}
	if _, err := load(t).Rules("nope"); err == nil {
		t.Fatal("want error")
	}
}

func writeVariant(t *testing.T, edit func(string) string, tuning string) (string, string) {
	t.Helper()
	mb, _ := os.ReadFile("master.json")
	dir := t.TempDir()
	mp, tp := filepath.Join(dir, "m.json"), filepath.Join(dir, "t.json")
	os.WriteFile(mp, []byte(edit(string(mb))), 0o644)
	os.WriteFile(tp, []byte(tuning), 0o644)
	return mp, tp
}

func TestValidateRefs(t *testing.T) {
	mp, tp := writeVariant(t, func(s string) string {
		i := strings.Index(s, `"loadouts"`)
		j := strings.Index(s[i:], `"basic_melee"`) + i
		return s[:j] + `"no_such_skill_xyz"` + s[j+len(`"basic_melee"`):]
	}, `{}`)
	_, err := Load(mp, tp)
	if err == nil || !strings.Contains(err.Error(), "no_such_skill_xyz") {
		t.Fatalf("err=%v", err)
	}
}

func TestTuningKeyCollision(t *testing.T) {
	mp, tp := writeVariant(t, func(s string) string { return s }, `{"config":{}}`)
	_, err := Load(mp, tp)
	if err == nil || !strings.Contains(err.Error(), "config") {
		t.Fatalf("err=%v", err)
	}
}

func TestTuningUnknownKey(t *testing.T) {
	mp, tp := writeVariant(t, func(s string) string { return s }, `{"step_up_mm": 0.4}`)
	_, err := Load(mp, tp)
	if err == nil || !strings.Contains(err.Error(), "step_up_mm") {
		t.Fatalf("err=%v", err)
	}
}

// TestTuningP2aValidation: each new P2a tuning key is checked on load.
func TestTuningP2aValidation(t *testing.T) {
	tb, err := os.ReadFile("tuning.json")
	if err != nil {
		t.Fatal(err)
	}
	try := func(key string, v any) error {
		var tk map[string]any
		if err := json.Unmarshal(tb, &tk); err != nil {
			t.Fatal(err)
		}
		tk[key] = v
		out, _ := json.Marshal(tk)
		mp, tp := writeVariant(t, func(s string) string { return s }, string(out))
		_, err := Load(mp, tp)
		return err
	}
	bad := []struct {
		key string
		v   any
	}{
		{"stealth_speed_mul", 0},
		{"backstep_m", map[string]float64{"no_such_skill_xyz": 1}},
		{"backstep_m", map[string]float64{"retreat_arrow": -1}},
		{"stealth_reveal_m", 0.99}, // no skill needs stealth since the 2026-12-08 kits (急襲 does not): the floor is 0 + 1 m
	}
	for _, c := range bad {
		if err := try(c.key, c.v); err == nil || !strings.Contains(err.Error(), c.key) {
			t.Errorf("%s=%v: err=%v, want error naming the key", c.key, c.v, err)
		}
	}
	if err := try("stealth_reveal_m", 4.6); err != nil {
		t.Errorf("stealth_reveal_m=4.6: %v", err)
	}
}

func TestSimParams(t *testing.T) {
	p, err := load(t).SimParams()
	if err != nil {
		t.Fatal(err)
	}
	if p.Hz != 30 || p.Speed != 6.5 || p.StepDist != 3.5 || p.StepUp != 0.4 ||
		p.Radius != 0.35 || p.Height != 1.8 || p.JumpVel != 6.5 || p.Gravity != -20 {
		t.Fatalf("%+v", p)
	}
}

// TestTuningZeroRejected: a tuning key whose 0 would silently disable
// behaviour (here a missing hit_vertical_reach_m, and an explicit 0 for
// interp_delay_ms and input_catchup_max) is a load error.
func TestTuningZeroRejected(t *testing.T) {
	tb, err := os.ReadFile("tuning.json")
	if err != nil {
		t.Fatal(err)
	}
	var tk map[string]any
	if err := json.Unmarshal(tb, &tk); err != nil {
		t.Fatal(err)
	}
	delete(tk, "hit_vertical_reach_m")
	delete(tk, "base_radar_radius_blocks")
	tk["interp_delay_ms"] = 0
	tk["input_catchup_max"] = 0
	out, _ := json.Marshal(tk)
	mp, tp := writeVariant(t, func(s string) string { return s }, string(out))
	_, err = Load(mp, tp)
	if err == nil {
		t.Fatal("want error")
	}
	for _, k := range []string{"hit_vertical_reach_m", "interp_delay_ms", "input_catchup_max", "base_radar_radius_blocks"} {
		if !strings.Contains(err.Error(), "tuning."+k) {
			t.Errorf("error does not name %s: %v", k, err)
		}
	}
	if strings.Contains(err.Error(), "cast_origin_h") {
		t.Errorf("unchanged key reported: %v", err)
	}
}

// TestSummonAbsoluteSpeed: tuning.movement_speed_mps speeds up infantry
// only; a summon's speed_multiplier stays relative to config's walk speed,
// so its absolute speed (SpeedMul × sim Speed) is unchanged, and without the
// override the multiplier is master's value as is.
func TestSummonAbsoluteSpeed(t *testing.T) {
	m := load(t)
	if m.Tuning.MovementSpeedMps != 6.5 || m.Config.MovementSpeedMps != 5 || m.WalkSpeedMps() != 6.5 {
		t.Fatalf("tuning %v config %v walk %v", m.Tuning.MovementSpeedMps, m.Config.MovementSpeedMps, m.WalkSpeedMps())
	}
	p, err := m.SimParams()
	if err != nil {
		t.Fatal(err)
	}
	r, err := m.Rules("war_5")
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range sortedKeys(m.Summons) {
		sm := m.Summons[id]
		st, ok := r.Summon(id)
		if !sm.Enabled || !ok {
			continue
		}
		want := sm.SpeedMultiplier * 5
		if got := float64(float32(st.SpeedMul) * p.Speed); math.Abs(got-want) > 1e-5 {
			t.Errorf("%s: absolute speed %v m/s, want %v", id, got, want)
		}
	}
	m.Tuning.MovementSpeedMps = 0 // absent: config's speed, master multipliers as is
	if m.WalkSpeedMps() != 5 {
		t.Fatalf("fallback walk %v", m.WalkSpeedMps())
	}
	if p, err = m.SimParams(); err != nil || p.Speed != 5 {
		t.Fatalf("fallback params %+v %v", p, err)
	}
	if r, err = m.Rules("war_5"); err != nil {
		t.Fatal(err)
	}
	if st, _ := r.Summon("cavalier"); st.SpeedMul != 2.35 {
		t.Fatalf("fallback cavalier SpeedMul %v", st.SpeedMul)
	}
}

func TestSummonStatsWar5(t *testing.T) {
	m := load(t)
	r, err := m.Rules("war_5")
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]SummonStats{
		"cavalier":    {ID: "cavalier", Building: "base", Cost: 17, HP: 2730, Pw: 100, TypeCap: 0, SpeedMul: 2.35 * 5 / 6.5, HitRadius: 0.9, HitHeight: 2.6, CanTrade: true, CanBuild: true, Skills: []string{"lance_jab", "lance_thrust", "resist"}},
		"siege_beast": {ID: "siege_beast", Building: "siege_foundry", Cost: 20, HP: 4550, Pw: 100, TypeCap: 0, SpeedMul: 0.55 * 5 / 6.5, HitRadius: 1.8, HitHeight: 3.2, Skills: []string{"stomp", "cannon"}},
		"war_spirit":  {ID: "war_spirit", Building: "spirit_gate", Cost: 33, HP: 3120, Pw: 100, TypeCap: 1, SpeedMul: 1.0 * 5 / 6.5, HitRadius: 0.7, HitHeight: 2.8, Skills: []string{"sickle", "ice_chain", "dark_aura"}},
	}
	for id, w := range want {
		got, ok := r.Summon(id)
		if !ok || !reflect.DeepEqual(got, w) {
			t.Errorf("%s: ok=%v got %+v want %+v", id, ok, got, w)
		}
	}
	if _, ok := r.Summon("transport"); ok {
		t.Error("disabled summon transport must not be ok")
	}
}

func TestSummonSkillAsSkill(t *testing.T) {
	m := load(t)
	r, _ := m.Rules("war_5")
	get := func(id string) *Skill {
		s, ok := r.SummonSkill(id)
		if !ok {
			t.Fatalf("no summon skill %s", id)
		}
		return s
	}
	c := get("cannon")
	if c.Geometry != "arc" || math.Abs(c.RangeM-39.0625) > 1e-9 || c.HitCount != 2 || c.HitIntervalMs != 350 || c.StartupMs != 900 || c.ProjectileSpeedMps != 22 || !c.Enabled ||
		!reflect.DeepEqual(c.TargetMultipliers, map[string]float64{"infantry": 0.06, "building": 1, "summon": 0.1}) {
		t.Errorf("cannon: %+v", c)
	}
	if ic := get("ice_chain"); !reflect.DeepEqual(ic.Effects, []Effect{{"slow", 0.3}}) || ic.ProjectileSpeedMps != 28 {
		t.Errorf("ice_chain: %+v", ic)
	}
	if da := get("dark_aura"); da.ChannelDrainPw != 9 || da.ChannelTickMs != 3000 || da.PwCost != 10 || !reflect.DeepEqual(da.Effects, []Effect{{"slow", 0}}) {
		t.Errorf("dark_aura: %+v", da)
	}
	if rs := get("resist"); rs.Geometry != "self" || !reflect.DeepEqual(rs.Effects, []Effect{{"summon_resist", 0}}) {
		t.Errorf("resist: %+v", rs)
	}
	if len(r.SummonSkills()) != 8 {
		t.Errorf("summon skills: %d", len(r.SummonSkills()))
	}
	for id := range m.SummonSkills {
		if _, dup := m.Skills[id]; dup {
			t.Errorf("summon skill id %q also in master skills", id)
		}
	}
}

// TestTuningP2bValidation: each P2b tuning key is checked on load.
func TestTuningP2bValidation(t *testing.T) {
	tb, err := os.ReadFile("tuning.json")
	if err != nil {
		t.Fatal(err)
	}
	try := func(key string, v any) error {
		var tk map[string]any
		if err := json.Unmarshal(tb, &tk); err != nil {
			t.Fatal(err)
		}
		if v == nil {
			delete(tk, key)
		} else {
			tk[key] = v
		}
		out, _ := json.Marshal(tk)
		mp, tp := writeVariant(t, func(s string) string { return s }, string(out))
		_, err := Load(mp, tp)
		return err
	}
	bad := []struct {
		key string
		v   any
	}{
		{"summon_hit", nil},
		{"summon_hit", map[string][]float64{"cavalier": {0.9, 2.6}, "siege_beast": {0, 3.2}, "war_spirit": {0.7, 2.8}}},
		{"summon_hit", map[string][]float64{"cavalier": {0.9, 2.6}, "siege_beast": {1.8, 3.2}, "war_spirit": {0.7, 0}}},
		{"summon_projectile_speed_mps", nil},
		{"summon_projectile_speed_mps", map[string]float64{"ice_chain": 28, "cannon": 0}},
		{"summon_facility_range_m", 0},
		{"summon_resist_blocks", []string{"stun", "no_such_status_xyz"}},
	}
	for _, c := range bad {
		if err := try(c.key, c.v); err == nil || !strings.Contains(err.Error(), c.key) {
			t.Errorf("%s=%v: err=%v, want error naming the key", c.key, c.v, err)
		}
	}
}

// TestBaseRadarTuning: the real master loads the base radar radius (P2c).
func TestBaseRadarTuning(t *testing.T) {
	m := load(t)
	if m.Tuning.BaseRadarRadiusBlocks != 1.5 {
		t.Fatalf("base_radar_radius_blocks=%v, want 1.5", m.Tuning.BaseRadarRadiusBlocks)
	}
}

// TestStepTimingTuning (Task 38): tuning.step_startup_ms / step_recovery_ms
// override config's (master stays 300 / 250); the helpers, sim params and the
// welcome JSON all carry the tuned values; absent, config's are used.
func TestStepTimingTuning(t *testing.T) {
	m := load(t)
	if m.Config.StepStartupMS != 300 || m.Config.StepRecoveryMS != 250 || m.Config.StepInvincibleMS != 450 {
		t.Fatalf("master config changed: %+v", m.Config)
	}
	if m.StepStartupMS() != 60 || m.StepRecoveryMS() != 200 || m.StepTotalMS() != 710 {
		t.Fatalf("tuned step %v/%v total %v", m.StepStartupMS(), m.StepRecoveryMS(), m.StepTotalMS())
	}
	p, err := m.SimParams()
	if err != nil {
		t.Fatal(err)
	}
	if p.StepStartupMs != 60 || p.StepMoveMs != 450 || p.StepRecoveryMs != 200 || p.StepTotalMs() != float32(m.StepTotalMS()) {
		t.Fatalf("sim params %+v", p)
	}
	m.Tuning.StepStartupMs, m.Tuning.StepRecoveryMs = nil, nil
	if m.StepStartupMS() != 300 || m.StepRecoveryMS() != 250 {
		t.Fatalf("fallback %v/%v", m.StepStartupMS(), m.StepRecoveryMS())
	}
	if p, err = m.SimParams(); err != nil || p.StepStartupMs != 300 || p.StepRecoveryMs != 250 {
		t.Fatalf("fallback params %+v %v", p, err)
	}
	neg := -1
	m.Tuning.StepStartupMs = &neg
	if errs := m.Tuning.validate(); !strings.Contains(strings.Join(errs, ";"), "step_startup_ms") {
		t.Fatalf("negative step_startup_ms accepted: %v", errs)
	}
}
