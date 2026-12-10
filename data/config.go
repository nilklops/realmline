package data

import (
	"bytes"
	"encoding/json"
)

// Config mirrors master.json "config" (all keys, typed).
type Config struct {
	Factions                 int     `json:"factions"`
	ContestedTerritories     int     `json:"contested_territories"`
	ConcurrentWars           int     `json:"concurrent_wars"`
	BaseHPInfantry           int     `json:"base_hp_infantry"`
	BasePW                   int     `json:"base_pw"`
	PWRegenAmount            int     `json:"pw_regen_amount"`
	PWRegenIntervalMS        int     `json:"pw_regen_interval_ms"`
	PWRegenCrouchMS          int     `json:"pw_regen_crouch_ms"`
	PWRegenSkipDuringAttack  bool    `json:"pw_regen_skip_during_attack"`
	MovementSpeedMps         int     `json:"movement_speed_mps"`
	StepDistanceM            float64 `json:"step_distance_m"`
	StepStartupMS            int     `json:"step_startup_ms"`
	StepInvincibleMS         int     `json:"step_invincible_ms"`
	StepRecoveryMS           int     `json:"step_recovery_ms"`
	DamageOverlapMS          int     `json:"damage_overlap_ms"`
	RespawnInitialSec        int     `json:"respawn_initial_sec"`
	RespawnIncrementSec      int     `json:"respawn_increment_sec"`
	RespawnCapSec            int     `json:"respawn_cap_sec"`
	RespawnInvulnerabilityMS int     `json:"respawn_invulnerability_ms"`
	ItemBudget               int     `json:"item_budget"`
	SkillSlots               int     `json:"skill_slots"`
	LoadoutBudget            int     `json:"loadout_budget"`
	MinDeclarationVotes      int     `json:"min_declaration_votes"`
	DeclarationVoteSec       int     `json:"declaration_vote_sec"`
	PreparationSec           int     `json:"preparation_sec"`
	ReconnectReserveSec      int     `json:"reconnect_reserve_sec"`
	// SeatBotGraceSec: a battle room's player (match -hold-seats) offline
	// this long while its war runs gets a stand-in bot in its seat
	// (server/standin.go); 0: never
	SeatBotGraceSec         int `json:"seat_bot_grace_sec"`
	TerritoryGridResolution int `json:"territory_grid_resolution"`
	TerritoryTickSec        int `json:"territory_tick_sec"`
	ServerTickHz            int `json:"server_tick_hz"`
	NearReplicationHz       int `json:"near_replication_hz"`
	FarReplicationHz        int `json:"far_replication_hz"`
	// MidReplicationHz: bodies between ReplicationCloseM and tuning near_m
	// that are not in an action are sent at this rate (0: near rate);
	// ReplicationCloseM 0 = near_m (no mid ring). server/replicate.go.
	MidReplicationHz            int     `json:"mid_replication_hz"`
	ReplicationCloseM           float64 `json:"replication_close_m"`
	RadarFarHz                  float64 `json:"radar_far_hz"`
	KillCrystalGain             int     `json:"kill_crystal_gain"`
	DeathCrystalLoss            int     `json:"death_crystal_loss"`
	PersonalCrystalCap          int     `json:"personal_crystal_cap"`
	SelfMineCap                 int     `json:"self_mine_cap"`
	MineFastUntil               int     `json:"mine_fast_until"`
	MineFastMS                  int     `json:"mine_fast_ms"`
	MineSlowMS                  int     `json:"mine_slow_ms"`
	HealTickMS                  int     `json:"heal_tick_ms"`
	HealTickHP                  int     `json:"heal_tick_hp"`
	TradeRangeM                 int     `json:"trade_range_m"`
	WarehouseRangeM             int     `json:"warehouse_range_m"`
	WarehouseCap                int     `json:"warehouse_cap"`
	MiningRangeM                int     `json:"mining_range_m"`
	ConstructionRangeM          int     `json:"construction_range_m"`
	BuildMaxSlopeDeg            int     `json:"build_max_slope_deg"`
	WarHP                       int     `json:"war_hp"`
	WarTimeTie                  string  `json:"war_time_tie"`
	BaseDirectAttack            bool    `json:"base_direct_attack"`
	DotCanKill                  bool    `json:"dot_can_kill"`
	FriendlyFire                bool    `json:"friendly_fire"`
	PveRequired                 bool    `json:"pve_required"`
	QueueExpirySec              int     `json:"queue_expiry_sec"`
	TerritoryCooldownSec        int     `json:"territory_cooldown_sec"`
	WarehouseTransferMax        int     `json:"warehouse_transfer_max"`
	WarehouseTransferIntervalMS int     `json:"warehouse_transfer_interval_ms"`
	NormalHitstunMS             int     `json:"normal_hitstun_ms"`
	SummonCancelMS              int     `json:"summon_cancel_ms"`
	ItemUseRecoveryMS           int     `json:"item_use_recovery_ms"`
	LagCompensationMaxMS        int     `json:"lag_compensation_max_ms"`
	InfantryRadarRadiusM        int     `json:"infantry_radar_radius_m"`
	NearRadarHz                 int     `json:"near_radar_hz"`
	GuardTowerRangeM            int     `json:"guard_tower_range_m"`
	GuardTowerIntervalMS        int     `json:"guard_tower_interval_ms"`
	GuardTowerDamage            int     `json:"guard_tower_damage"`
	DotTickMS                   int     `json:"dot_tick_ms"`
	PowerDrainTickMS            int     `json:"power_drain_tick_ms"`
	AssistWindowMS              int     `json:"assist_window_ms"`
	CameraDistanceMinM          int     `json:"camera_distance_min_m"`
	CameraDistanceMaxM          int     `json:"camera_distance_max_m"`
	CameraHorizontalFovDeg      int     `json:"camera_horizontal_fov_deg"`
	CameraPitchDownMaxDeg       int     `json:"camera_pitch_down_max_deg"`
	BuildRotationStepDeg        int     `json:"build_rotation_step_deg"`
}

// strictJSON decodes b into v, refusing unknown fields.
func strictJSON(b []byte, v any) error {
	d := json.NewDecoder(bytes.NewReader(b))
	d.DisallowUnknownFields()
	return d.Decode(v)
}
