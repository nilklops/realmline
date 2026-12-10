package data

import (
	"encoding/json"
	"fmt"
)

// Tuning holds builder-owned values (data/tuning.json), separate from master.json.
type Tuning struct {
	CapsuleRadius     float64               `json:"capsule_radius"`
	CapsuleHeight     float64               `json:"capsule_height"`
	JumpVelocity      float64               `json:"jump_velocity"`
	Gravity           float64               `json:"gravity"`
	ProjectileGravity float64               `json:"projectile_gravity"`
	ArcApexM          float64               `json:"arc_apex_m"`
	Footprints        map[string][2]float64 `json:"footprints"` // building id -> width x depth (m)
	MinSpacingM       float64               `json:"min_spacing_m"`
	StepUpM           float64               `json:"step_up_m"`
	MaxWalkSlopeDeg   float64               `json:"max_walk_slope_deg"` // steeper terrain blocks walking (also pathfinding)
	// Auto hop (sim: walking into a ledge or a steep bank up to hop_max_m hops onto it)
	HopMaxM       float64 `json:"hop_max_m"`       // highest rise an auto hop climbs (> step_up_m)
	HopClearM     float64 `json:"hop_clear_m"`     // the hop's apex is this far above the landing
	HopCooldownMs float64 `json:"hop_cooldown_ms"` // no new auto hop for this long after one
	HopProbeM     float64 `json:"hop_probe_m"`     // furthest ahead of the body a landing is looked for
	NearM         float64 `json:"near_m"`          // closer than this: sent at 20Hz
	EnemyVisibleM float64 `json:"enemy_visible_m"` // enemies farther than this are not sent

	// Infantry walk speed (m/s), overriding config.movement_speed_mps; absent
	// (0) uses config's. Summon speed_multiplier stays relative to config's
	// value (Master.WalkSpeedMps / Rules), so summons keep their speed.
	MovementSpeedMps float64 `json:"movement_speed_mps,omitempty"`

	// Side step timing (ms), overriding config.step_startup_ms /
	// step_recovery_ms (Task 38: a snappy dodge); absent uses config's. 0 is
	// a real value, hence pointers. sim.ParamsFromJSON reads the same keys,
	// and Master.StepStartupMS / StepRecoveryMS give the combat engine the
	// same numbers.
	StepStartupMs  *int `json:"step_startup_ms,omitempty"`
	StepRecoveryMs *int `json:"step_recovery_ms,omitempty"`

	// Wider hit shapes (Task 42); absent leaves master's shapes as they are.
	// Load applies it to every master skill, so combat, devbots and loadtest
	// see the effective shapes; the client's master.ts applies the same rule.
	HitScale *HitScale `json:"hit_scale,omitempty"`

	// War combat pace (M16: fights were slow); absent keeps master's
	// numbers.
	WarPace *WarPace `json:"war_pace,omitempty"`
	// MassWar: the 2026-12-08 mass-war statuses' rules (combat: brace, rally)
	MassWar MassWar `json:"mass_war"`

	// Combat (Task 6).
	CastOriginH            float64            `json:"cast_origin_h"`            // eye/chest height above the feet: line-of-sight and projectile origin
	HitVerticalReachM      float64            `json:"hit_vertical_reach_m"`     // cone/circle/ground/arc: max |dy| between the shape's base and a target's feet
	LinePitchMaxDeg        float64            `json:"line_pitch_max_deg"`       // line skills follow the aim pitch clamped to ± this
	StatusDefaultMagnitude map[string]float64 `json:"status_default_magnitude"` // used when a skill effect's master magnitude is 0
	OfferedStyles          []string           `json:"offered_styles"`           // styles a player may pick in P0 (ValidateLoadout)

	// P2a: stealth, backstep.
	BaseRadarRadiusBlocks float64            `json:"base_radar_radius_blocks"` // P2c: radar radius of the base building (blocks)
	StealthRevealM        float64            `json:"stealth_reveal_m"`         // a stealthed actor is visible to enemies within this distance (> every stealth skill's range_m)
	StealthSpeedMul       float64            `json:"stealth_speed_mul"`        // move speed multiplier while stealthed
	BackstepM             map[string]float64 `json:"backstep_m"`               // skill id -> metres the caster steps back on cast

	// P2b: summons.
	SummonHit                map[string][2]float64 `json:"summon_hit"`                  // summon id -> hit radius (m), hit height (m)
	SummonProjectileSpeedMps map[string]float64    `json:"summon_projectile_speed_mps"` // summon skill id -> projectile speed
	SummonFacilityRangeM     float64               `json:"summon_facility_range_m"`     // the summoning building must be within this distance
	SummonResistBlocks       []string              `json:"summon_resist_blocks"`        // statuses summon_resist blocks

	// Practice dummies (server flag -practice, Task 7).
	PracticeDummySkill   string  `json:"practice_dummy_skill"`    // skill the swinging dummy uses
	PracticeDummySwingMs int64   `json:"practice_dummy_swing_ms"` // the swinging dummy casts every this many ms
	PracticeDummyDistM   float64 `json:"practice_dummy_dist_m"`   // dummies stand this far from their base toward the map centre
	PracticeDummyGapM    float64 `json:"practice_dummy_gap_m"`    // and this far apart (sideways)

	// Server input handling and spawning (Task 7).
	InputBacklogMax int     `json:"input_backlog_max"` // unapplied input records kept after a tick; older extras are dropped
	InputCatchupMax int     `json:"input_catchup_max"` // most input records applied in one tick (credit cap)
	InputPendingMax int     `json:"input_pending_max"` // hard cap on queued records before applying
	SpawnRingM      float64 `json:"spawn_ring_m"`      // players spawn on a ring of this radius around their base
	SpawnRingStepM  float64 `json:"spawn_ring_step_m"` // shrink the ring by this until the point is in the Spawn mask

	// War flow (Task 9).
	WarResolutionSec int `json:"war_resolution_sec"` // the Resolution phase (result screen) lasts this long, then back to Queue

	// Changing style at the home base during a war (base-camp; server/restyle.go).
	RestyleCooldownMs int64 `json:"restyle_cooldown_ms"` // a player changes style at most once per this many ms in a war
	RestylePeaceMs    int64 `json:"restyle_peace_ms"`    // and only when it has dealt or taken no enemy damage for this long

	// Economy (Task 10).
	RequestIDWindow int `json:"request_id_window"` // results of the last this-many request_ids are kept per player for replays

	// Server request hygiene (Task 12).
	RequestMaxLen      int `json:"request_max_len"`       // request_id / type / item id strings longer than this (bytes) are ignored
	RequestsPerTickMax int `json:"requests_per_tick_max"` // C->S build/trade/warehouse/item requests kept per client per tick; more are answered "busy"

	// Buildings (Task 11).
	BuildingHeights map[string]float64 `json:"building_heights"` // building id -> collision box height (m) above the highest ground under its footprint
	BuildingSinkM   float64            `json:"building_sink_m"`  // the box bottom sits this far below the lowest ground under the footprint

	// Browser client presentation (Task 8; the server does not use these).
	InterpDelayMs          float64 `json:"interp_delay_ms"`           // other actors are drawn this far behind the newest snapshot
	CameraPitchUpMaxDeg    float64 `json:"camera_pitch_up_max_deg"`   // how far the TPS camera may look up (down is config camera_pitch_down_max_deg)
	CameraCollisionMarginM float64 `json:"camera_collision_margin_m"` // the camera stays this far in front of terrain and props
	RemoteHideAfterMs      float64 `json:"remote_hide_after_ms"`      // an actor missing from snapshots this long is hidden
	ReconcileSnapM         float64 `json:"reconcile_snap_m"`          // a prediction correction larger than this snaps instead of fading
	InterpTeleportM        float64 `json:"interp_teleport_m"`         // a jump between two snapshots larger than this is not interpolated
	NameplateMaxM          float64 `json:"nameplate_max_m"`           // name plates are shown within this distance

	// M14: the rideable horse (data/horse.go). sim.ParamsFromJSON reads the
	// movement keys of the same object.
	Horse Horse `json:"horse"`

	// Sprint (hold Shift): sim.ParamsFromJSON reads it (sim/sprint.go).
	Sprint Sprint `json:"sprint"`

	// browser client presentation (motion and effects); the server does not use these
	Anim json.RawMessage `json:"anim"`
	Fx   json.RawMessage `json:"fx"`
}

// validate reports tuning keys whose zero (or wrong sign) would silently
// disable behaviour. DisallowUnknownFields catches a typo but not a missing
// key, which decodes as 0: e.g. hit_vertical_reach_m 0 would make every
// cone/circle miss a target standing on a slope. Keys where 0 is a real
// value (projectile_gravity, min_spacing_m, building_sink_m, ...) are not
// checked.
func (t *Tuning) validate() []string {
	var errs []string
	pos := func(key string, v float64) {
		if !(v > 0) {
			errs = append(errs, fmt.Sprintf("tuning.%s=%v, must be > 0", key, v))
		}
	}
	pos("capsule_radius", t.CapsuleRadius)
	pos("capsule_height", t.CapsuleHeight)
	pos("jump_velocity", t.JumpVelocity)
	if !(t.Gravity < 0) {
		errs = append(errs, fmt.Sprintf("tuning.gravity=%v, must be < 0", t.Gravity))
	}
	pos("arc_apex_m", t.ArcApexM)
	if t.MovementSpeedMps < 0 {
		errs = append(errs, fmt.Sprintf("tuning.movement_speed_mps=%v, must be > 0 (or absent)", t.MovementSpeedMps))
	}
	for _, kv := range []struct {
		key string
		v   *int
	}{{"step_startup_ms", t.StepStartupMs}, {"step_recovery_ms", t.StepRecoveryMs}} {
		if kv.v != nil && *kv.v < 0 {
			errs = append(errs, fmt.Sprintf("tuning.%s=%v, must be >= 0 (or absent)", kv.key, *kv.v))
		}
	}
	if h := t.HitScale; h != nil {
		pos("hit_scale.melee_range_mul", h.MeleeRangeMul)
		pos("hit_scale.melee_max_range_m", h.MeleeMaxRangeM)
		pos("hit_scale.projectile_width_mul", h.ProjectileWidthMul)
		pos("hit_scale.line_width_mul", h.LineWidthMul)
		pos("hit_scale.dash_width_mul", h.DashWidthMul)
		pos("hit_scale.area_radius_mul", h.AreaRadiusMul)
		if h.MeleeAngleAddDeg < 0 {
			errs = append(errs, fmt.Sprintf("tuning.hit_scale.melee_angle_add_deg=%v, must be >= 0", h.MeleeAngleAddDeg))
		}
	}
	if p := t.WarPace; p != nil {
		pos("war_pace.infantry_taken_mul", p.InfantryTakenMul)
		pos("war_pace.pw_regen_amount", float64(p.PwRegenAmount))
		pos("war_pace.death_cost_mul", p.DeathCostMul)
	}
	pos("step_up_m", t.StepUpM)
	pos("max_walk_slope_deg", t.MaxWalkSlopeDeg)
	if !(t.HopMaxM > t.StepUpM) {
		errs = append(errs, fmt.Sprintf("tuning.hop_max_m=%v, must be > step_up_m", t.HopMaxM))
	}
	pos("hop_clear_m", t.HopClearM)
	pos("hop_cooldown_ms", t.HopCooldownMs)
	pos("hop_probe_m", t.HopProbeM)
	pos("near_m", t.NearM)
	pos("enemy_visible_m", t.EnemyVisibleM)
	pos("cast_origin_h", t.CastOriginH)
	pos("hit_vertical_reach_m", t.HitVerticalReachM)
	pos("line_pitch_max_deg", t.LinePitchMaxDeg)
	pos("practice_dummy_swing_ms", float64(t.PracticeDummySwingMs))
	pos("input_backlog_max", float64(t.InputBacklogMax))
	pos("input_catchup_max", float64(t.InputCatchupMax))
	pos("input_pending_max", float64(t.InputPendingMax))
	pos("spawn_ring_step_m", t.SpawnRingStepM)
	pos("war_resolution_sec", float64(t.WarResolutionSec))
	pos("restyle_cooldown_ms", float64(t.RestyleCooldownMs))
	pos("restyle_peace_ms", float64(t.RestylePeaceMs))
	pos("request_id_window", float64(t.RequestIDWindow))
	pos("request_max_len", float64(t.RequestMaxLen))
	pos("requests_per_tick_max", float64(t.RequestsPerTickMax))
	pos("interp_delay_ms", t.InterpDelayMs)
	pos("camera_pitch_up_max_deg", t.CameraPitchUpMaxDeg)
	pos("remote_hide_after_ms", t.RemoteHideAfterMs)
	pos("reconcile_snap_m", t.ReconcileSnapM)
	pos("interp_teleport_m", t.InterpTeleportM)
	pos("nameplate_max_m", t.NameplateMaxM)
	pos("base_radar_radius_blocks", t.BaseRadarRadiusBlocks)
	pos("stealth_speed_mul", t.StealthSpeedMul)
	pos("mass_war.chill_stacks", float64(t.MassWar.ChillStacks))
	pos("mass_war.static_arc_m", t.MassWar.StaticArcM)
	pos("mass_war.static_arc_n", float64(t.MassWar.StaticArcN))
	pos("mass_war.static_arc_mul", t.MassWar.StaticArcMul)
	pos("mass_war.prime_ms", float64(t.MassWar.PrimeMs))
	pos("mass_war.heal_window_ms", float64(t.MassWar.HealWindowMs))
	pos("mass_war.heal_floor", t.MassWar.HealFloor)
	pos("mass_war.heal_mark_mul", t.MassWar.HealMarkMul)
	if c := t.MassWar.HealStackCut; c < 0 || c > 1 || t.MassWar.HealFloor > 1 || t.MassWar.HealMarkMul > 1 {
		errs = append(errs, "tuning.mass_war: heal_stack_cut in 0..1, heal_floor and heal_mark_mul at most 1")
	}
	errs = append(errs, t.Horse.validate()...)
	pos("sprint.speed_mul", t.Sprint.SpeedMul)
	pos("sprint.stamina_max", t.Sprint.StaminaMax)
	pos("sprint.drain_per_s", t.Sprint.DrainPerS)
	pos("sprint.regen_per_s", t.Sprint.RegenPerS)
	pos("sprint.regen_delay_ms", t.Sprint.RegenDelayMs)
	pos("sprint.restart_min", t.Sprint.RestartMin)
	pos("sprint.hit_regen_delay_ms", t.Sprint.HitRegenDelayMs)
	for _, id := range sortedKeys(t.BackstepM) {
		if t.BackstepM[id] < 0 {
			errs = append(errs, fmt.Sprintf("tuning.backstep_m.%s=%v, must be >= 0", id, t.BackstepM[id]))
		}
	}
	for _, id := range sortedKeys(t.Footprints) {
		pos("footprints."+id+"[0]", t.Footprints[id][0])
		pos("footprints."+id+"[1]", t.Footprints[id][1])
	}
	for _, id := range sortedKeys(t.BuildingHeights) {
		pos("building_heights."+id, t.BuildingHeights[id])
	}
	return errs
}

// WarPace speeds up war fights (M16). InfantryTakenMul multiplies the
// direct skill damage and DoT an infantry actor takes from infantry and
// summons (tower shots, and damage to buildings and summons, are as in
// master, so towers fall and the gauge drains from buildings as before).
// PwRegenAmount replaces config pw_regen_amount (Pw per regen tick).
// DeathCostMul multiplies the war modes' death_damage (Rules.DeathDmgMilli):
// players die more often, and the gauge should not drain that much faster.
// combat.Engine.InfantryTakenMul / PwRegenAmount carry them.
type WarPace struct {
	InfantryTakenMul float64 `json:"infantry_taken_mul"`
	PwRegenAmount    int     `json:"pw_regen_amount"`
	DeathCostMul     float64 `json:"death_cost_mul"`
	// AreaShareCap (mass war): a skill hit that reaches more than this many
	// players at once shares its power among them (power × cap / n each,
	// rounded up), so a blob takes less per head but more in total. 0 = off.
	AreaShareCap int `json:"area_share_cap"`
}

// MassWar holds the rules of the mass-war statuses. brace: a hit whose
// source stands within BraceHalfDeg of the braced actor's facing is
// multiplied by BraceMul and does not stagger; a projectile or line skill
// from there is stopped (0 damage), and projectiles catch a braced actor
// from the front BraceCatchM wider (a shield wall). rally: the holder deals
// ×(1+magnitude); allies within RallyAuraM deal ×(1+magnitude/2).
// chill: ChillStacks stacks turn into snare. static: the next damaging
// skill hit arcs to up to StaticArcN allies of the holder within
// StaticArcM for StaticArcMul of its amount.
type MassWar struct {
	BraceHalfDeg float64 `json:"brace_half_deg"`
	BraceMul     float64 `json:"brace_mul"`
	BraceCatchM  float64 `json:"brace_catch_m"`
	RallyAuraM   float64 `json:"rally_aura_m"`
	ChillStacks  int     `json:"chill_stacks"`
	StaticArcM   float64 `json:"static_arc_m"`
	StaticArcN   int     `json:"static_arc_n"`
	StaticArcMul float64 `json:"static_arc_mul"`
	// PrimeMs: how long a primer (data.Skill.Prime, 呼び水) waits for the
	// next spell of an element before it fades.
	PrimeMs int `json:"prime_ms"`
	// IceSnaredMul (wars only, round 16): an ice spell's (Skill.Element
	// "ice") direct hit on a target under 縛り (snare) deals this much more
	// (×IceSnaredMul): the frostbinder's payoff for stacking 冷え into 縛り.
	// The server sets combat.Engine.IceSnaredMul in war modes; 0 or 1 = off.
	IceSnaredMul float64 `json:"ice_snared_mul,omitempty"`
	// The healer's anti-stall rules. A heal is remembered on its target for
	// HealWindowMs with its stream (source and skill); a new heal is scaled
	// by max(HealFloor, 1 - HealStackCut × n), n the other streams that
	// healed the target within the window. A target under 印 (mark)
	// receives ×HealMarkMul of every heal and of a barrier (aegis).
	// CleanseIDs: the harmful statuses a cleanse removes, first match first.
	HealWindowMs int      `json:"heal_window_ms"`
	HealStackCut float64  `json:"heal_stack_cut"`
	HealFloor    float64  `json:"heal_floor"`
	HealMarkMul  float64  `json:"heal_mark_mul"`
	CleanseIDs   []string `json:"cleanse_ids"`
}

// HitScale widens skill hit shapes (Task 42: landing hits was too hard).
// Melee is a cone whose master range_m is at most MeleeMaxRangeM: its range
// is multiplied and its angle widened. Projectile and arc widths, line
// widths, dash widths and circle/ground radii are multiplied. Long cones,
// ranges of other skills, timings and damage are untouched.
type HitScale struct {
	MeleeRangeMul      float64 `json:"melee_range_mul"`
	MeleeAngleAddDeg   float64 `json:"melee_angle_add_deg"`
	MeleeMaxRangeM     float64 `json:"melee_max_range_m"`
	ProjectileWidthMul float64 `json:"projectile_width_mul"`
	LineWidthMul       float64 `json:"line_width_mul"`
	DashWidthMul       float64 `json:"dash_width_mul"`
	AreaRadiusMul      float64 `json:"area_radius_mul"`
}

// Apply returns s with its effective hit shape. client/src/master.ts
// effectiveSkill is the same rule (TestHitShapeFixture keeps them equal).
func (h *HitScale) Apply(s Skill) Skill {
	if h == nil {
		return s
	}
	switch s.Geometry {
	case "cone":
		if s.RangeM <= h.MeleeMaxRangeM {
			s.RangeM *= h.MeleeRangeMul
			s.AngleDeg += h.MeleeAngleAddDeg
		}
	case "projectile", "arc":
		s.RadiusOrHalfWidthM *= h.ProjectileWidthMul
	case "line":
		s.RadiusOrHalfWidthM *= h.LineWidthMul
	case "dash":
		s.RadiusOrHalfWidthM *= h.DashWidthMul
	case "circle", "ground":
		s.RadiusOrHalfWidthM *= h.AreaRadiusMul
	}
	return s
}

// Sprint is tuning.sprint: held Shift runs faster on foot while stamina lasts.
type Sprint struct {
	SpeedMul        float64 `json:"speed_mul"`          // sprint speed = walk speed × this
	StaminaMax      float64 `json:"stamina_max"`        // a full bar
	DrainPerS       float64 `json:"drain_per_s"`        // spent per second of sprinting (while moving)
	RegenPerS       float64 `json:"regen_per_s"`        // regained per second when not sprinting
	RegenDelayMs    float64 `json:"regen_delay_ms"`     // regen starts this long after the last sprint
	RestartMin      float64 `json:"restart_min"`        // ran out: no sprint until the stamina is back to this
	HitRegenDelayMs float64 `json:"hit_regen_delay_ms"` // taking damage pauses the regen this long
}
