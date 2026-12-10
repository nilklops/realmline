package data

import (
	"fmt"
	"math"
)

// Rules is the master data with a mode's multipliers applied.
type Rules struct {
	Mode              *Mode
	ItemBudget        int
	TerritoryDmgMilli int64
	DeathDmgMilli     int64
	BuildingUnitMilli int64

	m         *Master
	ov        ModeOverride
	buildings map[string]BuildingStats
	summons   map[string]SummonStats
	sskills   map[string]*Skill
}

// SummonStats are mode-adjusted summon values. Skills lists the summon's
// enabled skill ids in master summon_skills order.
type SummonStats struct {
	ID, Building          string
	Cost, HP, Pw, TypeCap int
	SpeedMul              float64 // multiplier of the tuned walk speed (Master.WalkSpeedMps); master speed_multiplier × config/tuned speed
	HitRadius, HitHeight  float64
	CanTrade, CanBuild    bool
	Skills                []string
}

// BuildingStats are mode-adjusted building values (BuildMs in ms).
type BuildingStats struct {
	Cost, HP, BuildMs, Cap int
}

const eps = 1e-9

func ceilEps(x float64) int { return int(math.Ceil(x - eps)) }

// Rules returns the rules for modeID with mode_overrides applied.
func (m *Master) Rules(modeID string) (*Rules, error) {
	mode, ok := m.Modes[modeID]
	if !ok {
		return nil, fmt.Errorf("unknown mode %q", modeID)
	}
	ov, ok := m.Overrides[modeID]
	if !ok {
		return nil, fmt.Errorf("no mode_overrides for %q", modeID)
	}
	deathDmg := mode.DeathDamage
	if wp := m.Tuning.WarPace; wp != nil {
		deathDmg *= wp.DeathCostMul // M16: faster fights, more deaths; keep the gauge's death drain near M13's
	}
	r := &Rules{
		Mode:              mode,
		ItemBudget:        ov.ItemBudget,
		TerritoryDmgMilli: int64(math.Round(mode.TerritoryDamagePerTickAtFull * 1000)),
		DeathDmgMilli:     int64(math.Round(deathDmg * 1000)),
		BuildingUnitMilli: int64(math.Round(mode.BuildingDamageUnit * 1000)),
		m:                 m,
		ov:                ov,
		buildings:         map[string]BuildingStats{},
		summons:           map[string]SummonStats{},
		sskills:           map[string]*Skill{},
	}
	for id, b := range m.Buildings {
		r.buildings[id] = BuildingStats{
			Cost:    ceilEps(float64(b.CrystalCost) * ov.BuildingCostMultiplier),
			HP:      int(math.Floor(float64(b.HP)*ov.BuildingHPMultiplier + 0.5 + eps)),
			BuildMs: ceilEps(float64(b.BuildSec) * 1000 * ov.BuildingTimeMultiplier),
			Cap:     b.CapByMode[modeID],
		}
	}
	for _, id := range sortedKeys(m.Summons) {
		sm := m.Summons[id]
		if !sm.Enabled {
			continue
		}
		hit := m.Tuning.SummonHit[id]
		r.summons[id] = SummonStats{
			ID: id, Building: sm.RequiredBuilding,
			Cost:      ceilEps(float64(sm.CrystalCost) * ov.SummonCostMultiplier),
			HP:        int(math.Floor(float64(sm.HP)*ov.SummonHPMultiplier + 0.5 + eps)),
			Pw:        sm.PW,
			TypeCap:   sm.TypeCap,
			SpeedMul:  m.summonSpeedMul(sm.SpeedMultiplier),
			HitRadius: hit[0], HitHeight: hit[1],
			CanTrade: sm.CanTrade, CanBuild: sm.CanBuild,
		}
	}
	for _, id := range m.SummonSkillOrder {
		ss := m.SummonSkills[id]
		sm, ok := r.summons[ss.SummonID]
		if !ok || !ss.Enabled {
			continue
		}
		sm.Skills = append(sm.Skills, id)
		r.summons[ss.SummonID] = sm
		r.sskills[id] = m.summonSkillAsSkill(ss, mode.MapSizeM)
	}
	return r, nil
}

// summonSkillAsSkill converts a summon_skills row into the Skill shape combat
// casts. range_blocks (1 block = map_size_m/8) wins over range_m when > 0.
func (m *Master) summonSkillAsSkill(ss *SummonSkill, mapSizeM int) *Skill {
	rng := ss.RangeM
	if ss.RangeBlocks > 0 {
		rng = ss.RangeBlocks * float64(mapSizeM) / 8
	}
	sk := &Skill{
		ID: ss.ID, Name: ss.Name, PwCost: ss.PwCost, Power: ss.Power,
		HitCount: ss.HitCount, HitIntervalMs: ss.HitIntervalMs,
		Geometry: ss.Geometry, RangeM: rng,
		RadiusOrHalfWidthM: ss.RadiusOrHalfWidthM, AngleDeg: ss.AngleDeg,
		StartupMs: ss.StartupMs, ActiveMs: ss.ActiveMs, RecoveryMs: ss.RecoveryMs,
		ProjectileSpeedMps: m.Tuning.SummonProjectileSpeedMps[ss.ID],
		TargetMultipliers: map[string]float64{
			"infantry": ss.InfantryMultiplier, "building": ss.BuildingMultiplier, "summon": ss.SummonMultiplier,
		},
		ChannelDrainPw: ss.ChannelDrainPw, ChannelTickMs: ss.ChannelTickMs,
		Enabled: ss.Enabled,
	}
	if ss.EffectID != "" {
		sk.Effects = []Effect{{StatusID: ss.EffectID, Magnitude: ss.EffectMagnitude}}
	}
	return sk
}

// Summon returns mode-adjusted stats of an enabled summon.
func (r *Rules) Summon(id string) (SummonStats, bool) {
	s, ok := r.summons[id]
	return s, ok
}

// SummonSkill returns an enabled summon skill converted to a Skill.
func (r *Rules) SummonSkill(id string) (*Skill, bool) {
	s, ok := r.sskills[id]
	return s, ok
}

// SummonSkills returns all enabled summon skills by id (do not modify).
func (r *Rules) SummonSkills() map[string]*Skill { return r.sskills }

// Master returns the master data the rules were built from.
func (r *Rules) Master() *Master { return r.m }

// Building returns mode-adjusted stats; ok is false for an unknown id.
func (r *Rules) Building(id string) (BuildingStats, bool) {
	b, ok := r.buildings[id]
	return b, ok
}

// MiningMs returns the mining interval for a player holding `held` crystals,
// or -1 when at/over the self-mine cap.
func (r *Rules) MiningMs(held int) int {
	c := r.m.Config
	var base int
	switch {
	case held < c.MineFastUntil:
		base = c.MineFastMS
	case held < c.SelfMineCap:
		base = c.MineSlowMS
	default:
		return -1
	}
	return ceilEps(float64(base) * r.ov.MiningIntervalMultiplier)
}

// WithWarLength returns a copy of the rules for a war of sec seconds
// instead of the mode's max_duration_sec (a battle room's 試合時間). The
// gauge is planned for the mode's full length (expected territory share,
// deaths and building losses over max_duration_sec), and those all pile
// up with time, so the territory damage per tick, the death damage and
// the building unit are scaled by max_duration_sec / sec: a shorter war
// drains the gauges as far as a full-length one. sec <= 0 or the mode's
// own length returns r itself. Everything else (preparation, item budget,
// costs, caps) is kept.
func (r *Rules) WithWarLength(sec int) *Rules {
	def := r.Mode.MaxDurationSec
	if sec <= 0 || sec == def || def <= 0 {
		return r
	}
	f := float64(def) / float64(sec)
	c := *r
	md := *r.Mode
	md.MaxDurationSec = sec
	c.Mode = &md
	scale := func(milli int64) int64 { return int64(math.Round(float64(milli) * f)) }
	c.TerritoryDmgMilli = scale(r.TerritoryDmgMilli)
	c.DeathDmgMilli = scale(r.DeathDmgMilli)
	c.BuildingUnitMilli = scale(r.BuildingUnitMilli)
	return &c
}
