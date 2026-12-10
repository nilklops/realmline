package data

import (
	"encoding/json"

	"ryoiki/sim"
)

// SimJSON returns the two JSON documents movement is built from: the tuning
// and the config. The server sends exactly these bytes to the client
// (simInit), so both sides run sim.ParamsFromJSON on identical input.
func (m *Master) SimJSON() (tuningJSON, configJSON []byte, err error) {
	if tuningJSON, err = json.Marshal(m.Tuning); err != nil {
		return nil, nil, err
	}
	if configJSON, err = json.Marshal(m.Config); err != nil {
		return nil, nil, err
	}
	return tuningJSON, configJSON, nil
}

// SimParams builds the movement parameters via the same path as the client.
func (m *Master) SimParams() (*sim.Params, error) {
	t, c, err := m.SimJSON()
	if err != nil {
		return nil, err
	}
	return sim.ParamsFromJSON(t, c)
}

// WalkSpeedMps is the infantry walk speed: tuning.movement_speed_mps when
// set, else config.movement_speed_mps (what sim.ParamsFromJSON uses).
func (m *Master) WalkSpeedMps() float64 {
	if m.Tuning.MovementSpeedMps > 0 {
		return m.Tuning.MovementSpeedMps
	}
	return float64(m.Config.MovementSpeedMps)
}

// StepStartupMS is the side step's still wind-up (ms): tuning.step_startup_ms
// when set, else config.step_startup_ms (what sim.ParamsFromJSON uses).
func (m *Master) StepStartupMS() int {
	if m.Tuning.StepStartupMs != nil {
		return *m.Tuning.StepStartupMs
	}
	return m.Config.StepStartupMS
}

// StepRecoveryMS is the side step's recovery after the move (ms):
// tuning.step_recovery_ms when set, else config.step_recovery_ms.
func (m *Master) StepRecoveryMS() int {
	if m.Tuning.StepRecoveryMs != nil {
		return *m.Tuning.StepRecoveryMs
	}
	return m.Config.StepRecoveryMS
}

// StepTotalMS is the whole side step: startup + move (step_invincible_ms) +
// recovery, the same as sim.Params.StepTotalMs.
func (m *Master) StepTotalMS() int {
	return m.StepStartupMS() + m.Config.StepInvincibleMS + m.StepRecoveryMS()
}

// summonSpeedMul turns master's speed_multiplier (relative to
// config.movement_speed_mps) into a multiplier of the tuned walk speed, so a
// summon keeps its absolute speed when tuning changes infantry walking.
func (m *Master) summonSpeedMul(mul float64) float64 {
	return mul * float64(m.Config.MovementSpeedMps) / m.WalkSpeedMps()
}
