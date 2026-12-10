package sim

import (
	"encoding/json"
	"fmt"
	"math"
)

// Input is one input sample; it is the wire record (one type, not two).
// Step reads Buttons and Yaw; Seq, Pitch, Slot, GX, GZ are for other systems.
type Input = InputRec

// Buttons (bits of Input.Buttons).
const (
	BtnFwd uint16 = 1 << iota
	BtnBack
	BtnLeft
	BtnRight
	BtnJump
	BtnStepL
	BtnStepR
	BtnCrouch
	BtnCast
	BtnMount  // M14: the horse key (on foot: the server starts the mount cast; mounted: get off)
	BtnSprint // held Shift: run faster on foot while stamina lasts (sprint.go)
)

// ButtonNames maps each button constant's name to its bit (for the client
// fixture, which checks that the TS constants match).
func ButtonNames() map[string]uint16 {
	return map[string]uint16{
		"BtnFwd": BtnFwd, "BtnBack": BtnBack, "BtnLeft": BtnLeft, "BtnRight": BtnRight,
		"BtnJump": BtnJump, "BtnStepL": BtnStepL, "BtnStepR": BtnStepR,
		"BtnCrouch": BtnCrouch, "BtnCast": BtnCast, "BtnMount": BtnMount, "BtnSprint": BtnSprint,
	}
}

// Body is one character's movement state; everything client prediction must
// replay. Y is the feet height.
//
// StepMs is 0 when not stepping; while stepping it is the time since the step
// started, measured at the end of the latest tick (tick k of the step ->
// k*1000/hz). The step ends (StepMs back to 0) on the tick it reaches the
// full step length. StepDirX/Z is the unit step direction. PrevButtons
// latches the previous input so a held StepL/StepR does not chain steps.
type Body struct {
	X, Y, Z, VY, Yaw   float32
	OnGround           bool
	StepMs             float32
	StepDirX, StepDirZ float32
	Crouch             bool
	PrevButtons        uint16 // last tick's buttons: steps start on a press edge
	// M14: riding. Mounted is set by the server when a mount cast completes
	// and cleared here (a press of Mount, Cast, Crouch, StepL or StepR) or
	// by the server (the horse falls, death, an action). RideV is the
	// horse's forward speed (m/s, >= 0) and RideYaw its heading (three.js
	// yaw, in (-π, π]); both are 0 on foot.
	Mounted bool
	RideV   float32
	RideYaw float32
	// HopWaitMs is the auto hop's cooldown left (ms; 0 = a hop may start).
	// An auto hop sets it to Params.HopCooldownMs; every tick counts it down.
	HopWaitMs float32
	// Sprint stamina (sprint.go): StaminaUsed of Params.StaminaMax spent
	// (0 = full), StaminaWaitMs left before it regenerates, Winded = ran
	// out, no sprint until it is back to Params.StaminaRestart.
	StaminaUsed   float32
	StaminaWaitMs float32
	Winded        bool
}

// Dismount puts the rider on foot (the horse stops; the body keeps its
// position, vertical speed and yaw).
func (b *Body) Dismount() { b.Mounted, b.RideV, b.RideYaw = false, 0, 0 }

// Mount puts the body on its horse, standing, heading along yaw.
func (b *Body) Mount(yaw float32) {
	b.Mounted, b.RideV, b.RideYaw = true, 0, wrapPi(yaw)
	b.Crouch, b.StepMs, b.StepDirX, b.StepDirZ = false, 0, 0, 0
}

// Stepping reports whether a step (dodge) is in progress.
func (b *Body) Stepping() bool { return b.StepMs > 0 }

// StepInvincible reports whether StepMs lies in the step's invincible
// window [startup, startup+invincible) — the same half-open window that
// package combat uses for i-frames.
func (b *Body) StepInvincible(p *Params) bool {
	return b.StepMs >= p.StepStartupMs && b.StepMs < p.StepStartupMs+p.StepMoveMs
}

// Mods are status effects applied by the server (slow, root, no-step).
// SpeedMul scales walking speed only; the zero value means "cannot walk", so
// use NormalMods for an unaffected body.
type Mods struct {
	SpeedMul       float32
	Rooted, NoStep bool
	// NoHop turns the auto hop off. Not on the wire (prediction never sets
	// it): for server-side moves that run Step but are not walking (combat
	// dashes, knockback, backsteps), which stop flush at a ledge.
	NoHop bool
	// Ride are the horse gear multipliers (M14; data.HorseFor) of the
	// horse's top speed, acceleration and turn rates. 0 reads as 1.
	Ride RideMods
}

// RideMods scale the base horse of Params.
type RideMods struct{ Speed, Accel, Turn float32 }

// NormalMods is the unaffected state.
var NormalMods = Mods{SpeedMul: 1}

// Params are the movement constants, all float32 so Go and Wasm compute the
// same bits. Build them with ParamsFromJSON (server: data.SimParams) — sim
// itself never touches files, so the Wasm build stays free of file IO.
type Params struct {
	Hz             int32   // ticks per second (config.server_tick_hz)
	Dt             float32 // 1/Hz seconds
	Speed          float32 // walk speed m/s (tuning.movement_speed_mps, else config.movement_speed_mps)
	StepDist       float32 // config.step_distance_m
	StepStartupMs  float32 // tuning.step_startup_ms, else config.step_startup_ms
	StepMoveMs     float32 // config.step_invincible_ms (the step moves during this window)
	StepRecoveryMs float32 // tuning.step_recovery_ms, else config.step_recovery_ms
	JumpVel        float32 // tuning.jump_velocity (m/s, up)
	Gravity        float32 // tuning.gravity (m/s², negative)
	StepUp         float32 // tuning.step_up_m: highest ledge walked onto
	Radius         float32 // tuning.capsule_radius
	Height         float32 // tuning.capsule_height
	MaxSlopeTan    float32 // tan(tuning.max_walk_slope_deg): steeper terrain blocks walking

	// Auto hop (walking into a ledge or a steep bank hops up onto it).
	HopMax        float32 // tuning.hop_max_m: highest rise above the feet an auto hop climbs (> StepUp)
	HopClear      float32 // tuning.hop_clear_m: the hop's apex is this far above the landing
	HopCooldownMs float32 // tuning.hop_cooldown_ms: no new auto hop for this long after one
	HopProbe      float32 // tuning.hop_probe_m: furthest ahead of the body centre a landing is looked for

	// M14: the horse (tuning.horse).
	RideSpeedMul float32 // top speed = Speed × this (× gear × Mods.SpeedMul)
	RideAccel    float32 // m/s² speeding up (× gear)
	RideBrake    float32 // m/s² slowing down
	RideTurnSlow float32 // rad/s turn rate standing (× gear)
	RideTurnFast float32 // rad/s turn rate at top speed (× gear)
	RideHopMul   float32 // mounted jump = JumpVel × this

	// Sprint (tuning.sprint; sprint.go).
	SprintMul           float32 // sprint speed = walk speed × this
	StaminaMax          float32 // a full bar
	StaminaDrain        float32 // per second while sprinting
	StaminaRegen        float32 // per second once StaminaRegenDelayMs passed without sprinting
	StaminaRegenDelayMs float32 // after the last sprinting tick
	StaminaRestart      float32 // winded (ran out): no sprint until the stamina is back to this
	StaminaHitDelayMs   float32 // server: taking damage pauses the regen this long
}

// StepTotalMs is the whole step: startup + move + recovery.
func (p *Params) StepTotalMs() float32 { return p.StepStartupMs + p.StepMoveMs + p.StepRecoveryMs }

// tickMs is the end time of tick k (k*1000/Hz), computed fresh each time so
// it is the correctly rounded value with no accumulated error.
func (p *Params) tickMs(k int32) float32 { return float32(k*1000) / float32(p.Hz) }

// ParamsFromJSON builds Params from tuning.json and master.json's "config"
// object. Unknown keys are ignored (both objects hold far more than movement);
// a missing or non-positive value is an error. The walk speed is tuning's
// movement_speed_mps when present (a builder override), else config's; the
// same for step_startup_ms and step_recovery_ms.
func ParamsFromJSON(tuningJSON, configJSON []byte) (*Params, error) {
	var t struct {
		CapsuleRadius  float64  `json:"capsule_radius"`
		CapsuleHeight  float64  `json:"capsule_height"`
		JumpVelocity   float64  `json:"jump_velocity"`
		Gravity        float64  `json:"gravity"`
		StepUpM        float64  `json:"step_up_m"`
		MaxSlopeDeg    float64  `json:"max_walk_slope_deg"`
		HopMaxM        float64  `json:"hop_max_m"`
		HopClearM      float64  `json:"hop_clear_m"`
		HopCooldownMS  float64  `json:"hop_cooldown_ms"`
		HopProbeM      float64  `json:"hop_probe_m"`
		WalkSpeedMps   *float64 `json:"movement_speed_mps"` // optional override of config.movement_speed_mps
		StepStartupMS  *float64 `json:"step_startup_ms"`    // optional override of config.step_startup_ms
		StepRecoveryMS *float64 `json:"step_recovery_ms"`   // optional override of config.step_recovery_ms
		Horse          struct {
			SpeedMul    float64 `json:"speed_mul"`
			AccelMps2   float64 `json:"accel_mps2"`
			BrakeMps2   float64 `json:"brake_mps2"`
			TurnSlowDps float64 `json:"turn_slow_dps"`
			TurnFastDps float64 `json:"turn_fast_dps"`
			HopMul      float64 `json:"hop_mul"`
		} `json:"horse"`
		Sprint struct {
			SpeedMul        float64 `json:"speed_mul"`
			StaminaMax      float64 `json:"stamina_max"`
			DrainPerS       float64 `json:"drain_per_s"`
			RegenPerS       float64 `json:"regen_per_s"`
			RegenDelayMs    float64 `json:"regen_delay_ms"`
			RestartMin      float64 `json:"restart_min"`
			HitRegenDelayMs float64 `json:"hit_regen_delay_ms"`
		} `json:"sprint"`
	}
	var c struct {
		MovementSpeedMps float64  `json:"movement_speed_mps"`
		StepDistanceM    float64  `json:"step_distance_m"`
		StepStartupMS    *float64 `json:"step_startup_ms"`
		StepInvincibleMS float64  `json:"step_invincible_ms"`
		StepRecoveryMS   *float64 `json:"step_recovery_ms"`
		ServerTickHz     int32    `json:"server_tick_hz"`
	}
	if err := json.Unmarshal(tuningJSON, &t); err != nil {
		return nil, fmt.Errorf("sim tuning: %w", err)
	}
	if err := json.Unmarshal(configJSON, &c); err != nil {
		return nil, fmt.Errorf("sim config: %w", err)
	}
	if t.WalkSpeedMps != nil {
		c.MovementSpeedMps = *t.WalkSpeedMps
	}
	if t.StepStartupMS != nil {
		c.StepStartupMS = t.StepStartupMS
	}
	if t.StepRecoveryMS != nil {
		c.StepRecoveryMS = t.StepRecoveryMS
	}
	for name, v := range map[string]float64{
		"capsule_radius": t.CapsuleRadius, "capsule_height": t.CapsuleHeight,
		"jump_velocity": t.JumpVelocity, "-gravity": -t.Gravity, "step_up_m": t.StepUpM,
		"movement_speed_mps": c.MovementSpeedMps, "step_distance_m": c.StepDistanceM,
		"step_invincible_ms": c.StepInvincibleMS, "server_tick_hz": float64(c.ServerTickHz),
		"horse.speed_mul": t.Horse.SpeedMul, "horse.accel_mps2": t.Horse.AccelMps2, "horse.brake_mps2": t.Horse.BrakeMps2,
		"hop_max_m": t.HopMaxM, "hop_clear_m": t.HopClearM, "hop_cooldown_ms": t.HopCooldownMS, "hop_probe_m": t.HopProbeM,
		"horse.turn_slow_dps": t.Horse.TurnSlowDps, "horse.turn_fast_dps": t.Horse.TurnFastDps, "horse.hop_mul": t.Horse.HopMul,
		"sprint.speed_mul": t.Sprint.SpeedMul, "sprint.stamina_max": t.Sprint.StaminaMax, "sprint.drain_per_s": t.Sprint.DrainPerS,
		"sprint.regen_per_s": t.Sprint.RegenPerS, "sprint.regen_delay_ms": t.Sprint.RegenDelayMs,
		"sprint.restart_min": t.Sprint.RestartMin, "sprint.hit_regen_delay_ms": t.Sprint.HitRegenDelayMs,
	} {
		if !(v > 0) {
			return nil, fmt.Errorf("sim params: %s must be > 0, got %v", name, v)
		}
	}
	if c.StepStartupMS == nil || c.StepRecoveryMS == nil || *c.StepStartupMS < 0 || *c.StepRecoveryMS < 0 {
		return nil, fmt.Errorf("sim params: step_startup_ms and step_recovery_ms must be present and >= 0")
	}
	if !(t.HopMaxM > t.StepUpM) {
		return nil, fmt.Errorf("sim params: hop_max_m must be > step_up_m, got %v", t.HopMaxM)
	}
	if !(t.Sprint.RestartMin <= t.Sprint.StaminaMax) {
		return nil, fmt.Errorf("sim params: sprint.restart_min must be <= sprint.stamina_max")
	}
	if !(t.MaxSlopeDeg > 0 && t.MaxSlopeDeg < 90) {
		return nil, fmt.Errorf("sim params: max_walk_slope_deg must be in (0, 90), got %v", t.MaxSlopeDeg)
	}
	return &Params{
		Hz:             c.ServerTickHz,
		Dt:             1 / float32(c.ServerTickHz),
		Speed:          float32(c.MovementSpeedMps),
		StepDist:       float32(c.StepDistanceM),
		StepStartupMs:  float32(*c.StepStartupMS),
		StepMoveMs:     float32(c.StepInvincibleMS),
		StepRecoveryMs: float32(*c.StepRecoveryMS),
		JumpVel:        float32(t.JumpVelocity),
		Gravity:        float32(t.Gravity),
		StepUp:         float32(t.StepUpM),
		Radius:         float32(t.CapsuleRadius),
		Height:         float32(t.CapsuleHeight),
		MaxSlopeTan:    float32(math.Tan(t.MaxSlopeDeg * math.Pi / 180)),
		HopMax:         float32(t.HopMaxM),
		HopClear:       float32(t.HopClearM),
		HopCooldownMs:  float32(t.HopCooldownMS),
		HopProbe:       float32(t.HopProbeM),
		RideSpeedMul:   float32(t.Horse.SpeedMul),
		RideAccel:      float32(t.Horse.AccelMps2),
		RideBrake:      float32(t.Horse.BrakeMps2),
		RideTurnSlow:   float32(t.Horse.TurnSlowDps * math.Pi / 180),
		RideTurnFast:   float32(t.Horse.TurnFastDps * math.Pi / 180),
		RideHopMul:     float32(t.Horse.HopMul),

		SprintMul:           float32(t.Sprint.SpeedMul),
		StaminaMax:          float32(t.Sprint.StaminaMax),
		StaminaDrain:        float32(t.Sprint.DrainPerS),
		StaminaRegen:        float32(t.Sprint.RegenPerS),
		StaminaRegenDelayMs: float32(t.Sprint.RegenDelayMs),
		StaminaRestart:      float32(t.Sprint.RestartMin),
		StaminaHitDelayMs:   float32(t.Sprint.HitRegenDelayMs),
	}, nil
}
