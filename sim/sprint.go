package sim

// Sprint (hold Shift): on foot, walking forward-ish (Fwd held, Back not),
// not crouched, stepping, rooted, casting (Cast held) or in a non-idle
// combat state (Mods.NoStep: casting, hitstun, summoned, item use), the walk
// speed is × Params.SprintMul. Riding ignores BtnSprint (horses unchanged).
//
// Stamina lives in the Body so prediction replays it like the position:
//   - StaminaUsed is how much of Params.StaminaMax is spent (0 = full, so a
//     zero Body is a rested one: spawns and respawns need no setup).
//   - A tick that sprints spends StaminaDrain×Dt and sets StaminaWaitMs to
//     StaminaRegenDelayMs. Spending the last of it sets Winded: no sprint
//     until the stamina is back to StaminaRestart (no flicker at empty).
//   - Any other tick (walking, standing, riding, dead) counts StaminaWaitMs
//     down a whole tick at a time (as HopWaitMs) and, once it is 0, gets
//     StaminaRegen×Dt back.
//   - The server pauses the regen when the body takes damage (HitStamina):
//     sprinting away from a fight is not free.

// sprintWanted reports whether this tick's walk sprints (the caller has
// checked that the body walks on foot and is not stepping or crouched).
func sprintWanted(b *Body, btn uint16, m Mods, p *Params) bool {
	return btn&BtnSprint != 0 && btn&BtnFwd != 0 && btn&BtnBack == 0 && btn&BtnCast == 0 &&
		!m.NoStep && !m.Rooted && !b.Winded && b.StaminaUsed < p.StaminaMax
}

// staminaTick spends (sprinted) or recovers stamina for one tick.
func staminaTick(b *Body, p *Params, sprinted bool) {
	if sprinted {
		b.StaminaUsed += float32(p.StaminaDrain * p.Dt)
		if b.StaminaUsed >= p.StaminaMax {
			b.StaminaUsed, b.Winded = p.StaminaMax, true
		}
		b.StaminaWaitMs = p.StaminaRegenDelayMs
		return
	}
	if b.StaminaWaitMs > 0 {
		if k := int32(float32(b.StaminaWaitMs*float32(p.Hz))/1000 + 0.5); k > 1 {
			b.StaminaWaitMs = p.tickMs(k - 1)
		} else {
			b.StaminaWaitMs = 0
		}
		return
	}
	if b.StaminaUsed > 0 {
		b.StaminaUsed -= float32(p.StaminaRegen * p.Dt)
		if b.StaminaUsed < 0 {
			b.StaminaUsed = 0
		}
	}
	if b.Winded && p.StaminaMax-b.StaminaUsed >= p.StaminaRestart {
		b.Winded = false
	}
}

// Stamina is the stamina left (0..StaminaMax).
func (b *Body) Stamina(p *Params) float32 { return p.StaminaMax - b.StaminaUsed }

// HitStamina pauses the regen for StaminaHitDelayMs (server: the body took
// damage). A longer wait already running is kept.
func (b *Body) HitStamina(p *Params) {
	if b.StaminaWaitMs < p.StaminaHitDelayMs {
		b.StaminaWaitMs = p.StaminaHitDelayMs
	}
}
