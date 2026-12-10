package data

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"sort"
	"strings"
)

// Master is the typed master data.
type Master struct {
	Version   string
	Config    Config
	Styles    map[string]*Style
	Skills    map[string]*Skill
	Statuses  map[string]*Status
	Loadouts  map[string][]string
	Buildings map[string]*Building
	Items     map[string]*Item
	Maps      map[string]*MapDef
	Modes     map[string]*Mode
	// Affinity is [attacker family, defender family] -> damage multiplier,
	// built from family_counters: 1+bonus when the attacker's family beats
	// the defender's, 1-bonus the other way round; pairs not listed are 1.
	Affinity map[[2]string]float64
	Tuning   Tuning
	// FamilyCounters is master.json family_counters, kept for validation.
	FamilyCounters FamilyCounters

	Overrides    map[string]ModeOverride
	Summons      map[string]*Summon
	SummonSkills map[string]*SummonSkill
	// SummonSkillOrder lists summon_skills ids in master order.
	SummonSkillOrder []string

	// Crafting is data/crafting.json (embedded); its skills are merged into
	// Skills, and Version carries its hash.
	Crafting *Crafting
}

type Style struct {
	ID       string `json:"id"`
	FamilyID string `json:"family_id"`
	Name     string `json:"name"`
	Attack   int    `json:"attack"`
	Defense  int    `json:"defense"`
	Role     string `json:"role"`
	Enabled  bool   `json:"enabled"`
	HP       int    `json:"hp"`
	PW       int    `json:"pw"`
}

// FamilyCounters is the counter triangle between style families (line,
// caster, skirmish; duel and siege have no counters): each entry's family
// deals 1+Bonus damage to the family it beats and takes 1-Bonus back.
type FamilyCounters struct {
	Bonus float64 `json:"bonus"`
	Beats []struct {
		Family string `json:"family"`
		Beats  string `json:"beats"`
	} `json:"beats"`
}

type Status struct {
	ID              string `json:"id"`
	Name            string `json:"name"`
	DurationMs      int    `json:"duration_ms"`
	ImmunityAfterMs int    `json:"immunity_after_ms"`
	Category        string `json:"category"`
	StackRule       string `json:"stack_rule"`
	Rule            string `json:"rule"`
}

type Effect struct {
	StatusID  string  `json:"status_id"`
	Magnitude float64 `json:"magnitude"`
}

type Skill struct {
	ID                 string             `json:"id"`
	Name               string             `json:"name"`
	StyleIDs           []string           `json:"style_ids"`
	FamilyID           string             `json:"family_id"`
	PwCost             int                `json:"pw_cost"`
	Power              int                `json:"power"`
	HitCount           int                `json:"hit_count"`
	HitIntervalMs      int                `json:"hit_interval_ms"`
	Geometry           string             `json:"geometry"`
	RangeM             float64            `json:"range_m"`
	RadiusOrHalfWidthM float64            `json:"radius_or_half_width_m"`
	AngleDeg           float64            `json:"angle_deg"`
	StartupMs          int                `json:"startup_ms"`
	ActiveMs           int                `json:"active_ms"`
	RecoveryMs         int                `json:"recovery_ms"`
	ProjectileSpeedMps float64            `json:"projectile_speed_mps"` // null -> 0
	BuildPoints        int                `json:"build_points"`
	ChannelDrainPw     int                `json:"channel_drain_pw"` // summon skills only; 0 for master skills
	ChannelTickMs      int                `json:"channel_tick_ms"`
	RequiredEffect     string             `json:"required_effect"` // null -> ""
	Effects            []Effect           `json:"effects"`
	TargetMultipliers  map[string]float64 `json:"target_multipliers"`
	Enabled            bool               `json:"enabled"`
	Provenance         string             `json:"provenance"`
	RequiresWeapon     string             `json:"requires_weapon"` // crafting skills: the weapon that unlocks it; "" for master skills
	Spawn              string             `json:"spawn"`           // crafting skills: "cage" raises the cage's pillars; "" otherwise
	// Special ground shapes (unused by the war's skills): InnerM is a donut's safe
	// radius; Share divides a ground hit among the players inside (頭割り);
	// ChaseLockMs > 0 makes a ground disc follow its aimed player until
	// that long before the hit (追いかける印); Cover makes a circle hit
	// everyone the caster's eye sees, at any height (only boxes shelter);
	// AimOffDeg turns a mob's aim (+ left); Ult marks an ultimate (HUD).
	InnerM      float64 `json:"inner_m,omitempty"`
	Share       bool    `json:"share,omitempty"`
	ChaseLockMs int     `json:"chase_lock_ms,omitempty"`
	Cover       bool    `json:"cover,omitempty"`
	AimOffDeg   float64 `json:"aim_off_deg,omitempty"`
	Ult         bool    `json:"ult,omitempty"`
	// Dungeon M4a mechanics:
	// Count marks of a towers / sequence skill; MissPower: an unsoaked
	// tower's hit on every player; ShowMs: how long each sequence mark is
	// shown; TetherMs / BreakM: a tether's life and break distance; PushM:
	// a hit's knockback; Home: cast from the boss's spot (a leap first);
	// PoiseAt / HitWear: a channel to break (the gauge lowered to PoiseAt,
	// each direct hit on the caster wears HitWear more while it winds up).
	Count     int     `json:"count,omitempty"`
	MissPower int     `json:"miss_power,omitempty"`
	ShowMs    int     `json:"show_ms,omitempty"`
	TetherMs  int     `json:"tether_ms,omitempty"`
	BreakM    float64 `json:"break_m,omitempty"`
	PushM     float64 `json:"push_m,omitempty"`
	Home      bool    `json:"home,omitempty"`
	PoiseAt   float64 `json:"poise_at,omitempty"`
	HitWear   float64 `json:"hit_wear,omitempty"`
	// Mass-war magic kits: Element ("fire", "ice", "lightning") names a spell's
	// element, read by a primer; Prime marks the self skill that primes the
	// caster's next spell of an element (呼び水: fire −50 % Pw, ice one more
	// 冷え, lightning 痺れ); LandMs > 0 makes a ground skill a barrage: each
	// of its hits falls this long after it fires (the caster is free
	// meanwhile; the telegraph stays up until the last landing).
	Element string `json:"element,omitempty"`
	Prime   bool   `json:"prime,omitempty"`
	LandMs  int    `json:"land_ms,omitempty"`
	// The healer, 祈り手:
	// Ally makes the skill act on the caster's own team (living infantry
	// and summoned players, the caster included; never enemies, buildings
	// or neutral pillars) and deal no damage: Heal restores that much HP
	// per hit (the anti-stall rules scale it: tuning mass_war heal_*),
	// Cleanse removes that many harmful statuses (mass_war.cleanse_ids
	// order), its Effects land on the allies. Pick (ground only): only the
	// ally nearest the point within radius_or_half_width_m. ZoneTicks > 0
	// (ground only): the point heals whoever stands inside ZoneTicks times,
	// ZoneTickMs apart, the first at the cast (the caster is free meanwhile).
	Ally       bool `json:"ally,omitempty"`
	Heal       int  `json:"heal,omitempty"`
	Cleanse    int  `json:"cleanse,omitempty"`
	Pick       bool `json:"pick,omitempty"`
	ZoneTicks  int  `json:"zone_ticks,omitempty"`
	ZoneTickMs int  `json:"zone_tick_ms,omitempty"`
}

// Spell elements (Skill.Element).
const (
	ElemFire      = "fire"
	ElemIce       = "ice"
	ElemLightning = "lightning"
)

type Building struct {
	ID                 string         `json:"id"`
	Name               string         `json:"name"`
	CrystalCost        int            `json:"crystal_cost"`
	HP                 int            `json:"hp"`
	BuildSec           int            `json:"build_sec"`
	CapByMode          map[string]int `json:"cap_by_mode"`
	TerritoryRadiusBlk float64        `json:"territory_radius_blocks"`
	RadarRadiusBlk     float64        `json:"radar_radius_blocks"`
	PlacementRule      string         `json:"placement_rule"`
	DestructionWeight  float64        `json:"destruction_weight"`
	Rebuildable        bool           `json:"rebuildable"`
	Phase              string         `json:"phase"`
	Enabled            bool           `json:"enabled"`
	Provenance         string         `json:"provenance"`
	MaxPerPlayerPerWar int            `json:"max_per_player_per_war"` // null -> 0
}

type Item struct {
	ID             string `json:"id"`
	Name           string `json:"name"`
	Cost           int    `json:"cost"`
	Resource       string `json:"resource"`
	Total          int    `json:"total"`
	TickAmount     int    `json:"tick_amount"`
	TickIntervalMs int    `json:"tick_interval_ms"`
	Enabled        bool   `json:"enabled"`
}

type BasePos struct {
	Team string  `json:"team"`
	X    float64 `json:"x_m"`
	Z    float64 `json:"z_m"`
}

type CrystalNode struct {
	ID      string  `json:"id"`
	X       float64 `json:"x_m"`
	Z       float64 `json:"z_m"`
	Reserve int     `json:"reserve"`
}

type MapDef struct {
	ID             string        `json:"id"`
	TerrainID      string        `json:"terrain_id"`
	Name           string        `json:"name"`
	ModeID         string        `json:"mode_id"`
	SizeM          int           `json:"size_m"`
	Description    string        `json:"description"`
	Bases          []BasePos     `json:"bases"`
	Spawns         []BasePos     `json:"spawns,omitempty"` // extra spawn gates of both teams (server: players spread over base and gates)
	Crystals       []CrystalNode `json:"crystals"`
	Enabled        bool          `json:"enabled"`
	GeometryStatus string        `json:"geometry_status"`
	// Tutorial: a match server on this map runs the tutorial (server/tutorial.go;
	// such a map is not enabled: no room or lobby offers it as a battlefield)
	Tutorial bool `json:"tutorial,omitempty"`
	// Range: a match server on this map runs the practice range
	// (server/practicerange.go; such a map is not enabled either)
	Range bool `json:"range,omitempty"`
}

type Mode struct {
	ID                           string  `json:"id"`
	PlayersPerTeam               int     `json:"players_per_team"`
	MinHumansPerTeam             int     `json:"min_humans_per_team"`
	MaxDurationSec               int     `json:"max_duration_sec"`
	MapSizeM                     int     `json:"map_size_m"`
	BaseHP                       int     `json:"base_hp"`
	TerritoryRadiusM             float64 `json:"territory_radius_m"`
	SmallRadiusM                 float64 `json:"small_radius_m"`
	BaseRadiusM                  float64 `json:"base_radius_m"`
	ExpectedAvgAreaFraction      float64 `json:"expected_avg_area_fraction"`
	ExpectedDeaths               int     `json:"expected_deaths"`
	ExpectedWeightedBuildingLoss int     `json:"expected_weighted_building_losses"`
	TerritoryDamagePerTickAtFull float64 `json:"territory_damage_per_tick_at_full"`
	DeathDamage                  float64 `json:"death_damage"`
	BuildingDamageUnit           float64 `json:"building_damage_unit"`
	TowerCap                     int     `json:"tower_cap"`
	SmallTowerCap                int     `json:"small_tower_cap"`
	GuardTowerCap                int     `json:"guard_tower_cap"`
	CrystalNodes                 int     `json:"crystal_nodes"`
	BaseNodeReserve              int     `json:"base_node_reserve"`
	SideNodeReserve              int     `json:"side_node_reserve"`
	SummonTotalCap               int     `json:"summon_total_cap"`
	InitialCrystals              int     `json:"initial_crystals"`
	Enabled                      bool    `json:"enabled"`
	Phase                        string  `json:"phase"`
}

type ModeOverride struct {
	ModeID                   string  `json:"mode_id"`
	MiningIntervalMultiplier float64 `json:"mining_interval_multiplier"`
	BuildingCostMultiplier   float64 `json:"building_cost_multiplier"`
	BuildingHPMultiplier     float64 `json:"building_hp_multiplier"`
	BuildingTimeMultiplier   float64 `json:"building_time_multiplier"`
	SummonCostMultiplier     float64 `json:"summon_cost_multiplier"`
	SummonHPMultiplier       float64 `json:"summon_hp_multiplier"`
	ItemBudget               int     `json:"item_budget"`
}

type Summon struct {
	ID               string  `json:"id"`
	Name             string  `json:"name"`
	CrystalCost      int     `json:"crystal_cost"` // null -> 0
	HP               int     `json:"hp"`
	PW               int     `json:"pw"`
	SpeedMultiplier  float64 `json:"speed_multiplier"`
	RequiredBuilding string  `json:"required_building"`
	TypeCap          int     `json:"type_cap"` // null -> 0
	Enabled          bool    `json:"enabled"`
	Role             string  `json:"role"`
	CanTrade         bool    `json:"can_trade"`
	CanBuild         bool    `json:"can_build"`
	Provenance       string  `json:"provenance"`
}

type SummonSkill struct {
	ID                 string  `json:"id"`
	SummonID           string  `json:"summon_id"`
	Name               string  `json:"name"`
	PwCost             int     `json:"pw_cost"`
	Power              int     `json:"power"`
	Geometry           string  `json:"geometry"`
	RangeM             float64 `json:"range_m"`      // null -> 0
	RangeBlocks        float64 `json:"range_blocks"` // null -> 0
	RadiusOrHalfWidthM float64 `json:"radius_or_half_width_m"`
	AngleDeg           float64 `json:"angle_deg"`
	InfantryMultiplier float64 `json:"infantry_multiplier"`
	BuildingMultiplier float64 `json:"building_multiplier"`
	SummonMultiplier   float64 `json:"summon_multiplier"`
	HitCount           int     `json:"hit_count"`
	HitIntervalMs      int     `json:"hit_interval_ms"`
	StartupMs          int     `json:"startup_ms"`
	ActiveMs           int     `json:"active_ms"`
	RecoveryMs         int     `json:"recovery_ms"`
	EffectID           string  `json:"effect_id"` // null -> ""
	EffectMagnitude    float64 `json:"effect_magnitude"`
	ChannelDrainPw     int     `json:"channel_drain_pw"`
	ChannelTickMs      int     `json:"channel_tick_ms"`
	Enabled            bool    `json:"enabled"`
}

// rawMaster lists only the keys we read.
type rawMaster struct {
	Meta struct {
		Version string `json:"version"`
	} `json:"meta"`
	Config         Config         `json:"config"`
	Modes          []*Mode        `json:"modes"`
	Styles         []*Style       `json:"styles"`
	FamilyCounters FamilyCounters `json:"family_counters"`
	Statuses       []*Status      `json:"statuses"`
	Skills         []*Skill       `json:"skills"`
	Loadouts       []struct {
		StyleID  string   `json:"style_id"`
		SkillIDs []string `json:"skill_ids"`
	} `json:"loadouts"`
	Buildings     []*Building    `json:"buildings"`
	ModeOverrides []ModeOverride `json:"mode_overrides"`
	Summons       []*Summon      `json:"summons"`
	SummonSkills  []*SummonSkill `json:"summon_skills"`
	Items         []*Item        `json:"items"`
	Maps          []*MapDef      `json:"maps"`
}

// Load reads master.json and tuning.json, merges the embedded crafting.json
// and validates references.
func Load(masterPath, tuningPath string) (*Master, error) {
	return LoadWith(masterPath, tuningPath, craftingJSON)
}

// LoadWith is Load with the given crafting.json bytes (tests pass variants).
// Master.Version is master meta.version + "+" + the crafting bytes' hash
// (the client bundle computes the same: vite.config.ts).
func LoadWith(masterPath, tuningPath string, crafting []byte) (*Master, error) {
	mb, err := os.ReadFile(masterPath)
	if err != nil {
		return nil, err
	}
	tb, err := os.ReadFile(tuningPath)
	if err != nil {
		return nil, err
	}
	var mkeys, tkeys map[string]json.RawMessage
	if err := json.Unmarshal(mb, &mkeys); err != nil {
		return nil, fmt.Errorf("master: %w", err)
	}
	if err := json.Unmarshal(tb, &tkeys); err != nil {
		return nil, fmt.Errorf("tuning: %w", err)
	}
	var dup []string
	for k := range tkeys {
		if _, ok := mkeys[k]; ok {
			dup = append(dup, k)
		}
	}
	if len(dup) > 0 {
		sort.Strings(dup)
		return nil, fmt.Errorf("tuning.json duplicates master.json top-level keys: %s", strings.Join(dup, ", "))
	}
	var raw rawMaster
	if err := json.Unmarshal(mb, &raw); err != nil {
		return nil, fmt.Errorf("master: %w", err)
	}
	craft, err := parseCrafting(crafting)
	if err != nil {
		return nil, err
	}
	m := &Master{
		Version:      raw.Meta.Version + "+" + craft.Hash,
		Config:       raw.Config,
		Styles:       map[string]*Style{},
		Skills:       map[string]*Skill{},
		Statuses:     map[string]*Status{},
		Loadouts:     map[string][]string{},
		Buildings:    map[string]*Building{},
		Items:        map[string]*Item{},
		Maps:         map[string]*MapDef{},
		Modes:        map[string]*Mode{},
		Affinity:     map[[2]string]float64{},
		Overrides:    map[string]ModeOverride{},
		Summons:      map[string]*Summon{},
		SummonSkills: map[string]*SummonSkill{},
	}
	td := json.NewDecoder(bytes.NewReader(tb))
	td.DisallowUnknownFields() // a typo in tuning.json must not silently fall back to 0
	if err := td.Decode(&m.Tuning); err != nil {
		return nil, fmt.Errorf("tuning: %w", err)
	}
	for _, v := range raw.Styles {
		m.Styles[v.ID] = v
	}
	for _, v := range raw.Skills {
		eff := m.Tuning.HitScale.Apply(*v) // Task 42: every reader sees the effective hit shape
		m.Skills[v.ID] = &eff
	}
	for _, v := range raw.Statuses {
		m.Statuses[v.ID] = v
	}
	for _, v := range raw.Loadouts {
		m.Loadouts[v.StyleID] = v.SkillIDs
	}
	for _, v := range raw.Buildings {
		m.Buildings[v.ID] = v
	}
	for _, v := range raw.Items {
		m.Items[v.ID] = v
	}
	for _, v := range raw.Maps {
		m.Maps[v.ID] = v
	}
	for _, v := range raw.Modes {
		m.Modes[v.ID] = v
	}
	m.FamilyCounters = raw.FamilyCounters
	for _, c := range raw.FamilyCounters.Beats {
		m.Affinity[[2]string{c.Family, c.Beats}] = 1 + raw.FamilyCounters.Bonus
		m.Affinity[[2]string{c.Beats, c.Family}] = 1 - raw.FamilyCounters.Bonus
	}
	for _, v := range raw.ModeOverrides {
		m.Overrides[v.ModeID] = v
	}
	for _, v := range raw.Summons {
		m.Summons[v.ID] = v
	}
	for _, v := range raw.SummonSkills {
		m.SummonSkills[v.ID] = v
		m.SummonSkillOrder = append(m.SummonSkillOrder, v.ID)
	}
	m.mergeCrafting(craft)
	if err := m.validate(); err != nil {
		return nil, err
	}
	return m, nil
}

func (m *Master) validate() error {
	var errs []string
	for _, id := range sortedKeys(m.Skills) {
		s := m.Skills[id]
		for _, st := range s.StyleIDs {
			if _, ok := m.Styles[st]; !ok {
				errs = append(errs, fmt.Sprintf("skill %q: unknown style_id %q", id, st))
			}
		}
		if s.RequiredEffect != "" {
			if _, ok := m.Statuses[s.RequiredEffect]; !ok {
				errs = append(errs, fmt.Sprintf("skill %q: unknown required_effect %q", id, s.RequiredEffect))
			}
		}
		for _, e := range s.Effects {
			if _, ok := m.Statuses[e.StatusID]; !ok {
				errs = append(errs, fmt.Sprintf("skill %q: unknown effect status_id %q", id, e.StatusID))
			}
		}
		switch s.Element {
		case "", ElemFire, ElemIce, ElemLightning:
		default:
			errs = append(errs, fmt.Sprintf("skill %q: unknown element %q", id, s.Element))
		}
		if s.Prime && s.Geometry != "self" {
			errs = append(errs, fmt.Sprintf("skill %q: prime needs geometry self", id))
		}
		if s.LandMs < 0 || (s.LandMs > 0 && s.Geometry != "ground") {
			errs = append(errs, fmt.Sprintf("skill %q: land_ms %d needs geometry ground and >= 0", id, s.LandMs))
		}
		if s.Ally {
			if s.Power != 0 || s.LandMs != 0 || s.PushM != 0 || (s.Geometry != "ground" && s.Geometry != "circle") {
				errs = append(errs, fmt.Sprintf("skill %q: an ally skill is ground or circle, with no power, land_ms or push", id))
			}
			if s.Heal < 0 || s.Cleanse < 0 || s.Heal == 0 && s.Cleanse == 0 && len(s.Effects) == 0 {
				errs = append(errs, fmt.Sprintf("skill %q: an ally skill heals, cleanses or applies an effect", id))
			}
		} else if s.Heal != 0 || s.Cleanse != 0 {
			errs = append(errs, fmt.Sprintf("skill %q: heal and cleanse need ally", id))
		}
		if (s.Pick || s.ZoneTicks != 0) && (!s.Ally || s.Geometry != "ground") {
			errs = append(errs, fmt.Sprintf("skill %q: pick and zone_ticks need an ally ground skill", id))
		}
		if s.ZoneTicks < 0 || (s.ZoneTicks > 1 && s.ZoneTickMs <= 0) || (s.Pick && s.ZoneTicks != 0) {
			errs = append(errs, fmt.Sprintf("skill %q: zone_ticks %d / zone_tick_ms %d (and no pick)", id, s.ZoneTicks, s.ZoneTickMs))
		}
	}
	for _, id := range m.Tuning.MassWar.CleanseIDs {
		if _, ok := m.Statuses[id]; !ok {
			errs = append(errs, fmt.Sprintf("tuning mass_war.cleanse_ids: unknown status %q", id))
		}
	}
	fams := map[string]bool{}
	for _, st := range m.Styles {
		fams[st.FamilyID] = true
	}
	if b := m.FamilyCounters.Bonus; b < 0 || b > 0.1 {
		errs = append(errs, fmt.Sprintf("family_counters.bonus %v, want 0..0.1", b))
	}
	for _, c := range m.FamilyCounters.Beats {
		if !fams[c.Family] || !fams[c.Beats] || c.Family == c.Beats {
			errs = append(errs, fmt.Sprintf("family_counters: bad pair %q beats %q", c.Family, c.Beats))
		}
	}
	for _, st := range sortedKeys(m.Loadouts) {
		if _, ok := m.Styles[st]; !ok {
			errs = append(errs, fmt.Sprintf("loadout: unknown style %q", st))
		}
		ids := m.Loadouts[st]
		if len(ids) > m.Config.SkillSlots {
			errs = append(errs, fmt.Sprintf("loadout %q: %d skills, exceeds skill_slots=%d", st, len(ids), m.Config.SkillSlots))
		}
		pts := 0
		for _, sid := range ids {
			sk, ok := m.Skills[sid]
			if !ok {
				errs = append(errs, fmt.Sprintf("loadout %q: unknown skill %q", st, sid))
				continue
			}
			pts += sk.BuildPoints
		}
		if pts > m.Config.LoadoutBudget {
			errs = append(errs, fmt.Sprintf("loadout %q: build points %d exceed loadout_budget=%d", st, pts, m.Config.LoadoutBudget))
		}
	}
	if m.Config.SkillSlots != 8 {
		errs = append(errs, fmt.Sprintf("config.skill_slots=%d, want 8", m.Config.SkillSlots))
	}
	if m.Config.LoadoutBudget != 16 {
		errs = append(errs, fmt.Sprintf("config.loadout_budget=%d, want 16", m.Config.LoadoutBudget))
	}
	errs = append(errs, m.Tuning.validate()...)
	for _, id := range sortedKeys(m.Tuning.BackstepM) {
		if _, ok := m.Skills[id]; !ok {
			errs = append(errs, fmt.Sprintf("tuning.backstep_m: unknown skill %q", id))
		}
	}
	errs = append(errs, m.validateSummons()...)
	errs = append(errs, m.validateCrafting()...)
	errs = append(errs, m.validateHorseGear()...)
	// A stealthed actor must show itself to a target the stealth skill can reach.
	maxStealthRange := 0.0
	for _, s := range m.Skills {
		if s.RequiredEffect == "stealth" && s.RangeM > maxStealthRange {
			maxStealthRange = s.RangeM
		}
	}
	if m.Tuning.StealthRevealM < maxStealthRange+1 {
		errs = append(errs, fmt.Sprintf("tuning.stealth_reveal_m=%v, must be >= %v (max stealth skill range_m + 1)", m.Tuning.StealthRevealM, maxStealthRange+1))
	}
	if len(errs) > 0 {
		return fmt.Errorf("master validation: %s", strings.Join(errs, "; "))
	}
	return nil
}

func sortedKeys[V any](mp map[string]V) []string {
	ks := make([]string, 0, len(mp))
	for k := range mp {
		ks = append(ks, k)
	}
	sort.Strings(ks)
	return ks
}

// validateSummons checks the P2b tuning keys against the enabled summons.
func (m *Master) validateSummons() []string {
	var errs []string
	t := &m.Tuning
	for _, id := range sortedKeys(m.Summons) {
		if !m.Summons[id].Enabled {
			continue
		}
		h, ok := t.SummonHit[id]
		if !ok || !(h[0] > 0) || !(h[1] > 0) {
			errs = append(errs, fmt.Sprintf("tuning.summon_hit.%s=%v, need radius and height > 0", id, h))
		}
	}
	for _, id := range m.SummonSkillOrder {
		ss := m.SummonSkills[id]
		sm, ok := m.Summons[ss.SummonID]
		if !ss.Enabled || !ok || !sm.Enabled {
			continue
		}
		if ss.Geometry == "projectile" || ss.Geometry == "arc" {
			if !(t.SummonProjectileSpeedMps[id] > 0) {
				errs = append(errs, fmt.Sprintf("tuning.summon_projectile_speed_mps.%s=%v, must be > 0", id, t.SummonProjectileSpeedMps[id]))
			}
		}
	}
	if !(t.SummonFacilityRangeM > 0) {
		errs = append(errs, fmt.Sprintf("tuning.summon_facility_range_m=%v, must be > 0", t.SummonFacilityRangeM))
	}
	for _, id := range t.SummonResistBlocks {
		if _, ok := m.Statuses[id]; !ok {
			errs = append(errs, fmt.Sprintf("tuning.summon_resist_blocks: unknown status %q", id))
		}
	}
	return errs
}
